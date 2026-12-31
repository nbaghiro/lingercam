import { createHash, randomBytes } from "node:crypto";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import {
    Expo,
    type ExpoPushMessage,
    type ExpoPushReceipt,
    type ExpoPushTicket,
} from "expo-server-sdk";
import { joinsOpen } from "@linger/core/events";
import { TIERS } from "@linger/core/pricing";
import nodemailer from "nodemailer";
import { boss, db, events, guests, pushTokens } from "./db.ts";
import { devRoutes, errorDetail, log, maskEmail } from "./http.ts";

const accessToken = process.env.EXPO_ACCESS_TOKEN || undefined;
const mailFrom = process.env.MAIL_FROM ?? "LingerCam <hello@lingercam.app>";
const mailer = nodemailer.createTransport(pooled(process.env.SMTP_URL ?? "smtp://localhost:8177"));
const joinUrl = process.env.JOIN_URL ?? "http://localhost:8173";

export function pooled(url: string): string {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("pool")) parsed.searchParams.set("pool", "true");
    return parsed.toString();
}

export const RECEIPT_MINUTES = 15;

async function sendWithExpo(messages: ExpoPushMessage[]): Promise<ExpoPushTicket[]> {
    if (!accessToken) {
        const pushes = [
            ...new Set(messages.map((m) => `${String(m.data?.type)}: ${m.body ?? ""}`)),
        ];
        log("info", "push skipped, EXPO_ACCESS_TOKEN is not set", {
            count: messages.length,
            types: [...new Set(messages.map((m) => String(m.data?.type)))],
            // The text carries event titles, so it's only logged where the data is made up.
            ...(devRoutes ? { pushes } : {}),
        });
        return [];
    }
    const expo = new Expo({ accessToken });
    const tickets: ExpoPushTicket[] = [];
    for (const chunk of expo.chunkPushNotifications(messages)) {
        tickets.push(...(await expo.sendPushNotificationsAsync(chunk)));
    }
    return tickets;
}

async function receiptsFromExpo(ids: string[]): Promise<Record<string, ExpoPushReceipt>> {
    if (!accessToken) return {};
    const expo = new Expo({ accessToken });
    const out: Record<string, ExpoPushReceipt> = {};
    for (const chunk of expo.chunkPushNotificationReceiptIds(ids)) {
        Object.assign(out, await expo.getPushNotificationReceiptsAsync(chunk));
    }
    return out;
}

export const push = {
    send: sendWithExpo,
    receipts: receiptsFromExpo,
    ready: () => accessToken !== undefined,
};

export const mail = {
    async send(message: { to: string; subject: string; text: string }): Promise<void> {
        await mailer.sendMail({ from: mailFrom, ...message });
    },
};

export interface SentTicket {
    id: string;
    token: string;
}

function isDead(result: ExpoPushTicket | ExpoPushReceipt): boolean {
    return result.status === "error" && result.details?.error === "DeviceNotRegistered";
}

async function prune(tokens: string[]): Promise<void> {
    if (tokens.length === 0) return;
    await db.delete(pushTokens).where(inArray(pushTokens.token, tokens));
    log("info", "push tokens pruned", { count: tokens.length });
}

export async function sendPush(
    messages: ExpoPushMessage[],
    retry = false,
    retrySubset?: (tokens: string[]) => Promise<void>,
): Promise<number> {
    const valid = messages.filter((m) => typeof m.to === "string" && Expo.isExpoPushToken(m.to));
    if (valid.length === 0) return 0;
    let accepted = 0;
    const failed: string[] = [];
    try {
        const tickets = await push.send(valid);
        const dead: string[] = [];
        const sent: SentTicket[] = [];
        valid.forEach(({ to: token }, i) => {
            const ticket = tickets[i];
            if (typeof token !== "string") return;
            if (!ticket) {
                if (tickets.length || push.ready()) failed.push(token);
            } else if (ticket.status === "ok") sent.push({ id: ticket.id, token });
            else if (isDead(ticket)) dead.push(token);
            else {
                failed.push(token);
                log("warn", "push ticket error", { detail: ticket.message });
            }
        });
        accepted = sent.length;
        await prune(dead);
        if (retry && failed.length && !accepted) throw new Error("Expo refused the push");
        if (sent.length > 0) {
            const at = new Date(Date.now() + RECEIPT_MINUTES * 60_000);
            await boss.sendAfter(
                "push-receipts",
                { tickets: sent },
                { deleteAfterSeconds: 3600 },
                at,
            );
        }
    } catch (error) {
        log("warn", "push failed", { error: errorDetail(error) });
        if (retry && !accepted) throw error;
    }
    if (accepted && failed.length && retrySubset) await retrySubset(failed);
    return retry ? accepted : valid.length;
}

export async function checkReceipts(tickets: SentTicket[]): Promise<number> {
    const receipts = await push.receipts(tickets.map((t) => t.id));
    const dead = tickets.filter((t) => {
        const receipt = receipts[t.id];
        return receipt !== undefined && isDead(receipt);
    });
    await prune(dead.map((t) => t.token));
    return dead.length;
}

export async function startNotifyWorkers(): Promise<void> {
    await boss.work<{ id: string; limit: number }>("event-full", async (jobs) => {
        for (const { data } of jobs) await notifyFull(data.id, data.limit);
    });
    await boss.work<{ tickets: SentTicket[] }>("push-receipts", async (jobs) => {
        for (const job of jobs) await checkReceipts(job.data.tickets);
    });
}

export async function eventTokens(
    event: { id: string; hostId: string },
    options: { guests: boolean },
    on: Pick<typeof db, "select" | "selectDistinct"> = db,
): Promise<string[]> {
    const rows = options.guests
        ? await on
              .selectDistinct({ token: pushTokens.token })
              .from(pushTokens)
              .leftJoin(
                  guests,
                  and(eq(guests.device, pushTokens.device), eq(guests.eventId, event.id)),
              )
              .where(or(eq(pushTokens.hostId, event.hostId), isNotNull(guests.id)))
        : await on
              .select({ token: pushTokens.token })
              .from(pushTokens)
              .where(eq(pushTokens.hostId, event.hostId));
    return rows.map((r) => r.token);
}

export async function sendMail(message: {
    to: string;
    subject: string;
    text: string;
}): Promise<boolean> {
    try {
        await mail.send(message);
        return true;
    } catch (error) {
        log(
            "error",
            "email failed",
            { email: maskEmail(message.to), error: errorDetail(error) },
            error,
        );
        return false;
    }
}

function plural(n: number, one: string, many: string): string {
    return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

export function revealLine(title: string, photos: number, people: number): string {
    const ready = `${title}: the photos are ready.`;
    if (photos === 0) return ready;
    return `${ready} ${plural(photos, "moment", "moments")} from ${plural(people, "person", "people")}.`;
}

export function fullLine(title: string, limit: number): string {
    const full = `${title} is full.`;
    return TIERS.some((tier) => tier.guests > limit) ? `${full} Make room for more guests.` : full;
}

export function hiddenLine(title: string): string {
    return `A photo at ${title} was hidden after reports.`;
}

interface Notified {
    id: string;
    hostId: string;
    code: string;
    settings: { title: string };
}

export async function queueFull(id: string, limit: number): Promise<void> {
    try {
        await boss.send(
            "event-full",
            { id, limit },
            {
                singletonKey: `${id}:${limit}`,
                retryLimit: 5,
                retryDelay: 2,
                retryBackoff: true,
            },
        );
    } catch (error) {
        log("warn", "full notice queue failed", { eventId: id, error: errorDetail(error) });
    }
}

export async function notifyFull(id: string, limit: number): Promise<boolean> {
    const pending = and(
        eq(events.id, id),
        eq(events.guestLimit, limit),
        sql`${events.fullNoticeLimit} is distinct from ${limit}`,
    );
    const [event] = await db.select().from(events).where(pending);
    if (
        !event ||
        event.suspendedAt ||
        !joinsOpen(event.state, event.settings, event.revealedAt, new Date())
    )
        return false;
    const tokens = await eventTokens(event, { guests: false });
    const accepted = await sendPush(
        tokens.map((to) => ({
            to,
            body: fullLine(event.settings.title, limit),
            sound: "default",
            data: { type: "full", url: `/e/${event.code}`, code: event.code },
        })),
        true,
    );
    if (!accepted) return false;
    await db.update(events).set({ fullNoticeLimit: limit }).where(pending);
    return true;
}

export const moderationEmail = () => process.env.MODERATION_EMAIL || "support@lingercam.app";

export async function emailReport(report: {
    code: string;
    title: string;
    shotId: string;
    photographer: string;
    reports: number;
    hidden: boolean;
}): Promise<boolean> {
    return sendMail({
        to: moderationEmail(),
        subject: `Report: a photo in ${report.title} (${report.code})`,
        text: [
            `A photo was reported at ${report.title}, event code ${report.code}.`,
            ``,
            `Photo: ${report.shotId}`,
            `Taken by: ${report.photographer}`,
            `Reports so far: ${report.reports}${report.hidden ? " (hidden from guests)" : ""}`,
            ``,
            `The host can hide it from the photo's menu. To act on it as LingerCam, follow`,
            `"Acting on a report" in .docs/support.md:`,
            ``,
            `  support photo ${report.shotId}`,
            `  support hide-photo ${report.shotId}`,
            `  support suspend ${report.code}`,
        ].join("\n"),
    });
}

export async function notifyHidden(event: Notified): Promise<void> {
    const tokens = await eventTokens(event, { guests: false });
    await sendPush(
        tokens.map((to) => ({
            to,
            body: hiddenLine(event.settings.title),
            sound: "default",
            data: { type: "hidden", url: `/e/${event.code}`, code: event.code },
        })),
    );
}

export async function notifyQuietly(
    event: Notified,
    change: { type: "reveal-changed"; revealsAt: string } | { type: "deleted"; tokens: string[] },
): Promise<void> {
    const tokens =
        change.type === "deleted" ? change.tokens : await eventTokens(event, { guests: true });
    const data = change.type === "deleted" ? { type: change.type } : change;
    await sendPush(
        tokens.map((to) => ({
            to,
            contentAvailable: true,
            priority: "normal",
            data: { ...data, code: event.code },
        })),
    );
}

export function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export const RESTORE_DAYS = 7;

export async function restoreLink(
    guestId: string,
    code: string,
    on: Pick<typeof db, "update"> = db,
): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await on
        .update(guests)
        .set({ restoreHash: hashToken(token), restoreIssuedAt: new Date() })
        .where(eq(guests.id, guestId));
    return `${joinUrl}/j/${code}?restore=${token}`;
}

export async function emailReveal(
    guest: { id: string; email: string },
    event: typeof events.$inferSelect,
    line: string,
    on: Pick<typeof db, "update">,
): Promise<boolean> {
    const link = await restoreLink(guest.id, event.code, on);
    const title = event.settings.title;
    const message = event.settings.visibility === "host-only" ? revealLine(title, 0, 0) : line;
    return sendMail({
        to: guest.email,
        subject: `${title}: the photos are ready`,
        text:
            `${message}\n\nOpen the event to see them:\n${link}\n\n` +
            "The link opens the event as you, in any browser. It works once, for " +
            `${RESTORE_DAYS} days. You asked for this email at ${title}, and it's the only ` +
            "one we send about it.\n",
    });
}

export async function emailRestore(
    guest: { id: string; email: string },
    event: Notified,
): Promise<boolean> {
    const link = await restoreLink(guest.id, event.code);
    const title = event.settings.title;
    return sendMail({
        to: guest.email,
        subject: `Open ${title} on this device`,
        text:
            `Here's your link to ${title}:\n${link}\n\n` +
            "It opens the event as you, with your photos, on the phone or browser you open it " +
            `on. It works once, for ${RESTORE_DAYS} days. Your other device will need a new ` +
            "link to get back in. If you didn't ask for this, you can ignore it.\n",
    });
}

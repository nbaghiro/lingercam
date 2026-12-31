import { ARCHIVE_AFTER_DAYS, dueState } from "@linger/core/events";
import { revealTime } from "@linger/core/reveal";
import { and, count, countDistinct, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { fromDrizzle } from "pg-boss";
import { boss, db, events, guests, shots } from "./db.ts";
import type { EventRow } from "./events.ts";
import { log } from "./http.ts";
import { emailReveal, eventTokens, revealLine, sendPush } from "./notify.ts";

const DAY_MS = 86_400_000;
const LATE_REVEAL_MS = 10 * 60_000;

const PUSHES_PER_JOB = 100;
const SUSPENDED_WAIT_S = 5 * 60;
// Seconds: the first tries come quickly, and the last about an hour after the reveal. A finished
// job is deleted an hour later, since it holds the event's name and push tokens.
const RETRIES = {
    retryLimit: 10,
    retryDelay: 5,
    retryBackoff: true,
    retryDelayMax: 900,
    deleteAfterSeconds: 3600,
};

type Database = Pick<typeof db, "select" | "selectDistinct" | "execute">;

async function revealedCounts(
    eventId: string,
    on: Database,
): Promise<{ photos: number; people: number }> {
    const [row] = await on
        .select({ photos: count(), people: countDistinct(shots.guestId) })
        .from(shots)
        .where(
            and(eq(shots.eventId, eventId), eq(shots.state, "developed"), eq(shots.hidden, false)),
        );
    return { photos: row?.photos ?? 0, people: row?.people ?? 0 };
}

async function lineFor(event: EventRow, on: Database = db): Promise<string> {
    const { photos, people } = await revealedCounts(event.id, on);
    return revealLine(event.settings.title, photos, people);
}

interface RevealPush {
    code: string;
    to: string[];
}

/** Queued with the reveal itself, so a crash or a failing push service can't lose the news. */
async function queueRevealNews(event: EventRow, on: Database): Promise<void> {
    const line = await lineFor(event, on);
    const tokens = await eventTokens(event, { guests: true }, on);
    const pushes: RevealPush[] = [];
    for (let i = 0; i < tokens.length; i += PUSHES_PER_JOB) {
        pushes.push({ code: event.code, to: tokens.slice(i, i + PUSHES_PER_JOB) });
    }
    await queueNews("reveal-push", pushes, on);
    await queueRevealEmails(event, line, on);
}

async function queueNews(
    queue: "reveal-push" | "reveal-email",
    jobs: object[],
    on: Database,
): Promise<void> {
    if (jobs.length === 0) return;
    await boss.insert(
        queue,
        jobs.map((data) => ({ data, ...RETRIES })),
        { db: fromDrizzle(on, sql) },
    );
}

async function sendRevealPush(news: RevealPush): Promise<void> {
    const { code, to } = news;
    const [event] = await db.select().from(events).where(eq(events.code, code));
    if (!event) return;
    if (event.suspendedAt) {
        await boss.sendAfter("reveal-push", news, RETRIES, SUSPENDED_WAIT_S);
        return;
    }
    const eligible = new Set(await eventTokens(event, { guests: true }));
    const recipients = to.filter((token) => eligible.has(token));
    if (!recipients.length) return;
    const hosts =
        event.settings.visibility === "host-only"
            ? new Set(await eventTokens(event, { guests: false }))
            : null;
    const line = await lineFor(event);
    const id = `reveal-${code}`;
    await sendPush(
        recipients.map((token) => ({
            to: token,
            body: hosts && !hosts.has(token) ? revealLine(event.settings.title, 0, 0) : line,
            sound: "default",
            // The app's own reminder has this id too, so a repeat replaces the banner.
            collapseId: id,
            tag: id,
            data: { type: "revealed", url: `/e/${code}`, code },
        })),
        true,
        async (failed) => {
            await boss.sendAfter("reveal-push", { code, to: failed }, RETRIES, RETRIES.retryDelay);
        },
    );
}

/**
 * Emails that a suspension held back: the event had revealed, so `advance` won't send them again
 * when it's given back.
 */
export async function sendHeldRevealEmails(event: EventRow): Promise<number> {
    if (event.state !== "revealed" || event.suspendedAt) return 0;
    return queueRevealEmails(event, await lineFor(event));
}

async function queueRevealEmails(
    event: EventRow,
    line: string,
    on: Database = db,
): Promise<number> {
    const waiting = await on
        .select({ id: guests.id })
        .from(guests)
        .where(
            and(eq(guests.eventId, event.id), isNotNull(guests.email), isNull(guests.emailedAt)),
        );
    await queueNews(
        "reveal-email",
        waiting.map((guest) => ({ guestId: guest.id, line })),
        on,
    );
    return waiting.length;
}

export async function emailAfterReveal(event: EventRow, guestId: string): Promise<void> {
    const line = await lineFor(event);
    try {
        await sendRevealEmail(guestId, line);
    } catch {
        await boss.send("reveal-email", { guestId, line }, RETRIES);
    }
}

export async function sendRevealEmail(guestId: string, line: string): Promise<boolean> {
    return db.transaction(async (tx) => {
        const [row] = await tx
            .select({ guest: guests, event: events })
            .from(guests)
            .innerJoin(events, eq(events.id, guests.eventId))
            .where(eq(guests.id, guestId))
            .for("update", { of: guests });
        if (!row?.guest.email || row.guest.emailedAt || row.event.suspendedAt) return false;
        if (!(await emailReveal({ id: guestId, email: row.guest.email }, row.event, line, tx))) {
            throw new Error("reveal email not sent");
        }
        await tx.update(guests).set({ emailedAt: new Date() }).where(eq(guests.id, guestId));
        return true;
    });
}

export async function advance(eventId: string, now = new Date()): Promise<EventRow | null> {
    const result = await db.transaction(async (tx) => {
        const [event] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
        if (!event) return null;
        if (event.suspendedAt) return { event, revealed: false };
        const next = dueState(event.state, event.settings, event.revealedAt, now);
        if (next === event.state) return { event, revealed: false };
        const [updated] = await tx
            .update(events)
            .set({ state: next, ...(next === "revealed" ? { revealedAt: now } : {}) })
            .where(eq(events.id, eventId))
            .returning();
        if (updated && next === "revealed") await queueRevealNews(updated, tx);
        return { event: updated ?? event, revealed: next === "revealed" };
    });
    if (!result) return null;
    if (result.revealed) {
        log("info", "event revealed", { eventId });
        const settings = result.event.settings;
        const due = Math.max(Date.parse(settings.endsAt), revealTime(settings).getTime());
        const lateMs = now.getTime() - due;
        if (lateMs > LATE_REVEAL_MS) {
            log("error", "event revealed late", {
                eventId,
                minutesLate: Math.round(lateMs / 60_000),
            });
        }
        const archiveAt = new Date(now.getTime() + ARCHIVE_AFTER_DAYS * DAY_MS);
        await boss.sendAfter("reveal", { eventId }, null, archiveAt);
    }
    return result.event;
}

export async function scheduleReveal(event: EventRow): Promise<void> {
    const now = Date.now();
    const times = new Set([
        Date.parse(event.settings.endsAt),
        revealTime(event.settings).getTime(),
    ]);
    for (const at of times) {
        if (at > now) await boss.sendAfter("reveal", { eventId: event.id }, null, new Date(at));
    }
}

export async function revealOverdue(now = new Date()): Promise<number> {
    const archiveBefore = new Date(now.getTime() - ARCHIVE_AFTER_DAYS * DAY_MS);
    const due = await db
        .select({ id: events.id, state: events.state, settings: events.settings })
        .from(events)
        .where(
            and(
                isNull(events.suspendedAt),
                or(
                    and(
                        eq(events.state, "live"),
                        sql`(${events.settings}->>'endsAt')::timestamptz <= ${now.toISOString()}::timestamptz`,
                    ),
                    eq(events.state, "ended"),
                    and(eq(events.state, "revealed"), lt(events.revealedAt, archiveBefore)),
                ),
            ),
        );
    let changed = 0;
    for (const { id, state, settings } of due) {
        try {
            const after = await advance(id, now);
            if (after && after.state !== state) changed++;
            const late = now.getTime() - revealTime(settings).getTime() > LATE_REVEAL_MS;
            if (after && (after.state === "live" || after.state === "ended") && late) {
                log("error", "event is past its reveal time and hasn't revealed", { eventId: id });
            }
        } catch (error) {
            log("error", "overdue event could not advance", { eventId: id }, error);
        }
    }
    return changed;
}

export async function startRevealWorker(): Promise<void> {
    await boss.work<{ eventId: string }>("reveal", { localConcurrency: 4 }, async (jobs) => {
        for (const job of jobs) await advance(job.data.eventId);
    });
    await boss.work<RevealPush>("reveal-push", { localConcurrency: 4 }, async (jobs) => {
        for (const job of jobs) await sendRevealPush(job.data);
    });
    await boss.work<{ guestId: string; line: string }>(
        "reveal-email",
        { localConcurrency: 4 },
        async (jobs) => {
            for (const job of jobs) await sendRevealEmail(job.data.guestId, job.data.line);
        },
    );
    await boss.work("reveal-sweep", async () => {
        const changed = await revealOverdue();
        if (changed > 0) log("info", "overdue events advanced", { changed });
    });
    await boss.schedule("reveal-sweep", "* * * * *");
}

export async function cancelReveal(eventId: string): Promise<number> {
    const jobs = await boss.findJobs<{ eventId: string }>("reveal", {
        data: { eventId },
        queued: true,
    });
    if (jobs.length > 0)
        await boss.deleteJob(
            "reveal",
            jobs.map((j) => j.id),
        );
    return jobs.length;
}

import { ARCHIVE_AFTER_DAYS, dueState } from "@linger/core/events";
import { revealTime } from "@linger/core/reveal";
import { and, count, countDistinct, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { boss, db, events, guests, shots } from "./db.ts";
import type { EventRow } from "./events.ts";
import { log } from "./http.ts";
import { emailReveal, eventTokens, revealLine, sendPush } from "./notify.ts";

const DAY_MS = 86_400_000;
const LATE_REVEAL_MS = 10 * 60_000;

async function revealedCounts(eventId: string): Promise<{ photos: number; people: number }> {
    const [row] = await db
        .select({ photos: count(), people: countDistinct(shots.guestId) })
        .from(shots)
        .where(
            and(eq(shots.eventId, eventId), eq(shots.state, "developed"), eq(shots.hidden, false)),
        );
    return { photos: row?.photos ?? 0, people: row?.people ?? 0 };
}

async function lineFor(event: EventRow): Promise<string> {
    const { photos, people } = await revealedCounts(event.id);
    return revealLine(event.settings.title, photos, people);
}

export async function notifyReveal(event: EventRow): Promise<number> {
    const line = await lineFor(event);
    const tokens = await eventTokens(event, { guests: true });
    const hosts =
        event.settings.visibility === "host-only"
            ? new Set(await eventTokens(event, { guests: false }))
            : null;
    const sent = await sendPush(
        tokens.map((to) => ({
            to,
            body: hosts && !hosts.has(to) ? revealLine(event.settings.title, 0, 0) : line,
            sound: "default",
            data: { type: "revealed", url: `/e/${event.code}`, code: event.code },
        })),
    );
    return sent + (await queueRevealEmails(event, line));
}

/**
 * Emails that a suspension held back: the event had revealed, so `advance` won't send them again
 * when it's given back.
 */
export async function sendHeldRevealEmails(event: EventRow): Promise<number> {
    if (event.state !== "revealed" || event.suspendedAt) return 0;
    return queueRevealEmails(event, await lineFor(event));
}

async function queueRevealEmails(event: EventRow, line: string): Promise<number> {
    const waiting = await db
        .select({ id: guests.id })
        .from(guests)
        .where(
            and(eq(guests.eventId, event.id), isNotNull(guests.email), isNull(guests.emailedAt)),
        );
    for (const guest of waiting) {
        await boss.send("reveal-email", { guestId: guest.id, line }, EMAIL_RETRIES);
    }
    return waiting.length;
}

const EMAIL_RETRIES = { retryLimit: 8, retryDelay: 30, retryBackoff: true, retryDelayMax: 900 };

export async function emailAfterReveal(event: EventRow, guestId: string): Promise<void> {
    const line = await lineFor(event);
    try {
        await sendRevealEmail(guestId, line);
    } catch {
        await boss.send("reveal-email", { guestId, line }, EMAIL_RETRIES);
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
        await notifyReveal(result.event);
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

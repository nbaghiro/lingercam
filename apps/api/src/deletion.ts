import { eq } from "drizzle-orm";
import { boss, db, emailCodes, events, hosts, pushTokens } from "./db.ts";
import type { EventRow } from "./events.ts";
import { eventTokens, notifyQuietly } from "./notify.ts";
import { cancelReveal } from "./reveal.ts";
import { keys, removePrefix, UPLOAD_SECONDS } from "./storage.ts";

const REMOVE_RETRIES = { retryLimit: 12, retryDelay: 30, retryBackoff: true, retryDelayMax: 3600 };

export async function removeLater(prefix: string, after?: Date): Promise<void> {
    if (!prefix.endsWith("/") || prefix === "/") throw new Error(`Refusing to remove "${prefix}"`);
    if (after) await boss.sendAfter("remove-files", { prefix }, REMOVE_RETRIES, after);
    else await boss.send("remove-files", { prefix }, REMOVE_RETRIES);
}

/**
 * When every upload URL signed now has run out. A photo can still land until then, so a second
 * pass at this time removes anything that was on its way.
 */
export function afterUploadsExpire(now = Date.now()): Date {
    return new Date(now + (UPLOAD_SECONDS + 60) * 1000);
}

export async function deleteEvent(event: EventRow): Promise<void> {
    const tokens = await eventTokens(event, { guests: true });
    const [deleted] = await db
        .delete(events)
        .where(eq(events.id, event.id))
        .returning({ id: events.id });
    if (!deleted) return;
    await removeLater(keys.event(event.id));
    await removeLater(keys.event(event.id), afterUploadsExpire());
    await cancelReveal(event.id);
    await notifyQuietly(event, { type: "deleted", tokens });
}

export async function deleteHost(hostId: string, device: string | null = null): Promise<string[]> {
    const owned = await db.select().from(events).where(eq(events.hostId, hostId));
    for (const event of owned) await deleteEvent(event);
    if (device) await db.delete(pushTokens).where(eq(pushTokens.device, device));
    const [gone] = await db
        .delete(hosts)
        .where(eq(hosts.id, hostId))
        .returning({ email: hosts.email });
    if (gone) await db.delete(emailCodes).where(eq(emailCodes.email, gone.email));
    return owned.map((event) => event.code);
}

export async function startDeletionWorkers(): Promise<void> {
    await boss.work<{ prefix: string }>("remove-files", { localConcurrency: 4 }, async (jobs) => {
        for (const job of jobs) await removePrefix(job.data.prefix);
    });
}

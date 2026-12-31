import {
    canTransition,
    dueState,
    endLimits,
    joinsOpen,
    EventSettings,
    EventSettingsPatch,
    GuestEmailRequest,
    JoinRequest,
    lockedSettings,
    normalizeJoinCode,
    joinCode,
    RestoreRequest,
    RestoreSendRequest,
    shotsLeft,
    type Event,
    type EventState,
    type EventSummary,
    type Guest,
    type Face,
    type Person,
    type SummaryViewer,
} from "@linger/core/events";
import { revealTime } from "@linger/core/reveal";
import { canSeePhotos, photoAccess, type Viewer } from "@linger/core/shots";
import { tier } from "@linger/core/pricing";
import {
    and,
    count,
    countDistinct,
    desc,
    eq,
    gt,
    inArray,
    isNull,
    lt,
    ne,
    or,
    sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { currentHost, hostDevice, requireHost, type Host } from "./accounts.ts";
import { db, events, guests, hosts, likes, pushTokens, removedGuests, shots } from "./db.ts";
import {
    ApiError,
    body,
    clientIp,
    deviceOf,
    devRoutes,
    errorDetail,
    issueMessage,
    log,
    uuidOr,
} from "./http.ts";
import { limiter } from "./limits.ts";
import { emailRestore, hashToken, notifyQuietly, push, queueFull, RESTORE_DAYS } from "./notify.ts";
import { afterUploadsExpire, deleteEvent, removeLater } from "./deletion.ts";
import { advance, emailAfterReveal, scheduleReveal } from "./reveal.ts";
import {
    copy,
    downloadUrl,
    keys,
    MAX_UPLOAD_BYTES,
    objectSize,
    photoUrl,
    remove,
    uploadUrl,
} from "./storage.ts";

export type EventRow = typeof events.$inferSelect;
export type GuestRow = typeof guests.$inferSelect;

const apiUrl = process.env.API_URL ?? "http://localhost:8171";
const joinUrl = process.env.JOIN_URL ?? "http://localhost:8173";

export const TAKEN_STATES = ["uploaded", "developed"] as const;

export function coverUrl(event: EventRow): string | null {
    return event.hasCover ? `${apiUrl}/v1/e/${event.code}/cover?v=${event.coverVersion}` : null;
}

export interface EventCounts {
    photoCount: number;
    guestCount: number;
}

export function eventJson(event: EventRow, counts: EventCounts): Event {
    return {
        id: event.id,
        code: event.code,
        hostId: event.hostId,
        state: event.state,
        settings: event.settings,
        tier: event.tier,
        unlimitedShots: event.unlimitedShots,
        guestLimit: event.guestLimit,
        coverUrl: coverUrl(event),
        createdAt: event.createdAt.toISOString(),
        revealsAt: revealTime(event.settings).toISOString(),
        revealedAt: event.revealedAt?.toISOString() ?? null,
        photoCount: counts.photoCount,
        guestCount: counts.guestCount,
    };
}

export async function eventCounts(ids: string[]): Promise<Map<string, EventCounts>> {
    const out = new Map<string, EventCounts>(
        ids.map((id) => [id, { photoCount: 0, guestCount: 0 }]),
    );
    if (ids.length === 0) return out;
    const photos = await db
        .select({ id: shots.eventId, n: count() })
        .from(shots)
        .where(and(inArray(shots.eventId, ids), inArray(shots.state, [...TAKEN_STATES])))
        .groupBy(shots.eventId);
    const people = await db
        .select({ id: guests.eventId, n: count() })
        .from(guests)
        .where(and(inArray(guests.eventId, ids), eq(guests.isHost, false)))
        .groupBy(guests.eventId);
    for (const r of photos) {
        const entry = out.get(r.id);
        if (entry) entry.photoCount = r.n;
    }
    for (const r of people) {
        const entry = out.get(r.id);
        if (entry) entry.guestCount = r.n;
    }
    return out;
}

export async function hostEventJson(event: EventRow): Promise<Event> {
    const counts = await eventCounts([event.id]);
    return eventJson(event, counts.get(event.id) ?? { photoCount: 0, guestCount: 0 });
}

export function guestJson(guest: GuestRow): Guest {
    return {
        id: guest.id,
        eventId: guest.eventId,
        name: guest.name,
        shotsTaken: guest.shotsTaken,
        joinedAt: guest.joinedAt.toISOString(),
    };
}

const notFound = () => new ApiError(404, "not-found", "We couldn't find that event.");

export async function ownedEvent(host: Host, id: string): Promise<EventRow> {
    uuidOr(id, notFound());
    const [event] = await db.select().from(events).where(eq(events.id, id));
    if (!event || event.hostId !== host.id || event.suspendedAt) throw notFound();
    return event;
}

const codeMisses = limiter("code-miss", 20, 10 * 60_000);
const addressMisses = limiter("code-miss-address", 300, 10 * 60_000);
const pageMisses = limiter("page-miss", 300, 10 * 60_000);
const placesPerAddressEvent = limiter("join-address-event", 20, 10 * 60_000);
const placesPerAddress = limiter("join-address", 60, 10 * 60_000);

export async function eventByCode(c: Context, misses = codeMisses): Promise<EventRow> {
    const ip = clientIp(c);
    const device = deviceOf(c);
    const code = normalizeJoinCode(c.req.param("code") ?? "");
    const [event] = code ? await db.select().from(events).where(eq(events.code, code)) : [];
    // LingerCam suspends an event by taking it away from everyone, the host included. Its own
    // guests still poll it, so that isn't counted as guessing.
    if (event?.suspendedAt) throw notFound();
    if (event && device && (await guestFor(event.id, device))) return event;
    const key = `${ip}|${device ?? ""}`;
    const byAddress = misses === codeMisses;
    if (event) {
        await misses.check(key);
        if (byAddress) await addressMisses.check(ip);
        return event;
    }
    await misses.take(key);
    if (byAddress) await addressMisses.take(ip);
    throw notFound();
}

export async function guestFor(eventId: string, device: string): Promise<GuestRow | null> {
    const [guest] = await db
        .select()
        .from(guests)
        .where(and(eq(guests.eventId, eventId), eq(guests.device, device)));
    return guest ?? null;
}

async function removedFrom(
    eventId: string,
    device: string | null,
    on: Pick<typeof db, "select"> = db,
): Promise<boolean> {
    if (!device) return false;
    const [row] = await on
        .select({ device: removedGuests.device })
        .from(removedGuests)
        .where(and(eq(removedGuests.eventId, eventId), eq(removedGuests.device, device)));
    return row !== undefined;
}

const removed = () => new ApiError(403, "removed", "The host removed you from this event.");

export async function hostGuest(event: Pick<EventRow, "id" | "hostId">): Promise<GuestRow> {
    const device = hostDevice(event.hostId);
    const existing = await guestFor(event.id, device);
    if (existing) return existing;
    const [host] = await db
        .select({ name: hosts.name })
        .from(hosts)
        .where(eq(hosts.id, event.hostId));
    await db
        .insert(guests)
        .values({ eventId: event.id, device, name: host?.name ?? "Host", isHost: true })
        .onConflictDoNothing();
    const made = await guestFor(event.id, device);
    if (!made) throw new Error("Host guest row missing");
    return made;
}

async function ownerOf(c: Context, event: EventRow): Promise<Host | null> {
    const host = await currentHost(c);
    return host && host.id === event.hostId ? host : null;
}

export async function requireGuest(c: Context, event: EventRow): Promise<GuestRow> {
    if (await ownerOf(c, event)) return hostGuest(event);
    const device = deviceOf(c);
    if (!device) throw new ApiError(401, "no-device", "This request needs a device id.");
    const guest = await guestFor(event.id, device);
    if (guest) return guest;
    if (await removedFrom(event.id, device)) throw removed();
    throw new ApiError(403, "not-joined", "Join the event first.");
}

export async function viewerFor(
    c: Context,
    event: EventRow,
): Promise<{ viewer: Exclude<Viewer, { kind: "anonymous" }>; guest: GuestRow }> {
    const host = await currentHost(c);
    if (host && host.id === event.hostId) {
        return { viewer: { kind: "host", hostId: host.id }, guest: await hostGuest(event) };
    }
    const device = deviceOf(c);
    const guest = device ? await guestFor(event.id, device) : null;
    if (guest) return { viewer: { kind: "guest", guestId: guest.id }, guest };
    if (!host && !device) throw new ApiError(401, "no-device", "This request needs a device id.");
    if (await removedFrom(event.id, device)) throw removed();
    throw new ApiError(403, "not-joined", "Join the event first.");
}

export async function guestCount(eventId: string): Promise<number> {
    const [row] = await db
        .select({ n: count() })
        .from(guests)
        .where(and(eq(guests.eventId, eventId), eq(guests.isHost, false)));
    return row?.n ?? 0;
}

export function photosOut(event: EventRow, now: Date): boolean {
    return canSeePhotos(event, { kind: "host", hostId: event.hostId }, now);
}

/** Every photo taken until the photos are out, then only the ones this viewer can see. */
export function countedShots(event: EventRow, now: Date, viewer: Viewer): SQL | undefined {
    if (!photosOut(event, now)) return inArray(shots.state, [...TAKEN_STATES]);
    if (viewer.kind === "anonymous" && event.settings.visibility === "host-only") return sql`false`;
    return and(
        eq(shots.state, "developed"),
        viewer.kind === "host" ? undefined : eq(shots.hidden, false),
        viewer.kind === "guest" && photoAccess(event, viewer, now) === "own"
            ? eq(shots.guestId, viewer.guestId)
            : undefined,
    );
}

type Looking = { role: "host" | "guest"; guest: GuestRow } | { role: "none"; removed: boolean };

async function lookingAt(c: Context, event: EventRow): Promise<Looking> {
    if (await ownerOf(c, event)) return { role: "host", guest: await hostGuest(event) };
    const device = deviceOf(c);
    const guest = device ? await guestFor(event.id, device) : null;
    if (guest) return { role: "guest", guest };
    return { role: "none", removed: await removedFrom(event.id, device) };
}

async function summary(event: EventRow, looking: Looking): Promise<EventSummary> {
    const now = new Date();
    const [host] = await db
        .select({ name: hosts.name })
        .from(hosts)
        .where(eq(hosts.id, event.hostId));
    const n = await guestCount(event.id);
    const [photos] = await db
        .select({ n: count(), people: countDistinct(shots.guestId) })
        .from(shots)
        .where(
            and(
                eq(shots.eventId, event.id),
                countedShots(
                    event,
                    now,
                    looking.role === "guest"
                        ? { kind: "guest", guestId: looking.guest.id }
                        : looking.role === "host"
                          ? { kind: "host", hostId: event.hostId }
                          : { kind: "anonymous" },
                ),
            ),
        );
    const s = event.settings;
    const allowance = event.unlimitedShots ? null : s.shotsPerGuest;
    const viewer: SummaryViewer =
        looking.role === "none"
            ? {
                  role: "none",
                  guestId: null,
                  shotsTaken: 0,
                  shotsLeft: allowance,
                  removed: looking.removed,
              }
            : {
                  role: looking.role,
                  guestId: looking.guest.id,
                  shotsTaken: looking.guest.shotsTaken,
                  shotsLeft: shotsLeft(event, looking.guest),
                  removed: false,
                  ...(looking.role === "guest" ? { hasEmail: looking.guest.email !== null } : {}),
              };
    return {
        code: event.code,
        title: s.title,
        occasion: s.occasion,
        state: dueState(event.state, s, event.revealedAt, now),
        hostName: host?.name ?? "",
        coverUrl: coverUrl(event),
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        timeZone: s.timeZone,
        revealMode: s.revealMode,
        revealsAt: revealTime(s).toISOString(),
        shotsPerGuest: allowance,
        look: s.look,
        visibility: s.visibility,
        guestCount: n,
        full: n >= event.guestLimit,
        guestLimit: looking.role === "host" ? event.guestLimit : null,
        photoCount: photos?.n ?? 0,
        photographerCount: photos?.people ?? 0,
        viewer,
        now: now.toISOString(),
    };
}

export async function createEvent(hostId: string, settings: EventSettings): Promise<EventRow> {
    for (let attempt = 0; attempt < 5; attempt++) {
        const [created] = await db
            .insert(events)
            .values({ hostId, code: joinCode(), settings, guestLimit: tier("free").guests })
            .onConflictDoNothing({ target: events.code })
            .returning();
        if (created) {
            await hostGuest(created);
            return created;
        }
    }
    throw new Error("Could not find a free join code");
}

export async function setState(event: EventRow, to: EventState): Promise<EventRow> {
    if (!canTransition(event.state, to)) {
        throw new ApiError(409, "wrong-state", `An event can't go from ${event.state} to ${to}.`);
    }
    const [updated] = await db
        .update(events)
        .set({ state: to })
        .where(and(eq(events.id, event.id), eq(events.state, event.state)))
        .returning();
    if (!updated) throw new ApiError(409, "wrong-state", "The event changed. Try again.");
    return updated;
}

async function revealMoved(before: EventRow, after: EventRow): Promise<void> {
    const was = revealTime(before.settings).toISOString();
    const now = revealTime(after.settings).toISOString();
    if (was !== now) await notifyQuietly(after, { type: "reveal-changed", revealsAt: now });
}

const emailsPerIp = limiter("guest-email-ip", 20, 60 * 60_000);
const emailsPerGuest = limiter("guest-email-guest", 5, 86_400_000);
const restoreSendsPerIp = limiter("restore-send-ip", 10, 15 * 60_000);
const restoreSendsPerEmail = limiter("restore-send-email", 3, 15 * 60_000);
const restoresPerIp = limiter("restore-ip", 20, 15 * 60_000);

function escapeHtml(value: string): string {
    return value.replace(
        /[&<>"']/g,
        (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
    );
}

const joinIndexUrl = process.env.JOIN_INDEX_URL || `${joinUrl}/index.html`;
let cachedIndex: { html: string; at: number } | null = null;

async function fetchJoinIndex(): Promise<string> {
    if (cachedIndex && Date.now() - cachedIndex.at < 5 * 60_000) return cachedIndex.html;
    const res = await fetch(joinIndexUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`index.html returned ${res.status}`);
    cachedIndex = { html: await res.text(), at: Date.now() };
    return cachedIndex.html;
}

export const joinPage = { index: fetchJoinIndex };

const FALLBACK_INDEX =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LingerCam</title></head><body></body></html>';

export function withPreview(html: string, tags: Record<string, string>, title: string): string {
    const metas = Object.entries(tags)
        .map(([property, content]) => {
            const attr = property.startsWith("twitter:") ? "name" : "property";
            return `<meta ${attr}="${property}" content="${escapeHtml(content)}">`;
        })
        .join("");
    const titled = /<title>[^<]*<\/title>/i.test(html)
        ? html.replace(/<title>[^<]*<\/title>/i, () => `<title>${escapeHtml(title)}</title>`)
        : html.replace(/<head[^>]*>/i, (open) => `${open}<title>${escapeHtml(title)}</title>`);
    return titled.replace(/<\/head>/i, () => `${metas}</head>`);
}

function icsText(value: string): string {
    return value.replace(/[\\;,]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, "\\n");
}

function icsTime(at: Date): string {
    return at
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}/, "");
}

function icsFold(line: string): string {
    const parts: string[] = [];
    let current = "";
    for (const ch of line) {
        const limit = parts.length === 0 ? 75 : 74;
        if (Buffer.byteLength(current + ch) > limit) {
            parts.push(current);
            current = "";
        }
        current += ch;
    }
    parts.push(current);
    return parts.join("\r\n ");
}

export function revealCalendar(event: EventRow, now = new Date()): string {
    const at = revealTime(event.settings);
    const link = `${joinUrl}/j/${event.code}`;
    const title = event.settings.title;
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//GalleoApp//LingerCam//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        `UID:reveal-${event.code}@lingercam.app`,
        `DTSTAMP:${icsTime(now)}`,
        `DTSTART:${icsTime(at)}`,
        `DTEND:${icsTime(new Date(at.getTime() + 15 * 60_000))}`,
        `SUMMARY:${icsText(`${title}: the photos are ready`)}`,
        `DESCRIPTION:${icsText(`Open the event to see them: ${link}`)}`,
        `URL:${link}`,
        "END:VEVENT",
        "END:VCALENDAR",
    ];
    return `${lines.map(icsFold).join("\r\n")}\r\n`;
}

export const eventRoutes = new Hono();

eventRoutes.get("/v1/events", async (c) => {
    const host = await requireHost(c);
    const rows = await db
        .select()
        .from(events)
        .where(and(eq(events.hostId, host.id), isNull(events.suspendedAt)))
        .orderBy(desc(events.createdAt));
    const counts = await eventCounts(rows.map((r) => r.id));
    return c.json({
        events: rows.map((r) => eventJson(r, counts.get(r.id) ?? { photoCount: 0, guestCount: 0 })),
    });
});

eventRoutes.post("/v1/events", async (c) => {
    const host = await requireHost(c);
    const settings = await body(c, EventSettings);
    if (settings.shotsPerGuest === null) {
        throw new ApiError(400, "needs-unlimited", "Unlimited shots needs the add-on.");
    }
    return c.json({ event: await hostEventJson(await createEvent(host.id, settings)) }, 201);
});

eventRoutes.get("/v1/events/:id", async (c) => {
    const event = await ownedEvent(await requireHost(c), c.req.param("id"));
    return c.json({ event: await hostEventJson(event) });
});

eventRoutes.patch("/v1/events/:id", async (c) => {
    const host = await requireHost(c);
    const before = await ownedEvent(host, c.req.param("id"));
    const patch = await body(c, EventSettingsPatch);
    const updated = await db.transaction(async (tx) => {
        const [event] = await tx
            .select()
            .from(events)
            .where(eq(events.id, before.id))
            .for("update");
        if (!event || event.suspendedAt) throw notFound();
        // The stored state moves on only when the reveal job runs, a little after the end.
        const now = new Date();
        const state = dueState(event.state, event.settings, event.revealedAt, now);
        const locked = lockedSettings({ state, settings: event.settings }, patch);
        if (locked.length > 0) {
            throw new ApiError(
                409,
                "locked",
                `These can't change once the event is ${state}: ${locked.join(", ")}.`,
            );
        }
        if (state === "live" && patch.endsAt && Date.parse(patch.endsAt) <= now.getTime()) {
            throw new ApiError(
                409,
                "already-over",
                "That end time has passed. Pick a later one, or end the event now.",
            );
        }
        if (
            state === "live" &&
            patch.endsAt &&
            Date.parse(patch.endsAt) < endLimits(event.settings, now).earliest.getTime()
        ) {
            throw new ApiError(409, "too-soon", "Pick a later end time, or end the event now.");
        }
        const next = { ...event.settings, ...patch };
        if (patch.revealMode !== undefined && patch.revealMode !== "custom") delete next.revealAt;
        const merged = EventSettings.safeParse(next);
        if (!merged.success) {
            throw new ApiError(400, "invalid-request", issueMessage(merged.error));
        }
        if (merged.data.shotsPerGuest === null && !event.unlimitedShots) {
            throw new ApiError(400, "needs-unlimited", "Unlimited shots needs the add-on.");
        }
        const [row] = await tx
            .update(events)
            .set({ settings: merged.data })
            .where(eq(events.id, before.id))
            .returning();
        return row ?? event;
    });
    if (updated.state === "live" || updated.state === "ended") {
        await scheduleReveal(updated);
        await revealMoved(before, updated);
        return c.json({ event: await hostEventJson((await advance(updated.id)) ?? updated) });
    }
    return c.json({ event: await hostEventJson(updated) });
});

eventRoutes.delete("/v1/events/:id", async (c) => {
    const event = await ownedEvent(await requireHost(c), c.req.param("id"));
    await deleteEvent(event);
    log("info", "event deleted", { eventId: event.id });
    return c.body(null, 204);
});

const COVER_MAX_BYTES = 3 * 1024 * 1024;

// Hosts whose cover uploads storage should refuse, so a local UI test sees a failed upload.
const refusingCovers = new Set<string>();

eventRoutes.post("/v1/dev/refuse-covers", async (c) => {
    if (!devRoutes) throw new ApiError(404, "not-found", "Not found.");
    const host = await requireHost(c);
    const { refuse } = await body(c, z.object({ refuse: z.boolean() }));
    if (refuse) refusingCovers.add(host.id);
    else refusingCovers.delete(host.id);
    return c.body(null, 204);
});

eventRoutes.post("/v1/events/:id/cover", async (c) => {
    const host = await requireHost(c);
    const event = await ownedEvent(host, c.req.param("id"));
    assertCoverEditable(event);
    const input = c.req.header("content-type")?.includes("json")
        ? await body(
              c,
              z.object({
                  contentType: z.literal("image/jpeg").default("image/jpeg"),
                  uploadId: z.uuid().optional(),
              }),
          )
        : undefined;
    const uploadId = input?.uploadId;
    if (uploadId) await removeLater(keys.coverFolder(event.id, uploadId), afterUploadsExpire());
    const signed = new URL(await uploadUrl(keys.coverUpload(event.id, uploadId), "image/jpeg"));
    if (devRoutes && refusingCovers.has(host.id)) {
        signed.searchParams.set("X-Amz-Signature", "0".repeat(64));
    }
    return c.json({
        uploadUrl: signed.toString(),
        coverUrl: coverUrl(event),
        version: event.coverVersion,
    });
});

function assertCoverEditable(event: EventRow): void {
    if (dueState(event.state, event.settings, event.revealedAt, new Date()) === "archived") {
        throw new ApiError(409, "locked", "This event is in the past.");
    }
}

async function changeCover(
    event: EventRow,
    upload: string | null,
    version?: number,
): Promise<EventRow> {
    return db.transaction(async (tx) => {
        const [current] = await tx
            .select()
            .from(events)
            .where(eq(events.id, event.id))
            .for("update");
        if (!current || current.suspendedAt) throw notFound();
        assertCoverEditable(current);
        if (version !== undefined && version !== current.coverVersion) {
            throw new ApiError(
                409,
                "cover-changed",
                "The cover has changed. Choose a photo again.",
            );
        }
        if (upload) await copy(upload, keys.cover(event.id));
        else await remove(keys.cover(event.id));
        const [updated] = await tx
            .update(events)
            .set({ hasCover: upload !== null, coverVersion: current.coverVersion + 1 })
            .where(eq(events.id, current.id))
            .returning();
        if (!updated) throw notFound();
        return updated;
    });
}

eventRoutes.post("/v1/events/:id/cover/done", async (c) => {
    const event = await ownedEvent(await requireHost(c), c.req.param("id"));
    const input = c.req.header("content-type")?.includes("json")
        ? await body(c, z.object({ uploadId: z.uuid(), version: z.int().nonnegative() }))
        : undefined;
    const upload = keys.coverUpload(event.id, input?.uploadId);
    const size = await objectSize(upload);
    if (size === null || size === 0) {
        throw new ApiError(409, "no-cover", "The cover photo hasn't arrived yet.");
    }
    if (size > COVER_MAX_BYTES) {
        await remove(upload);
        throw new ApiError(413, "too-large", "That photo is too large for a cover.");
    }
    const updated = await changeCover(event, upload, input?.version);
    await remove(upload).catch((error: unknown) =>
        log("warn", "cover cleanup failed", { error: errorDetail(error) }),
    );
    return c.json({ event: await hostEventJson(updated) });
});

eventRoutes.delete("/v1/events/:id/cover", async (c) => {
    const event = await ownedEvent(await requireHost(c), c.req.param("id"));
    return c.json({ event: await hostEventJson(await changeCover(event, null)) });
});

eventRoutes.post("/v1/events/:id/live", async (c) => {
    const event = await ownedEvent(await requireHost(c), c.req.param("id"));
    if (Date.parse(event.settings.endsAt) <= Date.now()) {
        throw new ApiError(409, "already-over", "The end time has passed. Pick a new one first.");
    }
    const live = await setState(event, "live");
    await scheduleReveal(live);
    return c.json({ event: await hostEventJson((await advance(live.id)) ?? live) });
});

export async function guestAt(event: EventRow, guestId: string): Promise<GuestRow | null> {
    if (!z.uuid().safeParse(guestId).success) return null;
    const [guest] = await db
        .select()
        .from(guests)
        .where(and(eq(guests.id, guestId), eq(guests.eventId, event.id)));
    return guest && !guest.isHost ? guest : null;
}

export async function removeGuest(event: EventRow, guest: GuestRow): Promise<number> {
    const theirs = await db.transaction(async (tx) => {
        await tx
            .select({ id: events.id })
            .from(events)
            .where(eq(events.id, event.id))
            .for("update");
        const [current] = await tx
            .select({ device: guests.device })
            .from(guests)
            .where(
                and(
                    eq(guests.id, guest.id),
                    eq(guests.eventId, event.id),
                    eq(guests.isHost, false),
                ),
            )
            .for("update");
        if (!current) return [];
        const photos = await tx
            .select({ id: shots.id, state: shots.state })
            .from(shots)
            .where(eq(shots.guestId, guest.id));
        await tx
            .insert(removedGuests)
            .values({ eventId: event.id, device: current.device })
            .onConflictDoNothing();
        const liked = await tx
            .delete(likes)
            .where(eq(likes.who, `guest:${guest.id}`))
            .returning({ shotId: likes.shotId });
        await tx.delete(guests).where(eq(guests.id, guest.id));
        for (const { shotId } of liked) {
            await tx
                .update(shots)
                .set({
                    likes: sql`(select count(*) from ${likes} l where l.shot_id = ${shotId})::int`,
                })
                .where(eq(shots.id, shotId));
        }
        return photos;
    });
    for (const shot of theirs) {
        await removeLater(keys.shotFolder(event.id, shot.id));
        if (shot.state === "reserved") {
            await removeLater(keys.shotFolder(event.id, shot.id), afterUploadsExpire());
        }
    }
    log("info", "guest removed", { eventId: event.id, photos: theirs.length });
    return theirs.length;
}

eventRoutes.delete("/v1/events/:id/guests/:guestId", async (c) => {
    const event = await ownedEvent(await requireHost(c), c.req.param("id"));
    const guest = await guestAt(event, c.req.param("guestId"));
    if (!guest) throw new ApiError(404, "not-found", "That guest isn't at this event.");
    await removeGuest(event, guest);
    return c.body(null, 204);
});

eventRoutes.post("/v1/events/:id/end", async (c) => {
    const owned = await ownedEvent(await requireHost(c), c.req.param("id"));
    const { event, now } = await db.transaction(async (tx) => {
        const [event] = await tx.select().from(events).where(eq(events.id, owned.id)).for("update");
        if (!event || event.suspendedAt) throw notFound();
        if (event.state !== "live")
            throw new ApiError(409, "wrong-state", "Only a live event can end.");
        const now = new Date();
        let settings = event.settings;
        if (Date.parse(settings.endsAt) > now.getTime()) {
            settings = { ...settings, endsAt: now.toISOString() };
            if (Date.parse(settings.startsAt) >= now.getTime()) {
                settings = {
                    ...settings,
                    startsAt: new Date(now.getTime() - 60_000).toISOString(),
                };
            }
            if (settings.revealAt !== undefined && Date.parse(settings.revealAt) < now.getTime()) {
                settings = { ...settings, revealAt: settings.endsAt };
            }
        }
        await tx.update(events).set({ settings }).where(eq(events.id, event.id));
        return { event, now };
    });
    const updated = await advance(event.id, now);
    if (updated) {
        await scheduleReveal(updated);
        if (updated.state !== "revealed") await revealMoved(event, updated);
    }
    return c.json({ event: await hostEventJson(updated ?? event) });
});

eventRoutes.get("/v1/e/:code", async (c) => {
    const event = await eventByCode(c);
    return c.json({ event: await summary(event, await lookingAt(c, event)) });
});

eventRoutes.get("/v1/joined", async (c) => {
    const device = deviceOf(c);
    if (!device) throw new ApiError(401, "no-device", "This request needs a device id.");
    const host = await currentHost(c);
    const rows = await db
        .select({ event: events, guest: guests })
        .from(guests)
        .innerJoin(events, eq(events.id, guests.eventId))
        .where(
            and(
                eq(guests.device, device),
                eq(guests.isHost, false),
                isNull(events.suspendedAt),
                // A signed-in host has their own events in GET /v1/events.
                host ? ne(events.hostId, host.id) : undefined,
            ),
        )
        .orderBy(desc(guests.joinedAt))
        .limit(100);
    const out: EventSummary[] = [];
    for (const r of rows) out.push(await summary(r.event, { role: "guest", guest: r.guest }));
    return c.json({ events: out });
});

eventRoutes.get("/v1/e/:code/cover", async (c) => {
    const event = await eventByCode(c);
    const size = event.hasCover ? await objectSize(keys.cover(event.id)) : null;
    if (size === null || size > MAX_UPLOAD_BYTES) {
        throw new ApiError(404, "no-cover", "This event has no cover photo yet.");
    }
    c.header("Cache-Control", "public, max-age=600");
    return c.redirect(await downloadUrl(keys.cover(event.id), 3600), 302);
});

eventRoutes.get("/v1/e/:code/page", async (c) => {
    const html = await joinPage.index().catch((error: unknown) => {
        log("warn", "join index unavailable", { error: errorDetail(error) });
        return FALLBACK_INDEX;
    });
    c.header("Cache-Control", "public, max-age=300");
    let event: EventRow;
    try {
        event = await eventByCode(c, pageMisses);
    } catch (error) {
        if (
            error instanceof ApiError &&
            (error.code === "not-found" || error.code === "too-many")
        ) {
            return c.html(html);
        }
        throw error;
    }
    const now = new Date();
    const state = dueState(event.state, event.settings, event.revealedAt, now);
    const inviting = joinsOpen(event.state, event.settings, event.revealedAt, now);
    const title = inviting
        ? `You're invited to shoot ${event.settings.title}`
        : state === "ended"
          ? `Come back to ${event.settings.title} on LingerCam`
          : `The photos from ${event.settings.title} are on LingerCam`;
    const tags: Record<string, string> = {
        "og:type": "website",
        "og:site_name": "LingerCam",
        "og:title": title,
        "og:description": !inviting
            ? "These photos are for the people who were there."
            : "Scan to join. No download needed.",
        "og:url": `${joinUrl}/${event.code}`,
        "twitter:card": event.hasCover ? "summary_large_image" : "summary",
    };
    const cover = coverUrl(event);
    if (cover) tags["og:image"] = cover;
    return c.html(withPreview(html, tags, title));
});

eventRoutes.get("/v1/e/:code/calendar.ics", async (c) => {
    const event = await eventByCode(c);
    c.header("Content-Type", "text/calendar; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="linger-${event.code}.ics"`);
    return c.body(revealCalendar(event));
});

eventRoutes.post("/v1/e/:code/join", async (c) => {
    const event = await eventByCode(c);
    if (await ownerOf(c, event)) {
        const own = await hostGuest(event);
        return c.json({ guest: guestJson(own), shotsLeft: shotsLeft(event, own) });
    }
    const input = await body(c, JoinRequest);
    const ip = clientIp(c);
    let result: { guest: GuestRow; locked: EventRow };
    let fullAt: number | null = null;
    try {
        result = await db.transaction(async (tx) => {
            const [locked] = await tx
                .select()
                .from(events)
                .where(eq(events.id, event.id))
                .for("update");
            if (!locked || locked.suspendedAt) throw notFound();
            const [existing] = await tx
                .select()
                .from(guests)
                .where(and(eq(guests.eventId, event.id), eq(guests.device, input.device)));
            if (await removedFrom(event.id, input.device, tx)) throw removed();
            if (existing) {
                if (existing.name === input.name) return { guest: existing, locked };
                const [renamed] = await tx
                    .update(guests)
                    .set({ name: input.name })
                    .where(eq(guests.id, existing.id))
                    .returning();
                return { guest: renamed ?? existing, locked };
            }
            const now = new Date();
            const state = dueState(locked.state, locked.settings, locked.revealedAt, now);
            if (state === "draft") {
                throw new ApiError(409, "not-open", "This event isn't open to new guests.");
            }
            if (!joinsOpen(locked.state, locked.settings, locked.revealedAt, now)) {
                throw new ApiError(
                    403,
                    "not-member",
                    "These photos are for the people who were there.",
                );
            }
            const [row] = await tx
                .select({ n: count() })
                .from(guests)
                .where(and(eq(guests.eventId, event.id), eq(guests.isHost, false)));
            const taken = row?.n ?? 0;
            if (taken >= locked.guestLimit) {
                if (locked.fullNoticeLimit !== locked.guestLimit) fullAt = locked.guestLimit;
                throw new ApiError(
                    409,
                    "event-full",
                    "This event is full. Ask the host to make room.",
                );
            }
            const [created] = await tx
                .insert(guests)
                .values({ eventId: event.id, device: input.device, name: input.name })
                .returning();
            if (!created) throw new Error("Guest insert returned nothing");
            // Counted only once the place is taken, and refused before the transaction commits.
            await placesPerAddressEvent.take(`${ip}:${event.id}`, tx);
            await placesPerAddress.take(ip, tx);
            if (taken + 1 >= locked.guestLimit) fullAt = locked.guestLimit;
            return { guest: created, locked };
        });
    } catch (error) {
        if (error instanceof ApiError && error.code === "event-full" && fullAt !== null) {
            await queueFull(event.id, fullAt);
        }
        throw error;
    }
    const { guest, locked } = result;
    if (fullAt !== null) await queueFull(event.id, fullAt);
    return c.json({
        guest: guestJson(guest),
        shotsLeft: shotsLeft(locked, guest),
        event: await summary(locked, { role: "guest", guest }),
    });
});

eventRoutes.get("/v1/e/:code/me", async (c) => {
    const event = await eventByCode(c);
    const guest = await requireGuest(c, event);
    const [failed] = await db
        .select({ n: count() })
        .from(shots)
        .where(and(eq(shots.guestId, guest.id), eq(shots.state, "failed")));
    return c.json({
        guest: guestJson(guest),
        shotsLeft: shotsLeft(event, guest),
        returned: failed?.n ?? 0,
    });
});

eventRoutes.get("/v1/e/:code/people", async (c) => {
    const event = await eventByCode(c);
    const { viewer } = await viewerFor(c, event);
    await hostGuest(event);
    const now = new Date();
    const counted = countedShots(event, now, viewer);
    const rows = await db
        .select({
            id: guests.id,
            name: guests.name,
            joinedAt: guests.joinedAt,
            isHost: guests.isHost,
            shots: sql<number>`count(${shots.id})::int`,
        })
        .from(guests)
        .leftJoin(shots, and(eq(shots.guestId, guests.id), counted))
        .where(eq(guests.eventId, event.id))
        .groupBy(guests.id)
        .orderBy(desc(guests.isHost), desc(sql`count(${shots.id})`), guests.joinedAt);
    const firsts = photosOut(event, now)
        ? await db
              .selectDistinctOn([shots.guestId], {
                  guestId: shots.guestId,
                  id: shots.id,
                  placeholder: shots.placeholder,
              })
              .from(shots)
              .where(and(eq(shots.eventId, event.id), counted, eq(shots.hidden, false)))
              .orderBy(shots.guestId, shots.takenAt, shots.id)
        : [];
    const faces = new Map(
        await Promise.all(
            firsts.map(async ({ guestId, id, placeholder }): Promise<[string, Face]> => {
                const thumbUrl = await photoUrl(keys.shot(event.id, id, "thumb"));
                return [guestId, { id, thumbUrl, placeholder }];
            }),
        ),
    );
    const people: Person[] = rows.map((r) => ({
        id: r.id,
        name: r.name,
        shots: r.shots,
        joinedAt: r.joinedAt.toISOString(),
        host: r.isHost,
        face: faces.get(r.id) ?? null,
    }));
    return c.json({
        people,
        ownOnly: photoAccess(event, viewer, now) === "own",
        guestLimit: viewer.kind === "host" ? event.guestLimit : null,
    });
});

eventRoutes.post("/v1/e/:code/email", async (c) => {
    const event = await eventByCode(c);
    const guest = await requireGuest(c, event);
    if (guest.isHost) {
        throw new ApiError(409, "host-row", "You'll hear about your own event in the app.");
    }
    const { email } = await body(c, GuestEmailRequest);
    await emailsPerIp.take(clientIp(c));
    await emailsPerGuest.take(guest.id);
    if (email) {
        const [taken] = await db
            .select({ id: guests.id })
            .from(guests)
            .where(
                and(eq(guests.eventId, event.id), eq(guests.email, email), ne(guests.id, guest.id)),
            );
        if (taken) {
            throw new ApiError(
                409,
                "email-taken",
                "Another guest at this event left that email. Use a different one.",
            );
        }
    }
    const [saved] = await db
        .update(guests)
        .set({ email })
        .where(eq(guests.id, guest.id))
        .returning();
    const state = dueState(event.state, event.settings, event.revealedAt, new Date());
    if (saved?.email && (state === "revealed" || state === "archived")) {
        await emailAfterReveal(event, guest.id);
    }
    return c.json({ email: saved?.email ?? null });
});

eventRoutes.post("/v1/e/:code/restore/send", async (c) => {
    const event = await eventByCode(c);
    const { email } = await body(c, RestoreSendRequest);
    await restoreSendsPerIp.take(clientIp(c));
    await restoreSendsPerEmail.take(email);
    const [guest] = await db
        .select({ id: guests.id, email: guests.email })
        .from(guests)
        .where(
            and(eq(guests.eventId, event.id), eq(guests.email, email), eq(guests.isHost, false)),
        );
    if (guest?.email) {
        emailRestore({ id: guest.id, email: guest.email }, event).catch((error: unknown) => {
            log("error", "restore email failed", { error: errorDetail(error) });
        });
    }
    return c.json({ sent: true });
});

eventRoutes.post("/v1/e/:code/restore", async (c) => {
    const event = await eventByCode(c);
    const input = await body(c, RestoreRequest);
    await restoresPerIp.take(clientIp(c));
    const issuedAfter = new Date(Date.now() - RESTORE_DAYS * 86_400_000);
    const guest = await db.transaction(async (tx) => {
        const [active] = await tx
            .select({ id: events.id })
            .from(events)
            .where(and(eq(events.id, event.id), isNull(events.suspendedAt)))
            .for("update");
        if (!active) throw notFound();
        if (await removedFrom(event.id, input.device, tx)) throw removed();
        const [found] = await tx
            .select()
            .from(guests)
            .where(
                and(
                    eq(guests.eventId, event.id),
                    eq(guests.restoreHash, hashToken(input.token)),
                    eq(guests.isHost, false),
                    gt(guests.restoreIssuedAt, issuedAfter),
                ),
            )
            .for("update");
        if (!found) {
            const [already] = await tx
                .select()
                .from(guests)
                .where(and(eq(guests.eventId, event.id), eq(guests.device, input.device)));
            if (already && !already.isHost) return already;
            throw new ApiError(
                404,
                "bad-link",
                "That link has expired, was used already or belongs to another event.",
            );
        }
        const used = { restoreHash: null, restoreIssuedAt: null };
        if (found.device === input.device) {
            await tx.update(guests).set(used).where(eq(guests.id, found.id));
            return found;
        }
        const [here] = await tx
            .select()
            .from(guests)
            .where(
                and(
                    eq(guests.eventId, event.id),
                    eq(guests.device, input.device),
                    ne(guests.id, found.id),
                ),
            );
        if (here && here.shotsTaken > 0) {
            throw new ApiError(
                409,
                "already-joined",
                "This device already joined as someone else.",
            );
        }
        if (here) await tx.delete(guests).where(eq(guests.id, here.id));
        const [moved] = await tx
            .update(guests)
            .set({ device: input.device, ...used })
            .where(eq(guests.id, found.id))
            .returning();
        return moved ?? found;
    });
    return c.json({ guest: guestJson(guest), shotsLeft: shotsLeft(event, guest) });
});

eventRoutes.post("/v1/push", async (c) => {
    const host = await currentHost(c);
    const device = deviceOf(c);
    if (!host && !device) throw new ApiError(401, "no-device", "This request needs a device id.");
    const { token } = await body(
        c,
        z.object({ token: z.string().regex(/^(Expo|Exponent)PushToken\[[^\]]+\]$/) }),
    );
    const owner = { hostId: host?.id ?? null, device, updatedAt: new Date() };
    const stale = new Date(Date.now() - 30 * 86_400_000);
    const stored = await db
        .insert(pushTokens)
        .values({ token, ...owner })
        .onConflictDoUpdate({
            target: pushTokens.token,
            set: owner,
            setWhere:
                or(
                    host ? eq(pushTokens.hostId, host.id) : sql`false`,
                    device ? eq(pushTokens.device, device) : sql`false`,
                    lt(pushTokens.updatedAt, stale),
                ) ?? sql`false`,
        })
        .returning({ token: pushTokens.token });
    // A phone keeps its own reminder unless a push will really come.
    return c.json({ stored: true, sends: stored.length > 0 && push.ready() });
});

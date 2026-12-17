import { JoinRequest, normalizeJoinCode } from "@linger/core/events";
import { and, asc, count, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import {
    db,
    events,
    guests,
    hosts,
    purchases,
    pushTokens,
    sessions,
    shots,
    startQueue,
    stopQueue,
} from "./db.ts";
import { deleteHost } from "./deletion.ts";
import { guestAt, removeGuest, type EventRow } from "./events.ts";
import { downloadUrl, keys } from "./storage.ts";

// What support runs for requests that arrive by email: an account's data, deleting an account,
// finding an event by its name, and correcting or removing a guest at an event. The steps around it, including how a request is checked,
// are in .docs/support.md. Each change shows what it would do until it's run again with --yes.

/** The longest a signed S3 link can last, so the person has a week to download their photos. */
const EXPORT_LINK_SECONDS = 7 * 86_400;

interface PhotoLine {
    event: string;
    takenAt: string;
    state: string;
    url: string | null;
}

export interface SupportExport {
    email: string;
    exportedAt: string;
    host: {
        email: string;
        name: string;
        createdAt: string;
        sessions: { createdAt: string; expiresAt: string }[];
        pushTokens: number;
        events: {
            code: string;
            title: string;
            occasion: string;
            state: string;
            startsAt: string;
            endsAt: string;
            timeZone: string;
            revealMode: string;
            shotsPerGuest: number | null;
            visibility: string;
            look: string;
            tier: string;
            guestLimit: number;
            hasCover: boolean;
            createdAt: string;
            guests: number;
            photos: number;
        }[];
        photos: PhotoLine[];
        purchases: {
            productId: string;
            store: string;
            transactionId: string;
            event: string | null;
            createdAt: string;
            refundedAt: string | null;
        }[];
    } | null;
    guestPlaces: {
        event: string;
        title: string;
        name: string;
        email: string | null;
        joinedAt: string;
        photos: PhotoLine[];
    }[];
}

const normalEmail = (email: string) => email.trim().toLowerCase();

async function hostByEmail(email: string) {
    const [host] = await db
        .select()
        .from(hosts)
        .where(eq(hosts.email, normalEmail(email)));
    return host ?? null;
}

async function eventByCode(code: string): Promise<EventRow> {
    const normal = normalizeJoinCode(code) ?? code.trim().toUpperCase();
    const [event] = await db.select().from(events).where(eq(events.code, normal));
    if (!event) throw new Error(`There's no event with the code ${code}`);
    return event;
}

/** A guest row's photos, with a week-long download link for each developed one. */
async function photosOf(guestId: string, code: string): Promise<PhotoLine[]> {
    const rows = await db
        .select()
        .from(shots)
        .where(eq(shots.guestId, guestId))
        .orderBy(asc(shots.takenAt));
    return Promise.all(
        rows.map(async (shot) => ({
            event: code,
            takenAt: shot.takenAt.toISOString(),
            state: shot.state,
            url:
                shot.state === "developed"
                    ? await downloadUrl(
                          keys.shot(shot.eventId, shot.id, "developed"),
                          EXPORT_LINK_SECONDS,
                      )
                    : null,
        })),
    );
}

/** The events where this address was left as a guest's email. */
function placesOf(address: string) {
    return db
        .select({ guest: guests, event: events })
        .from(guests)
        .innerJoin(events, eq(events.id, guests.eventId))
        .where(and(eq(guests.email, address), eq(guests.isHost, false)))
        .orderBy(asc(guests.joinedAt));
}

/** Everything LingerCam keeps about an address: the host account, and places it left as a guest. */
export async function accountExport(email: string): Promise<SupportExport> {
    const address = normalEmail(email);
    const host = await hostByEmail(address);
    const places = await placesOf(address);
    return {
        email: address,
        exportedAt: new Date().toISOString(),
        host: host ? await hostExport(host) : null,
        guestPlaces: await Promise.all(
            places.map(async ({ guest, event }) => ({
                event: event.code,
                title: event.settings.title,
                name: guest.name,
                email: guest.email,
                joinedAt: guest.joinedAt.toISOString(),
                photos: await photosOf(guest.id, event.code),
            })),
        ),
    };
}

async function hostExport(host: typeof hosts.$inferSelect): Promise<SupportExport["host"]> {
    const owned = await db
        .select()
        .from(events)
        .where(eq(events.hostId, host.id))
        .orderBy(asc(events.createdAt));
    const ids = owned.map((e) => e.id);
    const people = ids.length
        ? await db
              .select({ eventId: guests.eventId, n: count() })
              .from(guests)
              .where(and(inArray(guests.eventId, ids), eq(guests.isHost, false)))
              .groupBy(guests.eventId)
        : [];
    const taken = ids.length
        ? await db
              .select({ eventId: shots.eventId, n: count() })
              .from(shots)
              .where(inArray(shots.eventId, ids))
              .groupBy(shots.eventId)
        : [];
    const countFor = (rows: { eventId: string; n: number }[], id: string) =>
        rows.find((r) => r.eventId === id)?.n ?? 0;
    const ownRows = ids.length
        ? await db
              .select({ id: guests.id, eventId: guests.eventId })
              .from(guests)
              .where(and(inArray(guests.eventId, ids), eq(guests.isHost, true)))
        : [];
    const codeOf = (id: string | null) => owned.find((e) => e.id === id)?.code ?? null;
    const bought = await db
        .select()
        .from(purchases)
        .where(eq(purchases.hostId, host.id))
        .orderBy(asc(purchases.createdAt));
    const signedIn = await db
        .select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt })
        .from(sessions)
        .where(eq(sessions.hostId, host.id));
    const [tokens] = await db
        .select({ n: count() })
        .from(pushTokens)
        .where(eq(pushTokens.hostId, host.id));
    return {
        email: host.email,
        name: host.name,
        createdAt: host.createdAt.toISOString(),
        sessions: signedIn.map((s) => ({
            createdAt: s.createdAt.toISOString(),
            expiresAt: s.expiresAt.toISOString(),
        })),
        pushTokens: tokens?.n ?? 0,
        events: owned.map((e) => ({
            code: e.code,
            title: e.settings.title,
            occasion: e.settings.occasion,
            state: e.state,
            startsAt: e.settings.startsAt,
            endsAt: e.settings.endsAt,
            timeZone: e.settings.timeZone,
            revealMode: e.settings.revealMode,
            shotsPerGuest: e.settings.shotsPerGuest,
            visibility: e.settings.visibility,
            look: e.settings.look,
            tier: e.tier,
            guestLimit: e.guestLimit,
            hasCover: e.hasCover,
            createdAt: e.createdAt.toISOString(),
            guests: countFor(people, e.id),
            photos: countFor(taken, e.id),
        })),
        photos: (
            await Promise.all(ownRows.map((r) => photosOf(r.id, codeOf(r.eventId) ?? "")))
        ).flat(),
        purchases: bought.map((p) => ({
            productId: p.productId,
            store: p.store,
            transactionId: p.transactionId,
            event: codeOf(p.eventId),
            createdAt: p.createdAt.toISOString(),
            refundedAt: p.refundedAt?.toISOString() ?? null,
        })),
    };
}

/** A place this address joined as a guest, for `remove-guest`. */
export interface GuestPlace {
    event: string;
    guest: string;
}

export type DeletionResult =
    | { found: false; email: string; guestPlaces: GuestPlace[] }
    | {
          found: true;
          deleted: boolean;
          email: string;
          events: string[];
          purchases: number;
          guestPlaces: GuestPlace[];
      };

/**
 * Deletes the account with this address the way Delete account in the app does: every event is
 * torn down, devices hear quietly, and the files follow in a job. Without `confirmed` it only
 * says what would go. Places the address joined as a guest are listed, not removed: each one is
 * removed with `remove-guest`.
 */
export async function deleteAccount(email: string, confirmed: boolean): Promise<DeletionResult> {
    const address = normalEmail(email);
    const host = await hostByEmail(address);
    const guestPlaces = (await placesOf(address)).map(({ guest, event }) => ({
        event: event.code,
        guest: guest.id,
    }));
    if (!host) return { found: false, email: address, guestPlaces };
    const owned = await db
        .select({ code: events.code })
        .from(events)
        .where(eq(events.hostId, host.id))
        .orderBy(asc(events.createdAt));
    const [bought] = await db
        .select({ n: count() })
        .from(purchases)
        .where(eq(purchases.hostId, host.id));
    const result = {
        found: true as const,
        deleted: false,
        email: address,
        events: owned.map((e) => e.code),
        purchases: bought?.n ?? 0,
        guestPlaces,
    };
    if (!confirmed) return result;
    await deleteHost(host.id);
    return { ...result, deleted: true };
}

export interface EventLine {
    code: string;
    title: string;
    state: string;
    startsAt: string;
    hostName: string;
    hostEmail: string;
}

/**
 * Events whose title holds `text`, newest first, for a guest who writes in with the event's name
 * rather than its code. The host's address is where support asks about a guest who left no email.
 */
export async function eventsNamed(text: string): Promise<EventLine[]> {
    const pattern = `%${text.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = await db
        .select({ event: events, hostName: hosts.name, hostEmail: hosts.email })
        .from(events)
        .innerJoin(hosts, eq(hosts.id, events.hostId))
        .where(ilike(sql<string>`${events.settings}->>'title'`, pattern))
        .orderBy(desc(events.createdAt))
        .limit(50);
    return rows.map(({ event, hostName, hostEmail }) => ({
        code: event.code,
        title: event.settings.title,
        state: event.state,
        startsAt: event.settings.startsAt,
        hostName,
        hostEmail,
    }));
}

export interface GuestLine {
    id: string;
    name: string;
    email: string | null;
    joinedAt: string;
    photos: number;
}

/** The people who joined an event, so a guest who writes in can be found by name or email. */
export async function guestsAt(code: string): Promise<GuestLine[]> {
    const event = await eventByCode(code);
    const rows = await db
        .select()
        .from(guests)
        .where(and(eq(guests.eventId, event.id), eq(guests.isHost, false)))
        .orderBy(asc(guests.joinedAt));
    const taken = await db
        .select({ guestId: shots.guestId, n: count() })
        .from(shots)
        .where(eq(shots.eventId, event.id))
        .groupBy(shots.guestId);
    return rows.map((g) => ({
        id: g.id,
        name: g.name,
        email: g.email,
        joinedAt: g.joinedAt.toISOString(),
        photos: taken.find((t) => t.guestId === g.id)?.n ?? 0,
    }));
}

export type GuestRemoval =
    { found: false } | { found: true; removed: boolean; name: string; photos: number };

/**
 * Removes a guest who asked to leave an event, with their name, email, photos and likes, as the
 * host's Remove does. Without `confirmed` it only says what would go.
 */
export async function removeGuestAt(
    code: string,
    guestId: string,
    confirmed: boolean,
): Promise<GuestRemoval> {
    const event = await eventByCode(code);
    const guest = await guestAt(event, guestId);
    if (!guest) return { found: false };
    const [taken] = await db.select({ n: count() }).from(shots).where(eq(shots.guestId, guest.id));
    const result = {
        found: true as const,
        removed: false,
        name: guest.name,
        photos: taken?.n ?? 0,
    };
    if (!confirmed) return result;
    await removeGuest(event, guest);
    return { ...result, removed: true };
}

export type GuestRename =
    { found: false } | { found: true; renamed: boolean; from: string; to: string };

/** Corrects the name a guest joined under, which the join sheet doesn't offer once they're in. */
export async function renameGuestAt(
    code: string,
    guestId: string,
    name: string,
    confirmed: boolean,
): Promise<GuestRename> {
    const { name: to } = JoinRequest.pick({ name: true }).parse({ name });
    const event = await eventByCode(code);
    const guest = await guestAt(event, guestId);
    if (!guest) return { found: false };
    const result = { found: true as const, renamed: false, from: guest.name, to };
    if (!confirmed) return result;
    await db.update(guests).set({ name: to }).where(eq(guests.id, guest.id));
    return { ...result, renamed: true };
}

const USAGE = `Usage, from apps/api:
  pnpm support export <email>
  pnpm support delete <email> [--yes]
  pnpm support events "<part of the event's name>"
  pnpm support guests <event code>
  pnpm support rename-guest <event code> <guest id> "<new name>" [--yes]
  pnpm support remove-guest <event code> <guest id> [--yes]`;

async function run(args: string[]): Promise<unknown> {
    const confirmed = args.includes("--yes");
    const [command, first, second, third] = args.filter((a) => a !== "--yes");
    if (command === "export" && first) return accountExport(first);
    if (command === "delete" && first) return deleteAccount(first, confirmed);
    if (command === "events" && first) return eventsNamed(first);
    if (command === "guests" && first) return guestsAt(first);
    if (command === "rename-guest" && first && second && third) {
        return renameGuestAt(first, second, third, confirmed);
    }
    if (command === "remove-guest" && first && second) {
        return removeGuestAt(first, second, confirmed);
    }
    throw new Error(USAGE);
}

if (import.meta.main) {
    // The result is the only thing on stdout, so it can go straight into a file; errors still
    // reach stderr and Sentry.
    process.env.LOG_SILENT = "1";
    startQueue()
        .then(() => run(process.argv.slice(2)))
        .then(async (result) => {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
            await stopQueue();
            process.exit(0);
        })
        .catch(async (error: unknown) => {
            process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
            await stopQueue();
            process.exit(1);
        });
}

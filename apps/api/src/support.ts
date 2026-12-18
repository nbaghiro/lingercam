import { canSeeShot, type Viewer } from "@linger/core/shots";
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

const EXPORT_LINK_SECONDS = 7 * 86_400;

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

async function photosOf(guestId: string, event: EventRow, viewer: Viewer) {
    const rows = await db
        .select()
        .from(shots)
        .where(eq(shots.guestId, guestId))
        .orderBy(asc(shots.takenAt));
    return Promise.all(
        rows.map(async (shot) => ({
            event: event.code,
            takenAt: shot.takenAt.toISOString(),
            state: shot.state,
            url: canSeeShot(event, viewer, shot, new Date())
                ? await downloadUrl(
                      keys.shot(shot.eventId, shot.id, "developed"),
                      EXPORT_LINK_SECONDS,
                  )
                : null,
        })),
    );
}

function placesOf(address: string, guestId: string) {
    return db
        .select({ guest: guests, event: events })
        .from(guests)
        .innerJoin(events, eq(events.id, guests.eventId))
        .where(and(eq(guests.email, address), eq(guests.id, guestId), eq(guests.isHost, false)))
        .orderBy(asc(guests.joinedAt));
}

export async function accountExport(email: string, confirmedGuest?: string) {
    const address = normalEmail(email);
    const host = await hostByEmail(address);
    const places = confirmedGuest ? await placesOf(address, confirmedGuest) : [];
    if (confirmedGuest && !places.length)
        throw new Error("Guest does not match the confirmed address");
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
                photos: await photosOf(guest.id, event, { kind: "guest", guestId: guest.id }),
            })),
        ),
    };
}

async function hostExport(host: typeof hosts.$inferSelect) {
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
            await Promise.all(
                owned.flatMap((event) => {
                    const row = ownRows.find((r) => r.eventId === event.id);
                    return row ? [photosOf(row.id, event, { kind: "host", hostId: host.id })] : [];
                }),
            )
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

export type DeletionResult =
    | { found: false; email: string }
    | {
          found: true;
          deleted: boolean;
          email: string;
          events: string[];
          purchases: number;
      };

export async function deleteAccount(email: string, confirmed: boolean): Promise<DeletionResult> {
    const address = normalEmail(email);
    const host = await hostByEmail(address);
    if (!host) return { found: false, email: address };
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
  pnpm --silent support export <email> [--host-confirmed <guest id>]
  pnpm --silent support delete <email> [--yes]
  pnpm --silent support events "<part of the event's name>"
  pnpm --silent support guests <event code>
  pnpm --silent support rename-guest <event code> <guest id> "<new name>" [--host-confirmed --yes]
  pnpm --silent support remove-guest <event code> <guest id> [--host-confirmed --yes]`;

async function run(args: string[]): Promise<unknown> {
    const [command, first, second, third, fourth, fifth] = args;
    if (!first) throw new Error(USAGE);
    if (
        command === "export" &&
        (args.length === 2 || (second === "--host-confirmed" && third && args.length === 4))
    )
        return accountExport(first, third);
    if (command === "delete" && (args.length === 2 || (args.length === 3 && second === "--yes")))
        return deleteAccount(first, second === "--yes");
    if (command === "events" && args.length === 2) return eventsNamed(first);
    if (command === "guests" && args.length === 2) return guestsAt(first);
    if (
        command === "rename-guest" &&
        second &&
        third &&
        (args.length === 4 ||
            (args.length === 6 && fourth === "--host-confirmed" && fifth === "--yes"))
    )
        return renameGuestAt(first, second, third, fifth === "--yes");
    if (
        command === "remove-guest" &&
        second &&
        (args.length === 3 ||
            (args.length === 5 && third === "--host-confirmed" && fourth === "--yes"))
    )
        return removeGuestAt(first, second, fourth === "--yes");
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

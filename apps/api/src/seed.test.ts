import { MAKE_ROOM_AT } from "@linger/core/pricing";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, events, guests, shots, stopQueue } from "./db.ts";
import { adoptSeedGuests, leaveSeedGuests, resetSeedGuests, seed } from "./seed.ts";
import { list } from "./storage.ts";
import { revealTime } from "@linger/core/reveal";

afterAll(stopQueue);

async function snapshot(codes: string[]) {
    const rows = await db.select().from(events).where(inArray(events.code, codes));
    const out: Record<
        string,
        { state: string; guests: number; hosts: number; developed: number; objects: number }
    > = {};
    for (const e of rows) {
        const people = await db.select().from(guests).where(eq(guests.eventId, e.id));
        out[e.settings.title] = {
            state: e.state,
            guests: people.filter((g) => !g.isHost).length,
            hosts: people.filter((g) => g.isHost).length,
            developed: (await db.select().from(shots).where(eq(shots.eventId, e.id))).filter(
                (s) => s.state === "developed",
            ).length,
            objects: (await list(`events/${e.id}/`)).length,
        };
    }
    return out;
}

describe("seed", () => {
    const at = new Date();
    let first: Awaited<ReturnType<typeof seed>>;

    beforeAll(async () => {
        first = await seed(at, { crowds: false });
    }, 120_000);

    test(
        "loads the demo events and gives the same result when run again",
        { timeout: 120_000 },
        async () => {
            const before = await snapshot(first.codes);
            expect(before).toEqual({
                "Emma & Daniel's Wedding day": {
                    state: "revealed",
                    guests: 8,
                    hosts: 1,
                    developed: 24,
                    objects: 49,
                },
                "Maya turns thirty": {
                    state: "live",
                    guests: 5,
                    hosts: 1,
                    developed: 8,
                    objects: 17,
                },
                "Jun's housewarming": {
                    state: "ended",
                    guests: 8,
                    hosts: 1,
                    developed: 6,
                    objects: 13,
                },
                "Sam & Ria's wedding": {
                    state: "live",
                    guests: 3,
                    hosts: 1,
                    developed: 0,
                    objects: 1,
                },
                "Game night": { state: "live", guests: 9, hosts: 1, developed: 4, objects: 9 },
                "Sunday brunch": { state: "live", guests: 5, hosts: 1, developed: 6, objects: 13 },
                "Book club": { state: "revealed", guests: 4, hosts: 1, developed: 6, objects: 13 },
                "Street festival": {
                    state: "revealed",
                    guests: 250,
                    hosts: 1,
                    developed: 12,
                    objects: 25,
                },
                "Ines's leaving drinks": {
                    state: "live",
                    guests: 4,
                    hosts: 1,
                    developed: 12,
                    objects: 25,
                },
                "Friday office drinks": {
                    state: "live",
                    guests: 5,
                    hosts: 1,
                    developed: 5,
                    objects: 11,
                },
                "Team retreat": { state: "live", guests: 6, hosts: 1, developed: 7, objects: 15 },
                "Supper club": { state: "live", guests: 10, hosts: 1, developed: 3, objects: 7 },
                "Market morning": {
                    state: "revealed",
                    guests: 3,
                    hosts: 1,
                    developed: 5,
                    objects: 11,
                },
                "Summer picnic": {
                    state: "archived",
                    guests: 4,
                    hosts: 1,
                    developed: 6,
                    objects: 13,
                },
                "Karaoke night": { state: "ended", guests: 8, hosts: 1, developed: 4, objects: 9 },
                "Priya & Sam's wedding": {
                    state: "live",
                    guests: 150,
                    hosts: 1,
                    developed: 0,
                    objects: 1,
                },
                "Tofino, the long weekend": {
                    state: "draft",
                    guests: 0,
                    hosts: 1,
                    developed: 0,
                    objects: 1,
                },
            });
            const [club] = await db.select().from(events).where(eq(events.code, "BKCB27"));
            const clubShots = await db
                .select()
                .from(shots)
                .where(eq(shots.eventId, club?.id ?? ""));
            expect(clubShots.filter((s) => s.hidden)).toHaveLength(1);
            expect(clubShots.filter((s) => s.reports > 0)).toHaveLength(2);
            const [wedding] = await db.select().from(events).where(eq(events.code, "EMMADN"));
            if (!wedding) throw new Error("missing seeded event");
            await db.insert(events).values({
                code: "STRAY1",
                hostId: first.hostId,
                settings: wedding.settings,
                guestLimit: 10,
            });
            const second = await seed(at, { crowds: false });
            expect(second.hostId).toBe(first.hostId);
            const left = await db.select().from(events).where(eq(events.hostId, first.hostId));
            expect(left.map((e) => e.code).sort()).toEqual([...second.codes].sort());
            expect(await snapshot(second.codes)).toEqual(before);
        },
    );

    test(
        "Make room shows at the events that offer it, so a closed one hides it for that reason",
        { timeout: 120_000 },
        async () => {
            const codes = ["GAMENT", "SPPR6C", "KRK2NT", "JNHSWM"];
            const rows = await db.select().from(events).where(inArray(events.code, codes));
            for (const e of rows) {
                const people = await db.select().from(guests).where(eq(guests.eventId, e.id));
                const joined = people.filter((g) => !g.isHost).length;
                expect(joined / e.guestLimit, e.code).toBeGreaterThanOrEqual(MAKE_ROOM_AT);
            }
            expect(rows).toHaveLength(codes.length);
        },
    );

    test(
        "the demo guest's places move to a device and back, and repeating either is safe",
        { timeout: 120_000 },
        async () => {
            const device = "demo-guest-test-device";
            const mine = () => db.select().from(guests).where(eq(guests.device, device));
            const adopted = await adoptSeedGuests(device);
            expect(adopted.sort()).toEqual(
                [
                    "BKCB27",
                    "BRNCH5",
                    "DRNKS4",
                    "EMMADN",
                    "FFCE7D",
                    "FSTV28",
                    "JNHSWM",
                    "MAYA3X",
                    "RTRT5W",
                    "SATWED",
                    "TRVA7M",
                ].sort(),
            );
            const places = await mine();
            expect(places).toHaveLength(11);
            await adoptSeedGuests(device);
            expect((await mine()).map((g) => g.id).sort()).toEqual(places.map((g) => g.id).sort());
            const [drinks] = await db.select().from(events).where(eq(events.code, "DRNKS4"));
            expect(places.find((g) => g.eventId === drinks?.id)?.shotsTaken).toBe(10);
            await leaveSeedGuests(device);
            await leaveSeedGuests(device);
            expect(await mine()).toHaveLength(0);
            expect(await adoptSeedGuests(device)).toHaveLength(11);
            await leaveSeedGuests(device);
        },
    );

    test(
        "Friday office drinks closes 9 minutes after the seed and shows its photos later",
        { timeout: 120_000 },
        async () => {
            const [drinks] = await db.select().from(events).where(eq(events.code, "FFCE7D"));
            if (!drinks) throw new Error("FFCE7D wasn't seeded");
            const endsAt = Date.parse(drinks.settings.endsAt);
            expect(endsAt - at.getTime()).toBe(9 * 60_000);
            expect(revealTime(drinks.settings).getTime()).toBeGreaterThan(endsAt);
        },
    );

    test(
        "a device that joined a demo event on its own leaves the demo guest's places cleanly",
        { timeout: 120_000 },
        async () => {
            const device = "joined-on-its-own-device";
            const [maya] = await db.select().from(events).where(eq(events.code, "MAYA3X"));
            if (!maya) throw new Error("MAYA3X wasn't seeded");
            await db.insert(guests).values({ eventId: maya.id, device, name: "Robin" });
            await leaveSeedGuests(device);
            expect(await db.select().from(guests).where(eq(guests.device, device))).toEqual([]);
            const seat = await db
                .select()
                .from(guests)
                .where(eq(guests.device, "seed-maya3x-guest-0"));
            expect(seat).toHaveLength(1);
        },
    );

    test(
        "only the demo guest gets the place back after a rename or a same-name join",
        { timeout: 120_000 },
        async () => {
            const seat = "seed-maya3x-guest-0";
            const [before] = await db.select().from(guests).where(eq(guests.device, seat));
            if (!before) throw new Error("MAYA3X wasn't seeded");
            const photos = () =>
                db
                    .select({ id: shots.id })
                    .from(shots)
                    .where(eq(shots.guestId, before.id))
                    .orderBy(shots.id);
            const original = await photos();
            expect(original.length).toBeGreaterThan(0);
            const holder = "seat-holder-test-device";
            expect(await adoptSeedGuests(holder)).toContain("MAYA3X");
            await resetSeedGuests();
            expect(await db.select().from(guests).where(eq(guests.device, seat))).toMatchObject([
                { id: before.id },
            ]);
            expect(await photos()).toEqual(original);
            const other = "own-join-test-device";
            for (const order of [
                [other, holder],
                [holder, other],
            ]) {
                expect(await adoptSeedGuests(holder)).toContain("MAYA3X");
                expect(await adoptSeedGuests(other)).not.toContain("MAYA3X");
                await db.update(guests).set({ name: "Renamed" }).where(eq(guests.id, before.id));
                await db
                    .insert(guests)
                    .values({ eventId: before.eventId, device: other, name: before.name });
                for (const device of order) await leaveSeedGuests(device);
                expect(await db.select().from(guests).where(eq(guests.device, other))).toEqual([]);
                expect(await db.select().from(guests).where(eq(guests.device, seat))).toMatchObject(
                    [{ id: before.id, name: "Renamed" }],
                );
                expect(await photos()).toEqual(original);
            }
        },
    );
});

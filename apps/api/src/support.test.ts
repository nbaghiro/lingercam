import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
    db,
    emailCodes,
    events,
    guests,
    hosts,
    purchases,
    removedGuests,
    shots,
    startQueue,
    stopQueue,
} from "./db.ts";
import { startDeletionWorkers } from "./deletion.ts";
import { push } from "./notify.ts";
import { developShot } from "./shots.ts";
import { keys, list } from "./storage.ts";
import {
    accountExport,
    deleteAccount,
    eventsNamed,
    guestsAt,
    removeGuestAt,
    renameGuestAt,
} from "./support.ts";
import { call, join, newDevice, newEvent, newHost, shoot, waitFor } from "./testing.ts";

beforeAll(async () => {
    await startQueue();
    await startDeletionWorkers();
});
afterAll(stopQueue);

async function hostWithEmail(): Promise<{ token: string; hostId: string; email: string }> {
    const { token, hostId } = await newHost("Robin Vale");
    const [host] = await db.select().from(hosts).where(eq(hosts.id, hostId));
    return { token, hostId, email: host?.email ?? "" };
}

describe("support requests by email", () => {
    test("an export holds what LingerCam keeps for an address, as a host and as a guest", async () => {
        const { token, email } = await hostWithEmail();
        const mine = await newEvent(token, { live: true, settings: { title: "Robin's party" } });
        await call("POST", "/v1/billing/dev-claim", {
            token,
            json: { eventId: mine.id, productId: "linger.tier.30" },
        });
        const other = await newEvent((await newHost()).token, {
            live: true,
            settings: { revealMode: "right-away", title: "Someone else's party" },
        });
        const place = await join(other.code, "Robin");
        await call("POST", `/v1/e/${other.code}/email`, {
            device: place.device,
            json: { email },
        });
        await developShot(await shoot(other.code, place.device));
        const stranger = await join(other.code, "Not Robin");
        await call("POST", `/v1/e/${other.code}/email`, {
            device: stranger.device,
            json: { email: `someone-${randomBytes(4).toString("hex")}@example.com` },
        });

        expect((await accountExport(email)).guestPlaces).toEqual([]);
        await expect(accountExport(email, stranger.guestId)).rejects.toThrow("does not match");
        const data = await accountExport(email, place.guestId);
        expect(data.email).toBe(email);
        expect(data.host).toMatchObject({ email, name: "Robin Vale" });
        expect(data.host?.events).toEqual([
            expect.objectContaining({ code: mine.code, title: "Robin's party", guests: 0 }),
        ]);
        expect(data.host?.purchases).toEqual([
            expect.objectContaining({ productId: "linger.tier.30", event: mine.code }),
        ]);
        expect(data.guestPlaces).toEqual([
            expect.objectContaining({ event: other.code, name: "Robin", email }),
        ]);
        const photo = data.guestPlaces[0]?.photos[0];
        expect(photo?.state).toBe("developed");
        expect(photo?.url).toMatch(/^http/);
        await db.update(shots).set({ hidden: true }).where(eq(shots.guestId, place.guestId));
        const hidden = await accountExport(email, place.guestId);
        expect(hidden.guestPlaces[0]?.photos[0]?.url).toBeNull();
        expect(JSON.stringify(data)).not.toContain("Not Robin");

        const nobody = await accountExport(`nobody-${randomBytes(4).toString("hex")}@example.com`);
        expect(nobody).toMatchObject({ host: null, guestPlaces: [] });
    });

    test("an export withholds developed photos until the reveal", async () => {
        const { token, email } = await hostWithEmail();
        const event = await newEvent(token, { live: true, settings: { revealMode: "at-end" } });
        const place = await join(event.code, "Robin");
        await call("POST", `/v1/e/${event.code}/email`, { device: place.device, json: { email } });
        await developShot(await shoot(event.code, place.device));
        const exported = await accountExport(email, place.guestId);
        expect(exported.guestPlaces[0]?.photos[0]).toMatchObject({ state: "developed", url: null });
        await call("POST", `/v1/events/${event.id}/end`, { token });
        const after = await accountExport(email, place.guestId);
        expect(after.guestPlaces[0]?.photos[0]?.url).toMatch(/^http/);
    });

    test("a deletion by email shows what goes first, then tears down like the app does", async () => {
        const { token, hostId, email } = await hostWithEmail();
        const event = await newEvent(token, { live: true });
        await call("POST", "/v1/billing/dev-claim", {
            token,
            json: { eventId: event.id, productId: "linger.tier.30" },
        });
        const guest = await join(event.code);
        await shoot(event.code, guest.device);
        const phone = `ExponentPushToken[${randomBytes(6).toString("hex")}]`;
        await call("POST", "/v1/push", { device: guest.device, json: { token: phone } });
        await call("POST", "/v1/auth/email/start", { json: { email } });
        const [bought] = await db.select().from(purchases).where(eq(purchases.hostId, hostId));

        const preview = await deleteAccount(email.toUpperCase(), false);
        expect(preview).toEqual({
            found: true,
            deleted: false,
            email,
            events: [event.code],
            purchases: 1,
        });
        expect(await db.select().from(hosts).where(eq(hosts.id, hostId))).toHaveLength(1);

        const told: string[] = [];
        const send = push.send;
        push.send = async (messages) => {
            for (const m of messages) if (m.data?.type === "deleted") told.push(String(m.to));
            return [];
        };
        try {
            expect(await deleteAccount(email, true)).toMatchObject({ found: true, deleted: true });
        } finally {
            push.send = send;
        }
        expect(told).toContain(phone);
        expect(await db.select().from(hosts).where(eq(hosts.id, hostId))).toEqual([]);
        expect(await db.select().from(events).where(eq(events.id, event.id))).toEqual([]);
        expect(await db.select().from(emailCodes).where(eq(emailCodes.email, email))).toEqual([]);
        expect((await call("GET", "/v1/me", { token })).status).toBe(401);
        await waitFor(async () => (await list(keys.event(event.id))).length === 0);
        expect(
            await db
                .select()
                .from(purchases)
                .where(eq(purchases.id, bought?.id ?? "")),
        ).toEqual([expect.objectContaining({ hostId: null, eventId: null })]);

        expect(await deleteAccount(email, true)).toEqual({ found: false, email });
    });

    test("an unverified contact email cannot link a guest to an account", async () => {
        const event = await newEvent((await newHost()).token, { live: true });
        const email = `only-guest-${randomBytes(4).toString("hex")}@example.com`;
        const place = await join(event.code, "Ash");
        await call("POST", `/v1/e/${event.code}/email`, {
            device: place.device,
            json: { email },
        });
        expect(await deleteAccount(email, false)).toEqual({
            found: false,
            email,
        });
    });

    test("an event's guests can be listed, and one removed at their request", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const asking = await join(event.code, "Bo");
        await call("POST", `/v1/e/${event.code}/email`, {
            device: asking.device,
            json: { email: "bo@example.com" },
        });
        const shot = await shoot(event.code, asking.device);
        const staying = await join(event.code, "Cy");

        const listed = await guestsAt(event.code);
        expect(listed).toEqual([
            expect.objectContaining({ id: asking.guestId, name: "Bo", email: "bo@example.com" }),
            expect.objectContaining({ id: staying.guestId, name: "Cy", email: null }),
        ]);
        expect(listed[0]?.photos).toBe(1);

        expect(await removeGuestAt(event.code, asking.guestId, false)).toEqual({
            found: true,
            removed: false,
            name: "Bo",
            photos: 1,
        });
        expect(await db.select().from(guests).where(eq(guests.id, asking.guestId))).toHaveLength(1);

        expect(await removeGuestAt(event.code, asking.guestId, true)).toMatchObject({
            removed: true,
        });
        expect(await db.select().from(guests).where(eq(guests.id, asking.guestId))).toEqual([]);
        expect(
            await db.select().from(removedGuests).where(eq(removedGuests.device, asking.device)),
        ).toHaveLength(1);
        await waitFor(
            async () => (await list(keys.shotFolder(event.id, shot))).length === 0 || null,
        );
        expect((await guestsAt(event.code)).map((g) => g.name)).toEqual(["Cy"]);
        expect(await removeGuestAt(event.code, newDevice(), true)).toEqual({ found: false });
    });

    test("an event can be found by its name, with the host to ask about a guest", async () => {
        const { token, email } = await hostWithEmail();
        const word = `Lanterns${randomBytes(3).toString("hex")}`;
        const event = await newEvent(token, {
            live: true,
            settings: { title: `Sam & Lee's ${word}` },
        });
        await newEvent((await newHost()).token, { settings: { title: "Someone else's party" } });

        expect(await eventsNamed(word.toLowerCase())).toEqual([
            expect.objectContaining({
                code: event.code,
                title: `Sam & Lee's ${word}`,
                hostName: "Robin Vale",
                hostEmail: email,
            }),
        ]);
        expect(await eventsNamed(`${word}%`)).toEqual([]);
    });

    test("a guest's name is corrected at their request", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const guest = await join(event.code, "Bo Smiht");

        expect(await renameGuestAt(event.code, guest.guestId, "Bo Smith", false)).toEqual({
            found: true,
            renamed: false,
            from: "Bo Smiht",
            to: "Bo Smith",
        });
        const named = async () =>
            (await db.select().from(guests).where(eq(guests.id, guest.guestId)))[0]?.name;
        expect(await named()).toBe("Bo Smiht");

        await renameGuestAt(event.code, guest.guestId, "  Bo Smith ", true);
        expect(await named()).toBe("Bo Smith");
        await expect(renameGuestAt(event.code, guest.guestId, " ", true)).rejects.toThrow();
        expect(await renameGuestAt(event.code, newDevice(), "Anyone", true)).toEqual({
            found: false,
        });
    });

    test("a command prints only its JSON result, so it can go straight into a file", async () => {
        const event = await newEvent((await newHost()).token, { live: true });
        const guest = await join(event.code, "Bo");
        const run = promisify(execFile);
        const exported = await run(
            "pnpm",
            ["--silent", "--filter", "api", "support", "export", "nobody@example.com"],
            { cwd: "../.." },
        );
        expect(JSON.parse(exported.stdout)).toMatchObject({ host: null, guestPlaces: [] });
        await expect(
            run(process.execPath, [
                "src/support.ts",
                "remove-guest",
                event.code,
                guest.guestId,
                "--yes",
            ]),
        ).rejects.toThrow();
        const { stdout } = await run(
            process.execPath,
            [
                "src/support.ts",
                "remove-guest",
                event.code,
                guest.guestId,
                "--host-confirmed",
                "--yes",
            ],
            { env: { ...process.env, LOG_SILENT: "" } },
        );
        expect(JSON.parse(stdout)).toEqual({ found: true, removed: true, name: "Bo", photos: 0 });
    });
});

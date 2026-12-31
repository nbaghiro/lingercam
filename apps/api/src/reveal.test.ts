import type { ExpoPushMessage } from "expo-server-sdk";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { boss, db, events, guests, pushTokens, shots, startQueue, stopQueue } from "./db.ts";
import {
    checkReceipts,
    fullLine,
    mail,
    notifyFull,
    pooled,
    push,
    sendPush,
    startNotifyWorkers,
} from "./notify.ts";
import { advance, revealOverdue, sendRevealEmail, startRevealWorker } from "./reveal.ts";
import { developShot, startShotWorkers } from "./shots.ts";
import { suspendEvent } from "./support.ts";
import {
    call,
    join,
    mailTo,
    newEvent,
    newHost,
    samplePhoto,
    shoot,
    upload,
    waitFor,
    field,
} from "./testing.ts";
import { exists, keys } from "./storage.ts";

const sent: ExpoPushMessage[] = [];

beforeAll(async () => {
    await startQueue();
    await boss.deleteQueuedJobs("develop");
    await startNotifyWorkers();
    await startShotWorkers();
    await startRevealWorker();
    push.send = async (messages) => {
        sent.push(...messages);
        return messages.map((_, i) => ({ status: "ok" as const, id: `ticket-${sent.length + i}` }));
    };
});

function pushed(code: string, type: string): ExpoPushMessage[] {
    return sent.filter((m) => m.data?.code === code && m.data.type === type);
}

/** The full notice goes out after the join that fills the event has answered. */
function fullPushes(code: string, count: number): Promise<ExpoPushMessage[]> {
    return waitFor(async () => {
        const full = pushed(code, "full");
        return full.length >= count && full;
    });
}

afterAll(async () => {
    await stopQueue();
});

async function stateOf(id: string) {
    const [row] = await db.select().from(events).where(eq(events.id, id));
    return row;
}

const SECRET = /X-Amz|\/shots\/|thumb|developed\.jpg|original\.jpg/;

describe("the full lifecycle", () => {
    test("photos stay hidden from everyone until the event ends, then come back signed", async () => {
        const { token } = await newHost("Maya");
        const event = await newEvent(token);

        const cover = await call("POST", `/v1/events/${event.id}/cover`, { token });
        expect(cover.status).toBe(200);
        expect(await upload(field(cover, "uploadUrl"), await samplePhoto())).toBe(200);
        expect(await exists(keys.coverUpload(event.id))).toBe(true);
        expect((await call("POST", `/v1/events/${event.id}/cover/done`, { token })).status).toBe(
            200,
        );
        expect(await exists(keys.cover(event.id))).toBe(true);
        expect(await exists(keys.coverUpload(event.id))).toBe(false);
        const coverRedirect = await call("GET", `/v1/e/${event.code}/cover`);
        expect(coverRedirect.status).toBe(302);

        const live = await call("POST", `/v1/events/${event.id}/live`, { token });
        expect(live.body.event?.state).toBe("live");

        const priya = await join(event.code, "Priya");
        const theo = await join(event.code, "Theo");
        await call("POST", "/v1/push", {
            token,
            json: { token: "ExponentPushToken[host-device]" },
        });
        await call("POST", "/v1/push", {
            device: priya.device,
            json: { token: "ExponentPushToken[priya-phone]" },
        });

        const shots = [
            await shoot(event.code, priya.device),
            await shoot(event.code, priya.device),
            await shoot(event.code, theo.device),
        ];

        await waitFor(async () => {
            for (const id of shots) {
                if (!(await exists(keys.shot(event.id, id, "thumb")))) return false;
            }
            return true;
        });

        for (const viewer of [{ token }, { device: priya.device }, { device: theo.device }]) {
            const gallery = await call("GET", `/v1/e/${event.code}/gallery`, viewer);
            expect(gallery.status).toBe(200);
            expect(gallery.body.kind).toBe("developing");
            expect(gallery.body.total).toBe(3);
            expect(gallery.body.photographers).toBe(2);
            expect(JSON.stringify(gallery.body)).not.toMatch(SECRET);
            const people = await call("GET", `/v1/e/${event.code}/people`, viewer);
            expect(JSON.stringify(people.body)).not.toMatch(SECRET);
        }
        const mine = await call("GET", `/v1/e/${event.code}/gallery`, { device: priya.device });
        expect(mine.body.mine).toBe(2);
        const like = await call("POST", `/v1/shots/${shots[0]}/like`, { device: theo.device });
        expect(like.status).toBe(404);

        const soon = new Date(Date.now() + 30 * 60_000).toISOString();
        const patched = await call("PATCH", `/v1/events/${event.id}`, {
            token,
            json: { endsAt: soon },
        });
        expect(patched.status).toBe(200);
        expect(patched.body.event?.state).toBe("live");
        expect((await call("POST", `/v1/events/${event.id}/end`, { token })).status).toBe(200);
        const revealed = await waitFor(async () => {
            const row = await stateOf(event.id);
            return row?.state === "revealed" ? row : null;
        });
        expect(revealed.revealedAt).not.toBeNull();

        const moved = pushed(event.code, "reveal-changed");
        expect(moved.map((m) => m.to).sort()).toEqual([
            "ExponentPushToken[host-device]",
            "ExponentPushToken[priya-phone]",
        ]);
        expect(moved[0]?.contentAvailable).toBe(true);
        expect(moved[0]?.body).toBeUndefined();
        await expect.poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 }).toBe(2);
        const ready = pushed(event.code, "revealed");
        expect(ready.map((m) => m.to).sort()).toEqual([
            "ExponentPushToken[host-device]",
            "ExponentPushToken[priya-phone]",
        ]);
        expect(ready[0]?.body).toBe("Test party: the photos are ready. 3 moments from 2 people.");

        const gallery = await call("GET", `/v1/e/${event.code}/gallery`, { token });
        expect(gallery.body.kind).toBe("photos");
        expect(gallery.body.total).toBe(3);
        const items = Object.values(gallery.body.items ?? {});
        expect(items).toHaveLength(3);
        const first = items[0];
        expect(String(first?.url)).toMatch(/X-Amz-Signature/);
        expect(first?.width).toBe(640);
        const photo = await fetch(String(first?.url));
        expect(photo.status).toBe(200);
        expect(photo.headers.get("content-length")).not.toBe("0");
        const thumb = await fetch(String(first?.thumbUrl));
        expect(thumb.status).toBe(200);

        const guestView = await call("GET", `/v1/e/${event.code}/gallery`, { device: theo.device });
        expect(guestView.body.kind).toBe("photos");
        expect(Object.values(guestView.body.items ?? {})).toHaveLength(3);
    });
});

describe("photos from the last seconds", () => {
    test("a burst develops without a pause between batches", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { shotsPerGuest: 20 } });
        const guest = await join(event.code, "Ana");
        await boss.offWork("develop");
        for (let i = 0; i < 20; i++) await shoot(event.code, guest.device);
        await startShotWorkers();
        // Two a poll, two seconds apart, would take twenty seconds.
        await waitFor(async () => {
            const rows = await db.select().from(shots).where(eq(shots.eventId, event.id));
            return rows.length === 20 && rows.every((shot) => shot.state === "developed");
        }, 12_000);
    });
});

describe("advancing events", () => {
    test("right away reveals straight from live at the end", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, {
            live: true,
            settings: { revealMode: "right-away" },
        });
        const ended = await call("POST", `/v1/events/${event.id}/end`, { token });
        expect(ended.body.event?.state).toBe("revealed");
    });

    test("on boot, anything overdue is ended or revealed", async () => {
        const { token } = await newHost();
        const overdue = await newEvent(token, { live: true });
        const waiting = await newEvent(token, {
            live: true,
            settings: { revealMode: "next-morning" },
        });
        const past = new Date(Date.now() - 60_000).toISOString();
        for (const id of [overdue.id, waiting.id]) {
            const row = await stateOf(id);
            if (!row) throw new Error("missing");
            await db
                .update(events)
                .set({ settings: { ...row.settings, endsAt: past } })
                .where(eq(events.id, id));
        }
        expect(await revealOverdue()).toBeGreaterThanOrEqual(2);
        expect((await stateOf(overdue.id))?.state).toBe("revealed");
        expect((await stateOf(waiting.id))?.state).toBe("ended");
        expect(await advance(waiting.id, new Date(Date.now() + 2 * 86_400_000))).toMatchObject({
            state: "revealed",
        });
    });

    test("a sweep every minute catches a reveal whose job was lost", async () => {
        const schedules = await boss.getSchedules("reveal-sweep");
        expect(schedules.map((s) => s.cron)).toEqual(["* * * * *"]);
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const row = await stateOf(event.id);
        if (!row) throw new Error("missing");
        const past = new Date(Date.now() - 60_000).toISOString();
        await db
            .update(events)
            .set({ settings: { ...row.settings, endsAt: past } })
            .where(eq(events.id, event.id));
        await boss.send("reveal-sweep", {});
        await waitFor(async () => (await stateOf(event.id))?.state === "revealed");
    });

    test("a reveal more than ten minutes late is reported, a few minutes late isn't", async () => {
        const { token } = await newHost();
        const late = await newEvent(token, { live: true });
        const slightly = await newEvent(token, { live: true });
        const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
        // The worker's minute sweep can reveal them as soon as they're overdue, so listen first.
        const errors: string[] = [];
        const write = process.stderr.write.bind(process.stderr);
        process.stderr.write = (chunk: string | Uint8Array) => {
            errors.push(String(chunk));
            return true;
        };
        try {
            for (const [id, minutes] of [
                [late.id, 15],
                [slightly.id, 3],
            ] as const) {
                const row = await stateOf(id);
                if (!row) throw new Error("missing");
                await db
                    .update(events)
                    .set({ settings: { ...row.settings, startsAt: ago(60), endsAt: ago(minutes) } })
                    .where(eq(events.id, id));
            }
            await revealOverdue();
        } finally {
            process.stderr.write = write;
        }
        expect((await stateOf(late.id))?.state).toBe("revealed");
        expect((await stateOf(slightly.id))?.state).toBe("revealed");
        const missed = errors
            .map((line) => JSON.parse(line) as { message: string; eventId?: string })
            .filter((line) => line.message === "event revealed late");
        expect(missed.map((line) => line.eventId)).toEqual([late.id]);
    });

    test("revealed events are archived after 90 days and keep their photos visible", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        await call("POST", `/v1/events/${event.id}/end`, { token });
        const later = new Date(Date.now() + 91 * 86_400_000);
        expect((await advance(event.id, later))?.state).toBe("archived");
        const gallery = await call("GET", `/v1/e/${event.code}/gallery`, { token });
        expect(gallery.body.kind).toBe("photos");
    });

    test("Only me keeps event totals out of guest pushes and both kinds of reveal email", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, {
            live: true,
            settings: { title: "Private party", visibility: "host-only", revealMode: "at-end" },
        });
        const ana = await join(event.code, "Ana");
        const lee = await join(event.code, "Lee");
        const hostPush = "ExponentPushToken[private-host]";
        const guestPush = "ExponentPushToken[private-guest]";
        await call("POST", "/v1/push", { token, json: { token: hostPush } });
        await call("POST", "/v1/push", { device: ana.device, json: { token: guestPush } });
        const register = async (device: string) => {
            const email = `private-${crypto.randomUUID()}@example.com`;
            await call("POST", `/v1/e/${event.code}/email`, { device, json: { email } });
            return email;
        };
        const early = await register(ana.device);
        await developShot(await shoot(event.code, lee.device));
        await call("POST", `/v1/events/${event.id}/end`, { token });
        await expect.poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 }).toBe(2);
        const ready = pushed(event.code, "revealed");
        const line = "Private party: the photos are ready.";
        expect(ready.find((m) => m.to === hostPush)?.body).toBe(line + " 1 moment from 1 person.");
        expect(ready.find((m) => m.to === guestPush)?.body).toBe(line);
        const late = await register(lee.device);
        for (const email of [early, late]) {
            const message = await mailTo(email);
            expect(message.text.split("\n")[0]?.trim()).toBe(line);
        }
    });

    test("a failing push service doesn't stop the reveal, and the push is sent once it's back", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Push is down" } });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[boom]" } });
        const send = push.send;
        let attempts = 0;
        push.send = async (messages) => {
            if (messages[0]?.data?.code === event.code && ++attempts === 1)
                throw new Error("push is down");
            return send(messages);
        };
        try {
            const ended = await call("POST", `/v1/events/${event.id}/end`, { token });
            expect(ended.status).toBe(200);
            expect(ended.body.event?.state).toBe("revealed");
            await waitFor(async () => {
                const waiting = await db.execute(
                    sql`update pgboss.job set start_after = now()
                        where name = 'reveal-push' and state = 'retry'
                        and data->>'code' = ${event.code} returning id`,
                );
                return waiting.length > 0;
            });
            await expect
                .poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 })
                .toBe(1);
            expect(pushed(event.code, "revealed")[0]).toMatchObject({
                to: "ExponentPushToken[boom]",
                body: "Push is down: the photos are ready.",
                collapseId: `reveal-${event.code}`,
                tag: `reveal-${event.code}`,
            });
        } finally {
            push.send = send;
        }
    });

    test("an event only reveals together with its news", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[together]" } });
        const row = await stateOf(event.id);
        if (!row) throw new Error("missing");
        const past = new Date(Date.now() - 1000).toISOString();
        await db
            .update(events)
            .set({ settings: { ...row.settings, endsAt: past } })
            .where(eq(events.id, event.id));
        const insert = vi.spyOn(boss, "insert").mockRejectedValueOnce(new Error("queue is down"));
        try {
            await expect(advance(event.id)).rejects.toThrow("queue is down");
        } finally {
            insert.mockRestore();
        }
        expect((await stateOf(event.id))?.state).toBe("live");
        expect((await advance(event.id))?.state).toBe("revealed");
        await expect.poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 }).toBe(1);
    });

    test("a partial Expo failure retries only eligible phones and limits receipt retention", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const host = "ExponentPushToken[old-owner]";
        const accepted = "ExponentPushToken[already-sent]";
        const retry = "ExponentPushToken[try-again]";
        await call("POST", "/v1/push", { token, json: { token: host } });
        for (const phone of [accepted, retry]) {
            const guest = await join(event.code, phone === accepted ? "Ana" : "Lee");
            await call("POST", "/v1/push", { device: guest.device, json: { token: phone } });
        }
        const send = push.send;
        const attempts: string[][] = [];
        push.send = async (messages) => {
            if (messages[0]?.data?.code !== event.code) return send(messages);
            attempts.push(messages.map((m) => String(m.to)).sort());
            return messages.map((m) =>
                attempts.length === 1 && m.to !== accepted
                    ? {
                          status: "error" as const,
                          message: "retry later",
                          details: { error: "MessageRateExceeded" as const },
                      }
                    : { status: "ok" as const, id: "receipt-" + event.code },
            );
        };
        try {
            await call("POST", `/v1/events/${event.id}/end`, { token });
            const pending = sql`select id from pgboss.job where name='reveal-push' and state='created' and data->>'code'=${event.code} and jsonb_array_length(data->'to')=2`;
            await waitFor(async () => (await db.execute(pending)).length > 0);
            await db.delete(pushTokens).where(eq(pushTokens.token, host));
            await db.execute(sql`update pgboss.job set start_after=now() where id in (${pending})`);
            await expect.poll(() => attempts.length, { timeout: 10000 }).toBe(2);
            expect(attempts).toEqual([[host, accepted, retry].sort(), [retry]]);
            const rows = await db.execute(
                sql`select deletion_seconds from pgboss.job where name='push-receipts' and data->'tickets'->0->>'id'=${"receipt-" + event.code}`,
            );
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.every((row) => row.deletion_seconds === 3600)).toBe(true);
        } finally {
            push.send = send;
        }
    });

    test("a crowd larger than one push request is told once each", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const phones = Array.from({ length: 101 }, (_, i) => ({
            eventId: event.id,
            name: `Guest ${i}`,
            device: `crowd-${event.code}-${i}`,
        }));
        await db.insert(guests).values(phones);
        await db
            .insert(pushTokens)
            .values(
                phones.map(({ device }) => ({ token: `ExponentPushToken[${device}]`, device })),
            );
        await call("POST", `/v1/events/${event.id}/end`, { token });
        await expect
            .poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 })
            .toBe(101);
        expect(new Set(pushed(event.code, "revealed").map((m) => m.to)).size).toBe(101);
    });

    test("the names and push tokens in reveal jobs don't outlive the reveal by days", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[brief]" } });
        const guest = await join(event.code, "Ana");
        await call("POST", `/v1/e/${event.code}/email`, {
            device: guest.device,
            json: { email: `ana-${event.code}@example.com` },
        });
        await call("POST", `/v1/events/${event.id}/end`, { token });
        const kept = await db.execute(
            sql`select name, deletion_seconds from pgboss.job
                where (name = 'reveal-push' and data->>'code' = ${event.code})
                or (name = 'reveal-email' and data->>'guestId' = ${guest.guestId}) order by name`,
        );
        expect(kept.map((job) => ({ ...job }))).toEqual([
            { name: "reveal-email", deletion_seconds: 3600 },
            { name: "reveal-push", deletion_seconds: 3600 },
        ]);
    });
});

describe("a suspended event", () => {
    test("holds a reveal push that hadn't gone out until it's given back", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[held]" } });
        const now = async (state: string) =>
            (
                await db.execute(
                    sql`update pgboss.job set start_after = now()
                        where name = 'reveal-push' and state::text = ${state}
                        and data->>'code' = ${event.code} returning id`,
                )
            ).length > 0;
        const send = push.send;
        push.send = async () => {
            throw new Error("push is down");
        };
        try {
            await call("POST", `/v1/events/${event.id}/end`, { token });
            const waiting = sql`select id from pgboss.job where name = 'reveal-push'
                and state = 'retry' and data->>'code' = ${event.code}`;
            await waitFor(async () => (await db.execute(waiting)).length > 0);
            await suspendEvent(event.code, true, true);
        } finally {
            push.send = send;
        }
        await now("retry");
        const held = sql`select id from pgboss.job where name = 'reveal-push' and state = 'created'
            and start_after > now() + interval '4 minutes' and data->>'code' = ${event.code}`;
        await waitFor(async () => (await db.execute(held)).length > 0);
        expect(pushed(event.code, "revealed")).toEqual([]);
        await suspendEvent(event.code, false, true);
        await now("created");
        await expect.poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 }).toBe(1);
    });

    test("doesn't end or reveal until it's given back, and then sends its reveal", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const guest = await join(event.code, "Ana");
        await call("POST", "/v1/push", {
            device: guest.device,
            json: { token: "ExponentPushToken[suspended-guest]" },
        });
        await call("POST", "/v1/push", {
            token,
            json: { token: "ExponentPushToken[suspended-host]" },
        });
        expect(await suspendEvent(event.code, true, true)).toMatchObject({ suspended: true });
        expect(await notifyFull(event.id, 10)).toBe(false);
        expect(pushed(event.code, "full")).toEqual([]);
        const row = await stateOf(event.id);
        if (!row) throw new Error("missing");
        const past = new Date(Date.now() - 60_000).toISOString();
        await db
            .update(events)
            .set({ settings: { ...row.settings, endsAt: past } })
            .where(eq(events.id, event.id));

        await revealOverdue();
        expect((await advance(event.id))?.state).toBe("live");
        expect(pushed(event.code, "revealed")).toEqual([]);

        expect(await suspendEvent(event.code, false, true)).toMatchObject({ suspended: false });
        expect((await stateOf(event.id))?.state).toBe("revealed");
        await expect.poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 }).toBe(2);
    });

    test("a reveal email held back while suspended goes out when it's given back", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, {
            live: true,
            settings: { revealMode: "right-away" },
        });
        const guest = await join(event.code, "Ana");
        await call("POST", "/v1/push", {
            device: guest.device,
            json: { token: "ExponentPushToken[held-back-guest]" },
        });
        const row = await stateOf(event.id);
        if (!row) throw new Error("missing");
        const past = new Date(Date.now() - 60_000).toISOString();
        await db
            .update(events)
            .set({ settings: { ...row.settings, endsAt: past } })
            .where(eq(events.id, event.id));
        expect((await advance(event.id))?.state).toBe("revealed");
        await expect.poll(() => pushed(event.code, "revealed").length, { timeout: 10_000 }).toBe(1);
        await suspendEvent(event.code, true, true);
        await db
            .update(guests)
            .set({ email: "held.back@example.com" })
            .where(eq(guests.id, guest.guestId));
        expect(await sendRevealEmail(guest.guestId, "line")).toBe(false);

        await suspendEvent(event.code, false, true);
        const emailed = await waitFor(async () => {
            const [after] = await db.select().from(guests).where(eq(guests.id, guest.guestId));
            return after?.emailedAt ?? null;
        });
        expect(emailed).toBeInstanceOf(Date);
        expect(pushed(event.code, "revealed")).toHaveLength(1);
    });
});

describe("telling people", () => {
    test("a browser guest's email gets the reveal line and a link that restores them", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, {
            live: true,
            settings: { title: "Maya turns thirty" },
        });
        const sam = await join(event.code, "Sam");
        await developShot(await shoot(event.code, sam.device));
        const address = `sam-${event.code.toLowerCase()}@example.com`;
        const saved = await call("POST", `/v1/e/${event.code}/email`, {
            device: sam.device,
            json: { email: address.toUpperCase() },
        });
        expect(saved.body.email).toBe(address);

        await call("POST", `/v1/events/${event.id}/end`, { token });
        const email = await mailTo(address);
        expect(email.subject).toBe("Maya turns thirty: the photos are ready");
        expect(email.text).toContain(
            "Maya turns thirty: the photos are ready. 1 moment from 1 person.",
        );
        expect(email.text).toContain("You asked for this email at Maya turns thirty");
        const link = /\/j\/([A-Z0-9]{6})\?restore=([A-Za-z0-9_-]+)/.exec(email.text);
        expect(link?.[1]).toBe(event.code);

        const browser = "new-browser-device-01";
        const restored = await call("POST", `/v1/e/${event.code}/restore`, {
            json: { token: link?.[2], device: browser },
        });
        expect(restored.status).toBe(200);
        expect(restored.body.guest?.id).toBe(sam.guestId);
        const mine = await call("GET", `/v1/e/${event.code}/gallery`, { device: browser });
        expect(mine.body.mine).toBe(1);
        expect((await call("GET", `/v1/e/${event.code}/me`, { device: sam.device })).status).toBe(
            403,
        );
        const wrong = await call("POST", `/v1/e/${event.code}/restore`, {
            json: { token: "x".repeat(43), device: "another-browser-0001" },
        });
        expect(wrong.body.code).toBe("bad-link");
    });

    test("I joined on another device: the link is emailed only to an address that joined", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Book club" } });
        const ana = await join(event.code, "Ana");
        const address = `ana-${event.code.toLowerCase()}@example.com`;
        await call("POST", `/v1/e/${event.code}/email`, {
            device: ana.device,
            json: { email: address },
        });
        const send = (email: string) =>
            call("POST", `/v1/e/${event.code}/restore/send`, { json: { email } });
        expect((await send(address)).body.sent).toBe(true);
        const nobody = `nobody-${event.code.toLowerCase()}@example.com`;
        expect((await send(nobody)).body.sent).toBe(true);
        const email = await mailTo(address);
        expect(email.subject).toBe("Open Book club on this device");
        expect(email.text).toMatch(/\?restore=[A-Za-z0-9_-]{40,}/);
        await new Promise((r) => setTimeout(r, 500));
        const query = encodeURIComponent(`to:"${nobody}"`);
        const mailpit = process.env.MAILPIT_URL ?? "http://localhost:8176";
        const found = (await (await fetch(`${mailpit}/api/v1/search?query=${query}`)).json()) as {
            messages?: unknown[];
        };
        expect(found.messages).toEqual([]);
    });

    test("a restore link works once, for a week, and never for the host's own row", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Picnic" } });
        const kim = await join(event.code, "Kim");
        const address = `kim-${event.code.toLowerCase()}@example.com`;
        await call("POST", `/v1/e/${event.code}/email`, {
            device: kim.device,
            json: { email: address },
        });
        await call("POST", `/v1/e/${event.code}/restore/send`, { json: { email: address } });
        const link = /\?restore=([A-Za-z0-9_-]+)/.exec((await mailTo(address)).text)?.[1];
        const restore = (device: string, linkToken = link) =>
            call("POST", `/v1/e/${event.code}/restore`, { json: { token: linkToken, device } });

        const removed = await join(event.code, "Removed");
        const removal = await call("DELETE", `/v1/events/${event.id}/guests/${removed.guestId}`, {
            token,
        });
        expect(removal.status).toBe(204);
        expect((await restore(removed.device)).body.code).toBe("removed");
        const phone = "kim-second-phone-0001";
        expect((await restore(phone)).body.guest?.id).toBe(kim.guestId);
        expect((await restore(phone)).body.guest?.id).toBe(kim.guestId);
        expect((await restore("kim-third-browser-001")).body.code).toBe("bad-link");

        await call("POST", `/v1/e/${event.code}/restore/send`, { json: { email: address } });
        const stale = await waitFor(async () => {
            const found = /\?restore=([A-Za-z0-9_-]+)/.exec((await mailTo(address)).text)?.[1];
            return found && found !== link ? found : null;
        });
        await db
            .update(guests)
            .set({ restoreIssuedAt: new Date(Date.now() - 8 * 86_400_000) })
            .where(eq(guests.id, kim.guestId));
        expect((await restore("kim-fourth-browser-01", stale)).body.code).toBe("bad-link");

        const asHost = await call("POST", `/v1/e/${event.code}/email`, {
            token,
            json: { email: `host-${event.code.toLowerCase()}@example.com` },
        });
        expect(asHost.body.code).toBe("host-row");
        expect((await call("GET", `/v1/e/${event.code}/me`, { token })).status).toBe(200);
    });

    test("after the reveal a guest gets one email, and an address belongs to one guest", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Quiz night" } });
        const lee = await join(event.code, "Lee");
        const rob = await join(event.code, "Rob");
        const first = `lee-${event.code.toLowerCase()}@example.com`;
        const second = `lee2-${event.code.toLowerCase()}@example.com`;
        const setEmail = (device: string, email: string) =>
            call("POST", `/v1/e/${event.code}/email`, { device, json: { email } });

        expect((await setEmail(lee.device, first)).body.email).toBe(first);
        expect((await setEmail(rob.device, first)).body.code).toBe("email-taken");

        await call("POST", `/v1/events/${event.id}/end`, { token });
        expect((await mailTo(first)).subject).toBe("Quiz night: the photos are ready");
        expect((await setEmail(lee.device, second)).body.email).toBe(second);
        await new Promise((r) => setTimeout(r, 500));
        const query = encodeURIComponent(`to:"${second}"`);
        const mailpit = process.env.MAILPIT_URL ?? "http://localhost:8176";
        const found = (await (await fetch(`${mailpit}/api/v1/search?query=${query}`)).json()) as {
            messages?: unknown[];
        };
        expect(found.messages ?? []).toHaveLength(0);
    });

    test("a reveal email that fails isn't marked sent, so its retry delivers it once", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Bake off" } });
        const jo = await join(event.code, "Jo");
        const address = `jo-${event.code.toLowerCase()}@example.com`;
        await call("POST", `/v1/e/${event.code}/email`, {
            device: jo.device,
            json: { email: address },
        });
        const emailedAt = async () =>
            (await db.select().from(guests).where(eq(guests.id, jo.guestId)))[0]?.emailedAt;

        const send = mail.send;
        mail.send = async () => {
            throw new Error("smtp is down");
        };
        try {
            await expect(
                sendRevealEmail(jo.guestId, "Bake off: the photos are ready."),
            ).rejects.toThrow();
        } finally {
            mail.send = send;
        }
        expect(await emailedAt()).toBeNull();
        const deliveries = await Promise.all([
            sendRevealEmail(jo.guestId, "Bake off: the photos are ready."),
            sendRevealEmail(jo.guestId, "Bake off: the photos are ready."),
        ]);
        expect(deliveries.sort()).toEqual([false, true]);
        expect(await emailedAt()).toBeInstanceOf(Date);
        expect(await sendRevealEmail(jo.guestId, "Bake off: the photos are ready.")).toBe(false);
    });

    test("SMTP connections are pooled unless the URL says otherwise", () => {
        expect(pooled("smtp://resend:key@smtp.resend.com:587")).toBe(
            "smtp://resend:key@smtp.resend.com:587?pool=true",
        );
        expect(pooled("smtp://localhost:8177?pool=false")).toBe("smtp://localhost:8177?pool=false");
    });

    test("a host hears once when the event fills, and again after making room", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Game night" } });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[full-host]" } });
        for (let i = 0; i < 10; i++) await join(event.code, `Guest ${i}`);
        const knock = () =>
            call("POST", `/v1/e/${event.code}/join`, {
                json: { name: "Late", device: `late-device-${Date.now()}-x` },
            });
        expect((await knock()).body.code).toBe("event-full");
        expect((await knock()).body.code).toBe("event-full");
        const full = await fullPushes(event.code, 1);
        expect(full).toHaveLength(1);
        expect(full[0]?.body).toBe("Game night is full. Make room for more guests.");
        expect(full[0]?.to).toBe("ExponentPushToken[full-host]");

        await call("POST", "/v1/billing/dev-claim", {
            token,
            json: { eventId: event.id, productId: "linger.tier.30" },
        });
        for (let i = 0; i < 20; i++) await join(event.code, `More ${i}`);
        expect((await knock()).body.code).toBe("event-full");
        expect(await fullPushes(event.code, 2)).toHaveLength(2);
    });

    test("a host hears when the last place is taken, before anyone is turned away", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Supper club" } });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[last-place]" } });
        for (let i = 0; i < 9; i++) await join(event.code, `Guest ${i}`);
        expect(pushed(event.code, "full")).toHaveLength(0);
        await join(event.code, "Last in");
        const full = await fullPushes(event.code, 1);
        expect(full).toHaveLength(1);
        expect(full[0]?.body).toBe("Supper club is full. Make room for more guests.");
        const again = await call("POST", `/v1/e/${event.code}/join`, {
            json: { name: "Late", device: "late-device-last-place-01" },
        });
        expect(again.body.code).toBe("event-full");
        expect(pushed(event.code, "full")).toHaveLength(1);
    });

    test("the guest who takes the last place doesn't wait for the host's push", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Slow push" } });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[slow-push]" } });
        for (let i = 0; i < 9; i++) await join(event.code, `Guest ${i}`);
        const send = push.send;
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        push.send = async (messages) => {
            await held;
            return send(messages);
        };
        try {
            const answered = await Promise.race([
                join(event.code, "Last in").then(() => true),
                new Promise<false>((resolve) => setTimeout(() => resolve(false), 5000)),
            ]);
            expect(answered).toBe(true);
        } finally {
            release();
            push.send = send;
        }
        expect(await fullPushes(event.code, 1)).toHaveLength(1);
    });

    test("a failed full push retries without another join and stops after acceptance", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[retry-full]" } });
        const send = push.send;
        let attempts = 0;
        push.send = async (messages) => {
            if (messages[0]?.data?.code === event.code && ++attempts === 1)
                throw new Error("offline");
            return send(messages);
        };
        try {
            for (let i = 0; i < 10; i++) await join(event.code, `Guest ${i}`);
            await waitFor(async () => {
                const [row] = await db.select().from(events).where(eq(events.id, event.id));
                return row?.fullNoticeLimit === 10;
            });
            expect(attempts).toBe(2);
            expect(await notifyFull(event.id, 10)).toBe(false);
            expect(pushed(event.code, "full")).toHaveLength(1);
        } finally {
            push.send = send;
        }
    });

    test("room made before the full notice goes out keeps it for when the event really fills", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true, settings: { title: "Book club" } });
        await call("POST", "/v1/push", { token, json: { token: "ExponentPushToken[stale-full]" } });
        await call("POST", "/v1/billing/dev-claim", {
            token,
            json: { eventId: event.id, productId: "linger.tier.30" },
        });
        const [row] = await db.select().from(events).where(eq(events.id, event.id));
        if (!row) throw new Error("no event");
        expect(await notifyFull(row.id, 10)).toBe(false);
        expect(pushed(event.code, "full")).toHaveLength(0);
        expect(await notifyFull(row.id, 30)).toBe(true);
        expect(pushed(event.code, "full")).toHaveLength(1);
    });

    test("a full event at the largest size isn't asked to make room", () => {
        expect(fullLine("Wedding", 150)).toBe("Wedding is full. Make room for more guests.");
        expect(fullLine("Wedding", 250)).toBe("Wedding is full.");
    });

    test("deleting an event tells its devices quietly", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const guest = await join(event.code);
        await call("POST", "/v1/push", {
            device: guest.device,
            json: { token: "ExponentPushToken[deleted-guest]" },
        });
        expect((await call("DELETE", `/v1/events/${event.id}`, { token })).status).toBe(204);
        expect(pushed(event.code, "deleted").map((m) => m.to)).toEqual([
            "ExponentPushToken[deleted-guest]",
        ]);
    });

    test("tokens Expo says are gone are pruned, from tickets and from receipts", async () => {
        const tokens = ["ExponentPushToken[gone-now]", "ExponentPushToken[gone-later]"];
        for (const t of tokens) await db.insert(pushTokens).values({ token: t, device: "d" });
        const send = push.send;
        const receipts = push.receipts;
        push.send = async () => [
            {
                status: "error",
                message: "not registered",
                details: { error: "DeviceNotRegistered" },
            },
            { status: "ok", id: "receipt-1" },
        ];
        push.receipts = async () => ({
            "receipt-1": {
                status: "error",
                message: "not registered",
                details: { error: "DeviceNotRegistered" },
            },
        });
        try {
            await sendPush(tokens.map((to) => ({ to, body: "hi" })));
            const left = await db.select().from(pushTokens);
            expect(left.map((r) => r.token)).not.toContain(tokens[0]);
            expect(left.map((r) => r.token)).toContain(tokens[1]);
            expect(await checkReceipts([{ id: "receipt-1", token: tokens[1] ?? "" }])).toBe(1);
            const after = await db.select().from(pushTokens);
            expect(after.map((r) => r.token)).not.toContain(tokens[1]);
        } finally {
            push.send = send;
            push.receipts = receipts;
        }
    });
});

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { EventSettings } from "@linger/core/events";
import { z } from "zod";
import sharp from "sharp";
import { createSession, findOrCreateHost } from "./accounts.ts";
import { databaseUrl, migrate, sql } from "./db.ts";
import { createApp } from "./server.ts";
import { bucket, removePrefix } from "./storage.ts";

export default async function setup(): Promise<() => Promise<void>> {
    const database = new URL(databaseUrl);
    const storage = new URL(process.env.S3_ENDPOINT ?? "http://localhost:8174");
    const local = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
        !local(database) ||
        !local(storage) ||
        !database.pathname.endsWith("_test") ||
        !bucket.endsWith("-test")
    ) {
        throw new Error("Tests reset a local *_test database and a local *-test bucket only.");
    }
    await sql.unsafe(`
        drop schema if exists public cascade;
        drop schema if exists drizzle cascade;
        drop schema if exists pgboss cascade;
        create schema public;
    `);
    await migrate();
    await removePrefix("");
    return async () => {
        await sql.end({ timeout: 5 });
    };
}

export const app = createApp();

const viewer = z.looseObject({ role: z.string(), shotsTaken: z.number() }).partial();
const eventDetails = z
    .looseObject({
        id: z.string(),
        code: z.string(),
        state: z.string(),
        coverUrl: z.string().nullable(),
        revealsAt: z.string().nullable(),
        viewer: viewer.nullable(),
        settings: z
            .looseObject({
                occasion: z.string(),
                revealMode: z.string(),
                shotsPerGuest: z.number().nullable(),
                title: z.string(),
                revealAt: z.string().nullish(),
            })
            .partial(),
    })
    .partial();
const envelope = z
    .looseObject({
        code: z.string(),
        uploadUrl: z.string(),
        session: z.string(),
        shotId: z.string(),
        text: z.string(),
        nextCursor: z.string().nullable(),
        coverUrl: z.string().nullable(),
        host: z
            .looseObject({ id: z.string(), email: z.string(), name: z.string().nullable() })
            .partial()
            .nullable(),
        event: eventDetails,
        events: z.array(eventDetails),
        guest: z
            .looseObject({ id: z.string(), name: z.string(), shotsTaken: z.number() })
            .partial()
            .nullable(),
        items: z.array(
            z.looseObject({ photographer: z.looseObject({ name: z.string() }) }).partial(),
        ),
        tiers: z.array(z.looseObject({ guests: z.number() })),
        people: z.array(
            z.looseObject({
                name: z.string(),
                shots: z.number(),
                face: z.looseObject({ id: z.string(), thumbUrl: z.string() }).nullish(),
            }),
        ),
        ownOnly: z.boolean(),
        shot: z.looseObject({}),
        unlimitedShots: z.looseObject({}),
    })
    .partial();

export interface Reply {
    status: number;
    body: z.infer<typeof envelope>;
}

export function field(
    reply: Reply | undefined,
    key: "session" | "uploadUrl" | "shotId" | "text",
): string {
    const value = reply?.body[key];
    if (!value) throw new Error(`HTTP ${reply?.status ?? "missing response"} missing ${key}`);
    return value;
}

export async function call(
    method: string,
    path: string,
    options: {
        token?: string;
        device?: string;
        json?: unknown;
        headers?: Record<string, string>;
    } = {},
): Promise<Reply> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.device) headers["x-device"] = options.device;
    let body: string | undefined;
    if (options.json !== undefined && method !== "GET") {
        headers["content-type"] = "application/json";
        body = JSON.stringify(options.json);
    }
    const res = await app.request(path, { method, headers, ...(body ? { body } : {}) });
    const text = await res.text();
    let parsed: unknown;
    try {
        parsed = text ? JSON.parse(text) : {};
    } catch {
        parsed = { text };
    }
    return { status: res.status, body: envelope.parse(parsed) };
}

export function newDevice(): string {
    return randomBytes(12).toString("base64url");
}

export async function newHost(name = "Test Host"): Promise<{ token: string; hostId: string }> {
    const email = `host-${randomBytes(6).toString("hex")}@example.com`;
    const host = await findOrCreateHost(email, name);
    return { token: await createSession(host.id), hostId: host.id };
}

export function settings(overrides: Partial<EventSettings> = {}): EventSettings {
    const now = Date.now();
    return {
        occasion: "party",
        title: "Test party",
        startsAt: new Date(now - 3_600_000).toISOString(),
        endsAt: new Date(now + 2 * 3_600_000).toISOString(),
        timeZone: "America/Vancouver",
        revealMode: "at-end",
        shotsPerGuest: 5,
        visibility: "everyone",
        look: "warm-98@1",
        ...overrides,
    };
}

export async function newEvent(
    token: string,
    options: { live?: boolean; settings?: Partial<EventSettings> } = {},
): Promise<{ id: string; code: string }> {
    const created = await call("POST", "/v1/events", { token, json: settings(options.settings) });
    if (created.status !== 201) throw new Error(JSON.stringify(created.body));
    const event = z.object({ id: z.uuid(), code: z.string().min(1) }).parse(created.body.event);
    if (options.live) {
        const live = await call("POST", `/v1/events/${event.id}/live`, { token });
        if (live.status !== 200) throw new Error(JSON.stringify(live.body));
    }
    return event;
}

export function newAddress(): string {
    const [a = 0, b = 0, c = 0] = randomBytes(3);
    return `10.${a}.${b}.${c}`;
}

export async function join(
    code: string,
    name = "Guest",
): Promise<{ device: string; guestId: string }> {
    const device = newDevice();
    const res = await call("POST", `/v1/e/${code}/join`, {
        json: { name, device },
        headers: { "x-forwarded-for": newAddress() },
    });
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    return { device, guestId: z.uuid().parse(res.body.guest?.id) };
}

let sample: Buffer | null = null;

export async function samplePhoto(): Promise<Buffer> {
    sample ??= await sharp(
        await readFile(new URL("../../../brand/photos/b-cake.jpg", import.meta.url)),
    )
        .resize(640)
        .jpeg()
        .toBuffer();
    return sample;
}

export async function upload(url: string, data: Buffer): Promise<number> {
    const res = await fetch(url, {
        method: "PUT",
        body: new Uint8Array(data),
        headers: { "content-type": "image/jpeg" },
    });
    return res.status;
}

export async function servedCover(code: string): Promise<Buffer> {
    const res = await app.request(`/v1/e/${code}/cover`);
    const location = res.headers.get("location");
    if (res.status !== 302 || !location) throw new Error(`HTTP ${res.status} for the cover`);
    return Buffer.from(await (await fetch(location)).arrayBuffer());
}

export async function addCover(token: string, eventId: string): Promise<void> {
    const started = await call("POST", `/v1/events/${eventId}/cover`, { token });
    const status = await upload(field(started, "uploadUrl"), await samplePhoto());
    if (status !== 200) throw new Error(`cover upload failed with ${status}`);
    const done = await call("POST", `/v1/events/${eventId}/cover/done`, { token });
    if (done.status !== 200) throw new Error(JSON.stringify(done.body));
}

export async function shoot(code: string, device: string): Promise<string> {
    const reserved = await call("POST", `/v1/e/${code}/shots`, { device });
    if (reserved.status !== 201) throw new Error(JSON.stringify(reserved.body));
    const status = await upload(field(reserved, "uploadUrl"), await samplePhoto());
    if (status !== 200) throw new Error(`upload failed with ${status}`);
    const shotId = field(reserved, "shotId");
    const confirmed = await call("POST", `/v1/shots/${shotId}/confirm`, { device });
    if (confirmed.status !== 200) throw new Error(JSON.stringify(confirmed.body));
    return shotId;
}

export async function waitFor<T>(
    check: () => Promise<T | null | undefined | false>,
    timeoutMs = 20_000,
): Promise<T> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        const value = await check();
        if (value) return value;
        await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("Timed out waiting");
}

const mailpit = process.env.MAILPIT_URL ?? "http://localhost:8176";

export async function mailTo(address: string): Promise<{ subject: string; text: string }> {
    return waitFor(async () => {
        const query = encodeURIComponent(`to:"${address}"`);
        const found = (await (await fetch(`${mailpit}/api/v1/search?query=${query}`)).json()) as {
            messages?: { ID: string }[];
        };
        const id = found.messages?.[0]?.ID;
        if (!id) return null;
        const message = (await (await fetch(`${mailpit}/api/v1/message/${id}`)).json()) as {
            Subject: string;
            Text: string;
        };
        return { subject: message.Subject, text: message.Text };
    });
}

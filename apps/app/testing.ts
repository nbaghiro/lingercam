/// <reference types="node" />
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { test } from "@playwright/test";

export const API = process.env.E2E_API_URL ?? "http://localhost:8171";
const MAILPIT = process.env.MAILPIT_URL ?? "http://localhost:8176";
export const STORAGE = new URL(
    process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || "http://localhost:8174",
).host;
const MINUTE = 60_000;

interface Json {
    [key: string]: unknown;
}

export async function call(
    method: string,
    path: string,
    options: { token?: string; device?: string; body?: unknown } = {},
): Promise<Json> {
    const { token, device, body } = options;
    const res = await fetch(`${API}${path}`, {
        method,
        headers: {
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(device ? { "x-device": device } : {}),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} returned ${res.status}: ${text}`);
    return text ? (JSON.parse(text) as Json) : {};
}

export async function shoot(
    code: string,
    device: string,
    name: string,
    shots: number,
    jpeg: Uint8Array,
    takenAt?: Date,
) {
    await call("POST", `/v1/e/${code}/join`, { device, body: { name, device } });
    for (let i = 0; i < shots; i++) {
        const reserved = await call("POST", `/v1/e/${code}/shots`, {
            device,
            body: {
                takenAt: (takenAt ?? new Date()).toISOString(),
                clientId: crypto.randomUUID(),
            },
        });
        const put = await fetch(String(reserved.uploadUrl), {
            method: "PUT",
            headers: { "content-type": "image/jpeg" },
            body: jpeg as Uint8Array<ArrayBuffer>,
        });
        if (!put.ok) throw new Error(`Upload failed with ${put.status}`);
        await call("POST", `/v1/shots/${String(reserved.shotId)}/confirm`, { device });
    }
}

async function messages(to: string) {
    const query = encodeURIComponent(`to:"${to}"`);
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${query}`);
    const data = (await res.json()) as { messages?: { ID: string; Subject: string }[] };
    return data.messages ?? [];
}

export async function mailCount(to: string, subject: RegExp) {
    return (await messages(to)).filter((m) => subject.test(m.Subject)).length;
}

export async function mail(to: string, subject: RegExp): Promise<string> {
    for (let i = 0; i < 60; i++) {
        const found = (await messages(to)).find((m) => subject.test(m.Subject));
        if (found) {
            const message = await fetch(`${MAILPIT}/api/v1/message/${found.ID}`);
            const body = (await message.json()) as { Text: string; Subject: string };
            return `${body.Subject}\n${body.Text}`;
        }
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`No email matching ${subject} arrived for ${to}`);
}

export async function signIn(): Promise<string> {
    const email = `guest-e2e-${crypto.randomUUID().slice(0, 8)}@example.com`;
    await call("POST", "/v1/auth/email/start", { body: { email } });
    const text = await mail(email, /^\d{6} /);
    const code = /^(\d{6}) /.exec(text)?.[1];
    const verified = await call("POST", "/v1/auth/email/verify", {
        body: { email, code, name: "Alex" },
    });
    return String(verified.session);
}

export interface Made {
    id: string;
    code: string;
    token: string;
}

let worker: ChildProcess | undefined;

export function startWorker() {
    if (!process.env.E2E_SPLIT || worker) return;
    worker = spawn(process.execPath, ["--env-file=../../.env", "src/server.ts"], {
        cwd: "apps/api",
        env: { ...process.env, ROLE: "worker" },
        stdio: ["ignore", "ignore", "inherit"],
    });
}

export async function stopWorker() {
    if (!worker) return;
    const running = worker;
    worker = undefined;
    if (running.exitCode !== null || running.signalCode !== null)
        throw new Error("Worker exited unexpectedly");
    const exited = once(running, "exit");
    running.kill("SIGTERM");
    await exited;
}

export function eventsForFile() {
    test.beforeAll(async () => {
        await call("POST", "/v1/dev/limits/reset");
    });
    test.beforeAll(() => startWorker());
    test.afterAll(async () => stopWorker());
    let host: Promise<string> | undefined;
    test.afterAll(async () => {
        if (host) await call("DELETE", "/v1/me", { token: await host });
        host = undefined;
    });
    test.afterEach(async ({ browser }) => {
        await Promise.all(browser.contexts().map((context) => context.close()));
    });
    return async function makeEvent(
        settings: {
            title?: string;
            startsIn?: number;
            endsIn?: number;
            revealMode?: "right-away" | "at-end" | "next-morning" | "custom";
            revealIn?: number;
            shots?: number;
            look?: string;
            visibility?: "everyone" | "host-only";
        } = {},
        live = true,
        owner?: string,
    ): Promise<Made> {
        const token = owner ?? (await (host ??= signIn()));
        const now = Date.now();
        const created = await call("POST", "/v1/events", {
            token,
            body: {
                occasion: "party",
                title: settings.title ?? "Rooftop farewell",
                startsAt: new Date(now + (settings.startsIn ?? -MINUTE)).toISOString(),
                endsAt: new Date(now + (settings.endsIn ?? 60 * MINUTE)).toISOString(),
                timeZone: "America/Vancouver",
                revealMode: settings.revealMode ?? "next-morning",
                ...(settings.revealMode === "custom"
                    ? { revealAt: new Date(now + (settings.revealIn ?? 0)).toISOString() }
                    : {}),
                shotsPerGuest: settings.shots ?? 5,
                visibility: settings.visibility ?? "everyone",
                look: settings.look ?? "warm-98@1",
            },
        });
        const event = created.event as { id: string; code: string };
        if (live) await call("POST", `/v1/events/${event.id}/live`, { token });
        return { ...event, token };
    };
}
export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    const deadline = Date.now() + 120_000;
    for (;;) {
        const value = await read();
        if (done(value)) return value;
        if (Date.now() > deadline) throw new Error(`Timed out at ${JSON.stringify(value)}`);
        await new Promise((r) => setTimeout(r, 500));
    }
}

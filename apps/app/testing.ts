/// <reference types="node" />
import { promisify } from "node:util";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";

export const API = process.env.E2E_API_URL ?? "http://localhost:8171";
const MAILPIT = process.env.MAILPIT_URL ?? "http://localhost:8176";
export const STORAGE = new URL(
    process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || "http://localhost:8174",
).host;
const MINUTE = 60_000;

interface Json {
    [key: string]: unknown;
}

export async function storageUnavailable<T>(exercise: () => Promise<T>) {
    assert.equal(process.env.E2E_STORAGE_FAULT, "1");
    assert.equal(STORAGE, "localhost:8174");
    assert.equal(API, "http://localhost:8171");
    assert(server && worker);
    const compose = (...args: string[]) =>
        promisify(execFile)("docker", ["compose", ...args, "storage"], { timeout: 90_000 });
    try {
        await compose("stop", "--timeout", "10");
        expect((await fetch(API + "/health")).ok).toBe(true);
        await expect(fetch("http://" + STORAGE + "/health")).rejects.toThrow();
        return await exercise();
    } finally {
        await compose("up", "-d", "--wait");
        await expect.poll(async () => (await fetch(API + "/health/deep")).ok).toBe(true);
    }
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
let server: ChildProcess | undefined;

function launch(role: "api" | "worker") {
    assert.equal(API, "http://localhost:8171");
    return spawn(process.execPath, ["--env-file=../../.env", "src/server.ts"], {
        cwd: "apps/api",
        env: { ...process.env, ROLE: role, PORT: "8171" },
        stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
}

async function stop(child: ChildProcess | undefined) {
    if (!child) return;
    assert(child.exitCode === null && child.signalCode === null, "Test server exited unexpectedly");
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
    assert.equal(child.exitCode, 0);
}

export async function startWorker() {
    if (!process.env.E2E_SPLIT || worker) return;
    worker = launch("worker");
    const reply: unknown = await Promise.race([
        once(worker, "message", { signal: AbortSignal.timeout(30_000) }),
        once(worker, "exit"),
    ]);
    assert(Array.isArray(reply) && reply[0] === "ready", "Worker failed to start");
}

export async function stopWorker() {
    const running = worker;
    worker = undefined;
    await stop(running);
}

export async function startApi() {
    if (!process.env.E2E_SPLIT || server) return;
    assert.equal(API, "http://localhost:8171");
    const health = () =>
        fetch(API + "/health", { signal: AbortSignal.timeout(2000) }).then(
            (res) => res.ok,
            () => false,
        );
    assert(!(await health()), "Split tests require an exclusive API port");
    server = launch("api");
    await expect.poll(health, { timeout: 30_000 }).toBe(true);
}

export async function stopApi() {
    const running = server;
    server = undefined;
    await stop(running);
}

export function eventsForFile() {
    test.beforeAll(() => startApi());
    test.beforeAll(() => startWorker());
    test.beforeEach(async () => {
        await call("POST", "/v1/dev/limits/reset");
    });
    test.afterAll(async () => stopWorker());
    let host: Promise<string> | undefined;
    test.afterAll(async () => {
        if (host) await call("DELETE", "/v1/me", { token: await host });
        host = undefined;
    });
    test.afterAll(() => stopApi());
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

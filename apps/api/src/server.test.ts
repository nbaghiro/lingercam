import { createApp } from "./server.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startQueue, stopQueue } from "./db.ts";
import { app, call, join, newEvent, newHost } from "./testing.ts";

beforeAll(startQueue);
afterAll(stopQueue);

describe("server", () => {
    test("health checks the database, and the deep check storage too", async () => {
        const res = await call("GET", "/health");
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true, database: true });
        const deep = await call("GET", "/health/deep");
        expect(deep.status).toBe(200);
        expect(deep.body).toEqual({ ok: true, database: true, storage: true });
    });

    test("a development outage only affects the requesting flow on this server", async () => {
        const run = crypto.randomUUID();
        const headers = { "X-Maestro": run };
        const outage = (seconds: number, holdMs?: number) =>
            call("POST", "/v1/dev/outage", { json: { seconds, run, holdMs } });
        expect((await outage(60)).status).toBe(204);
        expect((await call("GET", "/v1/pricing", { headers })).status).toBe(503);
        expect((await call("GET", "/health", { headers })).status).toBe(200);
        expect((await call("GET", "/v1/pricing")).status).toBe(200);
        expect(
            (await call("GET", "/v1/pricing", { headers: { "X-Maestro": crypto.randomUUID() } }))
                .status,
        ).toBe(200);
        expect((await createApp().request("/v1/pricing", { headers })).status).toBe(200);
        expect((await outage(60, 200)).status).toBe(204);
        const started = performance.now();
        expect((await call("GET", "/v1/pricing", { headers })).status).toBe(503);
        expect(performance.now() - started).toBeGreaterThan(190);
        expect((await outage(0)).status).toBe(204);
        expect((await call("GET", "/v1/pricing", { headers })).status).toBe(200);
        expect((await outage(3600)).status).toBe(400);
    });

    test("a development reset clears the request limits", async () => {
        const device = crypto.randomUUID();
        const miss = () => call("GET", "/v1/e/ZZZZZZ", { device });
        for (let i = 0; i < 20; i++) expect((await miss()).status).toBe(404);
        expect((await miss()).status).toBe(429);
        expect((await call("POST", "/v1/dev/limits/reset")).status).toBe(204);
        expect((await miss()).status).toBe(404);
    });

    test("a development route gives an event developed photos from named guests", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const added = await call("POST", "/v1/dev/shots", {
            json: { code: event.code, names: ["Ana Lopez", "Ben"] },
        });
        expect(added.status).toBe(200);
        expect(added.body).toEqual({ added: 2 });
        const gallery = await call("GET", `/v1/e/${event.code}/gallery`, { token });
        expect(gallery.body).toMatchObject({ kind: "developing", total: 2, photographers: 2 });
        expect(gallery.body.names).toEqual(["Ana", "Ben"]);
        const unknown = await call("POST", "/v1/dev/shots", {
            json: { code: "ZZZZZZ", names: ["Ana"] },
        });
        expect(unknown.status).toBe(404);
    });

    test("unknown routes answer in the error shape", async () => {
        const res = await call("GET", "/v1/nothing-here");
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ code: "not-found", message: "Not found." });
    });

    test("CORS allows the guest web app and the site, not other origins", async () => {
        for (const origin of ["http://localhost:8173", "http://localhost:8170"]) {
            const res = await app.request("/v1/pricing", {
                method: "OPTIONS",
                headers: { origin, "access-control-request-method": "POST" },
            });
            expect(res.headers.get("access-control-allow-origin")).toBe(origin);
        }
        const before = Date.now();
        const simple = await app.request("/health", {
            headers: { origin: "http://localhost:8173" },
        });
        expect(simple.headers.get("access-control-expose-headers")?.split(/, */)).toEqual([
            "Date",
            "X-Server-Time",
        ]);
        const serverTime = Number(simple.headers.get("x-server-time"));
        expect(serverTime).toBeGreaterThanOrEqual(before);
        expect(serverTime).toBeLessThanOrEqual(Date.now());
        const evil = await app.request("/v1/pricing", { headers: { origin: "https://evil.test" } });
        expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    });

    test("cover confirmation, cover removal and guest removal require a host", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const guest = await join(event.code);
        for (const [method, suffix] of [
            ["POST", "cover/done"],
            ["DELETE", "cover"],
            ["DELETE", `guests/${guest.guestId}`],
        ] as const) {
            const res = await call(method, `/v1/events/${event.id}/${suffix}`, {
                device: guest.device,
            });
            expect(res.status).toBe(401);
            expect(res.body.code).toBe("signed-out");
        }
    });

    test("every protected route refuses a caller with no credentials", async () => {
        const { token } = await newHost();
        const event = await newEvent(token, { live: true });
        const shot = "00000000-0000-4000-8000-000000000000";
        const routes: [string, string][] = [
            ["GET", "/v1/me"],
            ["PATCH", "/v1/me"],
            ["DELETE", "/v1/me"],
            ["GET", "/v1/events"],
            ["POST", "/v1/events"],
            ["GET", `/v1/events/${event.id}`],
            ["PATCH", `/v1/events/${event.id}`],
            ["POST", `/v1/events/${event.id}/cover`],
            ["POST", `/v1/events/${event.id}/live`],
            ["POST", `/v1/events/${event.id}/end`],
            ["DELETE", `/v1/events/${event.id}`],
            ["GET", "/v1/joined"],
            ["GET", `/v1/e/${event.code}/me`],
            ["GET", `/v1/e/${event.code}/highlights`],
            ["POST", `/v1/e/${event.code}/email`],
            ["GET", `/v1/e/${event.code}/gallery`],
            ["GET", `/v1/e/${event.code}/people`],
            ["POST", `/v1/e/${event.code}/shots`],
            ["POST", `/v1/shots/${shot}/confirm`],
            ["POST", `/v1/shots/${shot}/like`],
            ["POST", `/v1/shots/${shot}/report`],
            ["POST", `/v1/shots/${shot}/hide`],
            ["DELETE", `/v1/shots/${shot}`],
            ["POST", "/v1/push"],
            ["POST", "/v1/billing/claim"],
            ["POST", "/v1/billing/checkout"],
            ["POST", "/v1/billing/dev-claim"],
        ];
        for (const [method, path] of routes) {
            const res = await call(method, path, { json: {} });
            expect([401, 403, 404, 410], `${method} ${path} gave ${res.status}`).toContain(
                res.status,
            );
        }
    });
});

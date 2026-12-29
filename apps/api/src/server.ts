import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { accounts, startAccountWorkers } from "./accounts.ts";
import { billing, startBillingWorkers } from "./billing.ts";
import { migrate, role, runsJobs, sql, startQueue, stopQueue } from "./db.ts";
import { startDeletionWorkers } from "./deletion.ts";
import { forgetLimits, startLimitWorkers } from "./limits.ts";
import { flushTracking } from "./monitoring.ts";
import { eventRoutes } from "./events.ts";
import {
    ApiError,
    body,
    devRoutes,
    errorDetail,
    isProduction,
    launchGaps,
    log,
    productionProblems,
} from "./http.ts";
import { startNotifyWorkers } from "./notify.ts";
import { revealOverdue, startRevealWorker } from "./reveal.ts";
import { releaseExpired, shotRoutes, startShotWorkers } from "./shots.ts";
import { healthy as storageHealthy } from "./storage.ts";

const origins = (process.env.CORS_ORIGINS ?? "http://localhost:8173,http://localhost:8170")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

const SeedShots = z.object({
    code: z.string().length(6),
    names: z.array(z.string().min(1).max(40)).min(1).max(10),
});
const Outage = z.object({
    seconds: z.number().int().min(0).max(300),
    run: z.string().uuid(),
    /** How long a request hangs before its connection drops. */
    holdMs: z.number().int().min(0).max(10_000).default(0),
});

function reachable(): Promise<boolean> {
    return sql`select 1`.then(
        () => true,
        () => false,
    );
}

export function createApp(): Hono {
    const app = new Hono();

    app.use("*", async (c, next) => {
        const started = performance.now();
        await next();
        if (c.req.path === "/health") return;
        log("info", "request", {
            method: c.req.method,
            path: c.req.path.replace(/^\/v1\/e\/[^/]+/, "/v1/e/:code"),
            status: c.res.status,
            ms: Math.round(performance.now() - started),
        });
    });

    if (devRoutes) {
        const outages = new Map<string, { until: number; holdMs: number }>();
        app.post("/v1/dev/outage", async (c) => {
            const { seconds, run, holdMs } = await body(c, Outage);
            const now = Date.now();
            for (const [id, { until }] of outages) if (until <= now) outages.delete(id);
            if (seconds === 0) outages.delete(run);
            else outages.set(run, { until: now + seconds * 1000, holdMs });
            return c.body(null, 204);
        });
        // Device flows can't upload a photo, so this stands in for other guests shooting.
        app.post("/v1/dev/shots", async (c) => {
            const { code, names } = await body(c, SeedShots);
            const { addSeedShots } = await import("./seed.ts");
            const added = await addSeedShots(code, names);
            if (added === null)
                throw new ApiError(404, "not-found", "There's no event with that code.");
            return c.json({ added });
        });
        // Browser test files each start with fresh limits, as each would on its own server.
        app.post("/v1/dev/limits/reset", async (c) => {
            await forgetLimits();
            return c.body(null, 204);
        });
        app.use("/v1/*", async (c, next) => {
            const run = c.req.header("X-Maestro");
            const outage = run ? outages.get(run) : undefined;
            if (!outage || outage.until <= Date.now()) return next();
            if (outage.holdMs > 0) await new Promise((r) => setTimeout(r, outage.holdMs));
            (c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket.destroy();
            return c.body(null, 503);
        });
    }

    app.use(
        "*",
        cors({
            origin: origins,
            allowHeaders: ["Authorization", "Content-Type", "X-Device"],
            exposeHeaders: ["Date", "X-Server-Time"],
            allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
            maxAge: 600,
        }),
    );

    app.use("*", async (c, next) => {
        await next();
        c.header("X-Server-Time", String(Date.now()));
    });

    app.use(
        "*",
        bodyLimit({
            maxSize: 256 * 1024,
            onError: (c) =>
                c.json({ code: "too-large", message: "The request body is too large." }, 413),
        }),
    );

    app.get("/health", async (c) => {
        const database = await reachable();
        return c.json(
            { ok: database, database, revision: process.env.RENDER_GIT_COMMIT },
            database ? 200 : 503,
        );
    });

    app.get("/health/deep", async (c) => {
        const database = await reachable();
        const storage = await storageHealthy();
        return c.json(
            { ok: database && storage, database, storage },
            database && storage ? 200 : 503,
        );
    });

    app.route("/", accounts);
    app.route("/", eventRoutes);
    app.route("/", shotRoutes);
    app.route("/", billing);

    app.notFound((c) => c.json({ code: "not-found", message: "Not found." }, 404));

    app.onError((error, c) => {
        if (error instanceof ApiError) {
            return c.json({ code: error.code, message: error.message }, error.status);
        }
        if (error instanceof HTTPException) {
            return c.json({ code: "http-error", message: error.message }, error.status);
        }
        log("error", "unhandled error", { path: c.req.path, error: errorDetail(error) }, error);
        return c.json({ code: "server-error", message: "Something went wrong on our side." }, 500);
    });

    return app;
}

export async function startWorkers(): Promise<void> {
    await startQueue();
    await startAccountWorkers();
    await startLimitWorkers();
    await startBillingWorkers();
    await startDeletionWorkers();
    await startNotifyWorkers();
    await startShotWorkers();
    await startRevealWorker();
    const revealed = await revealOverdue();
    const released = await releaseExpired();
    if (revealed + released > 0) log("info", "caught up", { revealed, released });
}

async function main(): Promise<void> {
    const missing = isProduction ? productionProblems() : [];
    if (missing.length > 0) {
        log("error", "refusing to start: production settings are missing or local defaults", {
            missing,
        });
        process.exit(1);
    }
    const gaps = isProduction ? launchGaps() : [];
    if (gaps.length > 0) log("warn", "not ready for the stores: settings missing", { gaps });
    if (role === "all") await migrate();
    if (runsJobs) await startWorkers();
    else await startQueue();
    const server =
        role === "worker"
            ? null
            : serve({ fetch: createApp().fetch, port: Number(process.env.PORT ?? 8171) }, (info) =>
                  log("info", "api listening", { port: info.port, role }),
              );
    if (role === "worker") log("info", "worker running");
    let stopping = false;
    const shutdown = (signal: string) => {
        if (stopping) return;
        stopping = true;
        log("info", "shutting down", { signal });
        server?.close();
        async function finish() {
            let status = 0;
            for (const close of [stopQueue, () => sql.end({ timeout: 5 }), flushTracking]) {
                try {
                    await close();
                } catch (error) {
                    status = 1;
                    log("error", "shutdown failed", { error: errorDetail(error) }, error);
                }
            }
            process.exit(status);
        }
        finish().catch(() => process.exit(1));
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
    if (process.env.E2E_SPLIT === "1" && process.send) {
        if (!process.connected) return shutdown("disconnect");
        process.once("disconnect", () => shutdown("disconnect"));
        process.send("ready");
    }
}

if (import.meta.main) {
    await main();
}

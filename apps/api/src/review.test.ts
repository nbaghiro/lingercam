import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { db, events, shots, stopQueue } from "./db.ts";
import { seedReview } from "./review.ts";
import { call, field } from "./testing.ts";

afterAll(stopQueue);
afterEach(() => vi.unstubAllEnvs());

describe("review seed", () => {
    test(
        "gives the review account its live, revealed and draft events with every photo",
        { timeout: 120_000 },
        async () => {
            const email = `review-${randomBytes(4).toString("hex")}@example.com`;
            vi.stubEnv("REVIEW_EMAIL", email);
            vi.stubEnv("REVIEW_CODE", "246810");
            const codes = await seedReview();
            expect(codes).toEqual(["RVW4PP", "RVW8TF", "RVW2DR"]);

            expect((await call("POST", "/v1/auth/email/start", { json: { email } })).status).toBe(
                200,
            );
            const signed = await call("POST", "/v1/auth/email/verify", {
                json: { email, code: "246810" },
            });
            const token = field(signed, "session");
            const inventory = await call("GET", "/v1/events", { token });
            expect(inventory.body.events?.map((e) => e.code).sort()).toEqual([...codes].sort());
            for (const code of ["RVW4PP", "RVW8TF"]) {
                const gallery = await call("GET", "/v1/e/" + code + "/gallery", { token });
                expect(gallery.body.items).toHaveLength(code === "RVW4PP" ? 4 : 8);
            }
            expect((await call("POST", "/v1/auth/sign-out", { token })).status).toBe(204);
            expect((await call("GET", "/v1/events", { token })).status).toBe(401);
            const rows = await db.select().from(events).where(inArray(events.code, codes));
            const seeded: Record<string, { state: string; developed: number }> = {};
            for (const event of rows) {
                const developed = await db
                    .select()
                    .from(shots)
                    .where(eq(shots.eventId, event.id))
                    .then((all) => all.filter((s) => s.state === "developed").length);
                seeded[event.code] = { state: event.state, developed };
            }
            expect(seeded).toEqual({
                RVW4PP: { state: "live", developed: 4 },
                RVW8TF: { state: "revealed", developed: 8 },
                RVW2DR: { state: "draft", developed: 0 },
            });
        },
    );
});

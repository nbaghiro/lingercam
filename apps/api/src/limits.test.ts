import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { db, rateLimits } from "./db.ts";
import { expireLimits, keyFor, limiter } from "./limits.ts";

describe("rate limits", () => {
    test("parallel tries share one budget, and a try handed back can be used again", async () => {
        const tries = limiter(`parallel-${randomUUID()}`, 5, 60_000);
        const results = await Promise.allSettled(
            Array.from({ length: 12 }, () => tries.take("someone")),
        );
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
        await expect(tries.check("someone")).rejects.toMatchObject({ code: "too-many" });
        await tries.giveBack("someone");
        await expect(tries.take("someone")).resolves.toBeUndefined();
        await expect(tries.take("someone else")).resolves.toBeUndefined();
    });

    test("tries older than the window stop counting", async () => {
        const name = `window-${randomUUID()}`;
        const tries = limiter(name, 2, 60_000);
        await tries.take("someone");
        await tries.take("someone");
        await expect(tries.take("someone")).rejects.toMatchObject({ code: "too-many" });
        await db
            .update(rateLimits)
            .set({ hits: sql`array[now() - interval '2 minutes', now() - interval '61 seconds']` })
            .where(eq(rateLimits.key, keyFor(name, "someone")));
        await expect(tries.take("someone")).resolves.toBeUndefined();
    });

    test("an hourly job removes keys with nothing in the last day and keeps the rest", async () => {
        const name = `expire-${randomUUID()}`;
        const tries = limiter(name, 3, 60_000);
        await tries.take("old");
        await tries.take("new");
        await db
            .update(rateLimits)
            .set({ hits: sql`array[now() - interval '25 hours']` })
            .where(eq(rateLimits.key, keyFor(name, "old")));
        expect(await expireLimits()).toBeGreaterThanOrEqual(1);
        const left = await db
            .select()
            .from(rateLimits)
            .where(sql`${rateLimits.key} like ${`${name}:%`}`);
        expect(left.map((row) => row.key)).toEqual([keyFor(name, "new")]);
    });

    test("keys don't keep the address or email they count", async () => {
        const name = `private-${randomUUID()}`;
        const tries = limiter(name, 3, 60_000);
        await tries.take("203.0.113.9");
        await tries.take("someone@example.com");
        const rows = await db
            .select({ key: rateLimits.key })
            .from(rateLimits)
            .where(sql`${rateLimits.key} like ${`${name}:%`}`);
        expect(rows).toHaveLength(2);
        for (const { key } of rows) {
            expect(key).not.toContain("203.0.113.9");
            expect(key).not.toContain("someone@example.com");
        }
    });
});

import { inArray } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, events, stopQueue } from "./db.ts";
import { seedReview } from "./review.ts";

afterAll(stopQueue);

function restore(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

describe("the App Review account", () => {
    test("seeds its events from photos that exist", { timeout: 120_000 }, async () => {
        const before = { email: process.env.REVIEW_EMAIL, code: process.env.REVIEW_CODE };
        process.env.REVIEW_EMAIL = "review-test@lingercam.app";
        process.env.REVIEW_CODE = "271828";
        try {
            const codes = await seedReview();
            const rows = await db.select().from(events).where(inArray(events.code, codes));
            expect(rows.map((e) => e.code).sort()).toEqual([...codes].sort());
        } finally {
            restore("REVIEW_EMAIL", before.email);
            restore("REVIEW_CODE", before.code);
        }
    });
});

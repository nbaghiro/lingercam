import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import origins from "./staging.json" with { type: "json" };
import eas from "../apps/app/eas.json" with { type: "json" };

const blueprint = readFileSync("render.staging.yaml", "utf8");
const profile = eas.build.staging.env;
for (const [key, origin] of [
    ["API", origins.api],
    ["SITE", origins.site],
    ["JOIN", origins.join],
] as const) {
    const name = `EXPO_PUBLIC_${key}_URL` as const;
    assert.equal(profile[name], origin);
    assert.match(origin, /^https:\/\/linger-staging-[a-z]+\.onrender\.com$/);
    for (const field of [key + "_URL", name])
        assert(blueprint.includes(`key: ${field}\n        value: ${origin}\n`), field);
}
assert(blueprint.includes("key: S3_BUCKET\n        value: lingercam-staging\n"));
assert(blueprint.includes("destination: " + origins.api + "/v1/e/:code/page"));
if (process.argv[2] !== "--config") {
    const revision =
        process.env.STAGING_SHA ??
        execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    assert.match(revision, /^[0-9a-f]{40}$/);
    const browser = await chromium.launch();
    try {
        const checks = await Promise.allSettled([
            ...["/health", "/health/deep"].map(async (path) => {
                const response = await fetch(origins.api + path, {
                    redirect: "error",
                    signal: AbortSignal.timeout(60000),
                });
                assert(response.ok, path + " returned " + response.status);
                const result: unknown = await response.json();
                expect(result).toMatchObject({
                    ok: true,
                    database: true,
                    ...(path === "/health/deep" ? { storage: true } : { revision }),
                });
            }),
            (async () => {
                const site = await browser.newPage();
                const response = await site.goto(origins.site);
                assert(response?.ok(), "Site returned " + response?.status());
                await expect(site.locator(".hero h1")).toContainText("Every guest gets a camera.");
            })(),
            (async () => {
                const page = await browser.newPage();
                const code = "RVW4PP";
                const response = page
                    .waitForResponse(
                        (r) =>
                            r.url() === origins.api + "/v1/e/" + code &&
                            r.request().method() === "GET",
                    )
                    .catch(() => null);
                const invite = await page.goto(origins.join + "/" + code);
                assert(invite?.ok(), "Invite returned " + invite?.status());
                const summary = await response;
                assert(summary && summary.ok(), "Review event API request failed");
                expect(summary.headers()["x-server-time"]).toMatch(/^\d{13}$/);
                expect(await summary.json()).toMatchObject({
                    event: { code, title: "App Review party", state: "live" },
                });
                await expect(page.getByRole("button", { name: "Open camera" })).toBeEnabled();
            })(),
        ]);
        const errors = checks.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : []));
        assert.equal(errors.length, 0, errors.join("\n"));
    } finally {
        await browser.close();
    }
}

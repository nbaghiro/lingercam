import { defineConfig } from "@playwright/test";

const site = process.env.E2E_SITE_URL ?? "http://127.0.0.1:8170";
const api = process.env.E2E_API_URL ?? "http://localhost:8171";
const app = process.env.E2E_APP_URL ?? "http://localhost:8173";

export default defineConfig({
    testDir: "apps",
    testMatch: "**/*.e2e.ts",
    timeout: 300_000,
    expect: { timeout: 20_000 },
    forbidOnly: true,
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
    use: {
        viewport: { width: 430, height: 932 },
        baseURL: app,
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
    },
    projects: [
        {
            name: "chromium",
            ...(process.env.E2E_SPLIT
                ? {}
                : { grepInvert: /the worker catches up a missed reveal/ }),
            use: {
                browserName: "chromium",
                launchOptions: {
                    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
                },
            },
        },
        {
            name: "webkit",
            testMatch: /\/(site|home|guest|uploads|gallery)\.e2e\.ts$/,
            grep: /site\.e2e|home\.e2e|closed event link|keyboard join|live and open:|an unknown code|offline with nothing cached: a line|an email link moves|Instagram's browser|IndexedDB refuses Blobs|from its first visit|whatever its last retry|reservation reply was lost|does open the camera|Home Screen|browser refuses|event screen fetched|server read before a reservation|asks for an email|asking for an email|@webkit\b/,
            use: { browserName: "webkit" },
        },
    ],
    webServer: [
        {
            command:
                "pnpm --filter site build && pnpm --filter site exec astro preview --ignore-lock --host 127.0.0.1 --port 8170",
            url: site,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
        },
        {
            command: "pnpm --filter api start",
            env: { ROLE: process.env.E2E_SPLIT ? "api" : "all" },
            url: `${api}/health`,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
        },
        {
            command: process.env.E2E_EXPORT ? "node scripts/preview.ts" : "pnpm --filter app web",
            url: app,
            reuseExistingServer: !process.env.CI,
            timeout: 180_000,
            env: { CI: "1" },
        },
    ],
});

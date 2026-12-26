import { defineConfig } from "@playwright/test";

const site = process.env.E2E_SITE_URL ?? "http://127.0.0.1:8170";
const api = process.env.E2E_API_URL ?? "http://localhost:8171";
const app = process.env.E2E_APP_URL ?? "http://localhost:8173";

export default defineConfig({
    testDir: "apps",
    globalSetup: "./scripts/test-stack.ts",
    outputDir: process.env.E2E_NATIVE ? "test-results/native" : "test-results/browser",
    testMatch: "**/*.e2e.ts",
    timeout: 300_000,
    expect: { timeout: 20_000 },
    forbidOnly: true,
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: process.env.CI ? [["list"], ["./scripts/results.ts"]] : "list",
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
            grep: /@webkit\b|site\.e2e|home\.e2e/,
            use: { browserName: "webkit", permissions: ["camera"] },
        },
    ],
    webServer: [
        ...(process.env.E2E_NATIVE
            ? []
            : [
                  {
                      command:
                          "pnpm --filter site build && pnpm --filter site exec astro preview --ignore-lock --host 127.0.0.1 --port 8170",
                      url: site,
                      reuseExistingServer: !process.env.CI,
                      timeout: 120_000,
                  },
              ]),
        ...(process.env.E2E_SPLIT
            ? []
            : [
                  {
                      command: "pnpm --filter api start",
                      env: { ROLE: "all" },
                      url: `${api}/health`,
                      reuseExistingServer: !process.env.CI,
                      timeout: 120_000,
                  },
              ]),
        {
            command: process.env.E2E_EXPORT
                ? "node scripts/preview.ts"
                : process.env.E2E_NATIVE
                  ? "pnpm --filter app start --localhost --max-workers 1"
                  : "pnpm --filter app web",
            url: app,
            reuseExistingServer: !process.env.CI,
            timeout: 180_000,
            env: { CI: "1" },
        },
    ],
});

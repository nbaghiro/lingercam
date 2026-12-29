import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { globSync, readFileSync, readdirSync } from "node:fs";
import { promisify } from "node:util";
import { expect, test, type TestInfo } from "@playwright/test";
import { PNG } from "pngjs";
import jsQR from "jsqr";
import { parse } from "yaml";
import { z } from "zod";
import { API, call } from "./testing";

const run = promisify(execFile);
const dir = "apps/app/flows";
const manifest = z
    .object({
        flows: z.array(z.string()),
        executionOrder: z.object({ flowsOrder: z.array(z.string()) }),
    })
    .parse(parse(readFileSync(`${dir}/config.yaml`, "utf8")));
const flows = manifest.executionOrder.flowsOrder;
const helpers = new Set([
    "open.yaml",
    "load-bundle.yaml",
    "signin.yaml",
    "pick-photo.yaml",
    "verify-invite.yaml",
    "invite-link.yaml",
    "photo-setting.yaml",
    "moderation-confirm.yaml",
    "config.yaml",
]);
const files = readdirSync(dir).filter((f) => f.endsWith(".yaml") && !helpers.has(f));
assert.deepEqual(
    manifest.flows,
    flows.map((name) => name + ".yaml"),
);
assert.deepEqual(
    [...manifest.flows].sort(),
    files.sort(),
    "Register every native journey exactly once",
);

const device = process.env.E2E_NATIVE;
const android = device?.startsWith("emulator-");
const smoke = new Set(["delete-account", "camera", "gallery-error", "join-edges"]);
const mutations = new Set(["joined", "moderation", "guest", "join-edges", "camera", "host"]);

async function restoreFixtures(seatsOnly: boolean) {
    await run(
        process.execPath,
        [
            "--env-file=../../.env",
            "src/seed.ts",
            "--mobile",
            ...(seatsOnly ? ["--seats-only"] : []),
        ],
        { cwd: "apps/api", timeout: 120_000 },
    );
}

async function largeText(serial: string, journey: () => Promise<void>) {
    const setting = async (value?: string) => {
        const { stdout } = android
            ? await run("adb", [
                  "-s",
                  serial,
                  "shell",
                  "settings",
                  value ? "put" : "get",
                  "system",
                  "font_scale",
                  ...(value ? [value] : []),
              ])
            : await run("xcrun", [
                  "simctl",
                  "ui",
                  serial,
                  "content_size",
                  ...(value ? [value] : []),
              ]);
        return stdout.trim();
    };
    const before = await setting();
    const size = android ? "2.0" : "accessibility-extra-extra-extra-large";
    const previous = android ? before : before.match(/[a-z]+(?:-[a-z]+)*$/)?.[0];
    assert(
        previous &&
            (android
                ? /^\d+(\.\d+)?$/.test(previous)
                : /^(accessibility-)?(extra-)*(small|medium|large)$/.test(previous)),
        before,
    );
    try {
        await setting(size);
        assert((await setting()).endsWith(size));
        await journey();
    } finally {
        await setting(previous);
    }
}

async function reducedMotion(serial: string, journey: () => Promise<void>) {
    if (!android) {
        const defaults = async (command: "read" | "write" | "delete", ...args: string[]) =>
            run("xcrun", [
                "simctl",
                "spawn",
                serial,
                "defaults",
                command,
                "com.apple.Accessibility",
                "ReduceMotionEnabled",
                ...args,
            ]);
        const previous = await defaults("read").then(
            ({ stdout }) => stdout.trim(),
            (error: unknown) => {
                if (error instanceof Error && /does not exist/i.test(error.message)) return null;
                throw error;
            },
        );
        assert(previous === null || previous === "1" || previous === "0");
        try {
            await defaults("write", "-bool", "true");
            assert.equal((await defaults("read")).stdout.trim(), "1");
            await journey();
        } finally {
            if (previous === null) await defaults("delete");
            else await defaults("write", "-bool", previous === "1" ? "true" : "false");
        }
        return;
    }
    const setting = async (...args: string[]) =>
        (await run("adb", ["-s", serial, "shell", "settings", ...args])).stdout.trim();
    const keys = [
        "animator_duration_scale",
        "transition_animation_scale",
        "window_animation_scale",
    ];
    const before = new Map<string, string>();
    try {
        for (const key of keys) {
            const value = await setting("get", "global", key);
            assert(/^(null|\d+(\.\d+)?)$/.test(value), value);
            before.set(key, value);
            await setting("put", "global", key, "0");
            assert.equal(Number(await setting("get", "global", key)), 0);
        }
        await journey();
    } finally {
        for (const [key, value] of before) {
            if (value === "null") await setting("delete", "global", key);
            else await setting("put", "global", key, value);
        }
    }
}

async function maestro(serial: string, flow: string, info: TestInfo, invite = false) {
    const report = info.outputPath("flow.xml");
    const args = [
        "--device",
        serial,
        "test",
        "--format",
        "junit",
        "--output",
        report,
        "--test-output-dir",
        info.outputPath("maestro"),
        "--debug-output",
        info.outputPath("debug"),
    ];
    if (!android && process.env.E2E_IOS_EMBEDDED === "1") args.push("-e", "EMBEDDED_IOS=1");
    if (invite) args.push("-e", "BROWSER_GUESTS=" + (flow === "manage" ? "1" : "2"));
    if (invite && flow === "account" && !android) args.push("-e", "TEST_PICKER=1");
    const result = await run("maestro", [...args, `${dir}/${flow}.yaml`], {
        timeout: info.timeout - 120_000,
        maxBuffer: 8_000_000,
    });
    assert.match(
        readFileSync(report, "utf8"),
        new RegExp(`<testcase [^>]*id="${flow}"[^>]*status="SUCCESS"`),
        result.stdout.slice(-500),
    );
}

function inviteCode(info: TestInfo) {
    const [path] = globSync("**/native-host-invite.png", {
        cwd: info.outputPath("maestro"),
    });
    if (!path) return undefined;
    const png = readFileSync(info.outputPath("maestro", path));
    if (png.subarray(-8, -4).toString("ascii") !== "IEND") return undefined;
    const { data, width, height } = PNG.sync.read(png);
    const qr = jsQR(new Uint8ClampedArray(data), width, height, {
        inversionAttempts: "attemptBoth",
    });
    return qr?.data.match(/\/(?:j\/)?([A-Z0-9]{6})(?:[/?#]|$)/)?.[1];
}

async function withInvite<T>(
    serial: string,
    flow: "account" | "manage",
    info: TestInfo,
    visit: (code: string) => Promise<T>,
) {
    let finished = false;
    const host = maestro(serial, flow, info, true).finally(() => {
        finished = true;
    });
    const join = async () => {
        await expect.poll(() => finished || inviteCode(info), { timeout: 0 }).toBeTruthy();
        const code = inviteCode(info);
        assert(code, "The host did not produce a readable invite QR");
        return visit(code);
    };
    const [hostResult, guests] = await Promise.allSettled([host, join()]);
    if (guests.status === "rejected" && hostResult.status === "rejected")
        throw new AggregateError([hostResult.reason, guests.reason], "Host and guests failed");
    if (hostResult.status === "rejected") throw hostResult.reason;
    if (guests.status === "rejected") throw guests.reason;
    return guests.value;
}

if (device) {
    test.beforeAll(() => restoreFixtures(false));
    test.beforeEach(async () => {
        const info = test.info();
        test.setTimeout(660_000);
        assert(["localhost", "127.0.0.1"].includes(new URL(API).hostname));
        await call("POST", "/v1/dev/limits/reset");
        if (android) {
            await run("adb", ["-s", device, "wait-for-device"], { timeout: 30_000 });
            for (const port of [8170, 8171, 8173, 8174, 8176])
                await run("adb", ["-s", device, "reverse", `tcp:${port}`, `tcp:${port}`]);
            const clear = await run("adb", ["-s", device, "shell", "pm", "clear", "app.lingercam"]);
            assert.match(clear.stdout, /Success/);
        } else if (process.env.E2E_IOS_APP) {
            await run("xcrun", ["simctl", "uninstall", device, "app.lingercam"]);
            if (process.env.GITHUB_ACTIONS === "true")
                await run("xcrun", ["simctl", "keychain", device, "reset"]);
            await run("xcrun", ["simctl", "install", device, process.env.E2E_IOS_APP]);
        }
        info.annotations.push({ type: "platform", description: android ? "Android" : "iOS" });
    });
    for (const flow of flows) {
        if (flow === "manage") {
            test("native manage", { tag: "@full" }, async ({ page }, info) => {
                await page.goto("/");
                await expect(page.getByLabel("Join code")).toBeVisible();
                let waiting = false;
                const guest = createServer((_request, response) => {
                    if (waiting) response.end();
                    else setTimeout(() => response.writeHead(202).end(), 500);
                });
                guest.listen(8179, "127.0.0.1");
                await once(guest, "listening");
                try {
                    await withInvite(device, flow, info, async (code) => {
                        const id = "e2e-" + crypto.randomUUID().replace(/-/g, "");
                        await call("POST", `/v1/e/${code}/join`, {
                            device: id,
                            body: { device: id, name: "Tenth" },
                        });
                        await page.goto(`/j/${code}`);
                        await expect(page.getByText("Ask the host to make room.")).toBeVisible({
                            timeout: 40_000,
                        });
                        const { session } = await call("POST", "/v1/auth/demo");
                        assert(typeof session === "string");
                        const summary = async () =>
                            (await call("GET", `/v1/e/${code}`, { token: session })).event;
                        expect(await summary()).toMatchObject({ guestCount: 10, full: true });
                        waiting = true;
                        await expect
                            .poll(summary, { timeout: 90_000, intervals: [500] })
                            .toMatchObject({ guestLimit: 30, full: false });
                        const open = page.getByRole("button", { name: "Open camera" });
                        await expect(open).toBeEnabled({ timeout: 35_000 });
                        await open.click({ timeout: 40_000 });
                        await page.getByLabel("Your name").fill("Eleventh");
                        await page.getByRole("button", { name: "Continue" }).click();
                        await expect(
                            page.getByRole("button", { name: "Take photo" }),
                        ).toBeVisible();
                        expect(await summary()).toMatchObject({ guestCount: 11, guestLimit: 30 });
                    });
                } finally {
                    guest.close();
                }
            });
            continue;
        }
        test(`native ${flow}`, { tag: smoke.has(flow) ? "@smoke" : "@full" }, async () => {
            const info = test.info();
            try {
                const journey = () => maestro(device, flow, info);
                if (flow === "events-large") await largeText(device, journey);
                else if (flow === "recap") await reducedMotion(device, journey);
                else await journey();
            } finally {
                if (mutations.has(flow)) await restoreFixtures(false);
                else if (readFileSync(`${dir}/${flow}.yaml`, "utf8").includes("linger://dev/guest"))
                    await restoreFixtures(true);
            }
        });
    }

    test(
        "two browser guests join a native invite and lose access after account deletion",
        { tag: "@smoke" },
        async ({ browser, request }, info) => {
            const guests = await Promise.all(
                ["Ava", "Ben"].map(async (name) => {
                    const page = await browser.newPage({ permissions: ["camera"] });
                    await page.goto("/");
                    await expect(page.getByLabel("Join code")).toBeVisible();
                    return { name, page };
                }),
            );
            const { code, tabs } = await withInvite(device, "account", info, async (code) => {
                const tabs = await Promise.all(
                    guests.map(async ({ name, page }) => {
                        await page.goto(`/j/${code}`);
                        await page
                            .getByRole("button", { name: /^(Join now|Open camera)$/ })
                            .click();
                        await page.getByLabel("Your name").fill(name);
                        const joined = page.waitForResponse(
                            (res) =>
                                res.request().method() === "POST" &&
                                res.url() === `${API}/v1/e/${code}/join`,
                        );
                        await page.getByRole("button", { name: "Continue" }).click();
                        expect((await joined).status()).toBe(200);
                        return page;
                    }),
                );
                return { code, tabs };
            });
            expect((await request.get(`${API}/v1/e/${code}`)).status()).toBe(404);
            for (const page of tabs) {
                await page.goto(`/j/${code}`);
                await expect(
                    page.getByText("This event isn't available any more.").first(),
                ).toBeVisible();
                await expect(page.getByRole("button", { name: "Take photo" })).toHaveCount(0);
                await page.context().close();
            }
        },
    );
}

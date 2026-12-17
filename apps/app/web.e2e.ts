import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { globSync } from "node:fs";
import { promisify } from "node:util";
import { expect, test, type Browser, type Page, type Response } from "@playwright/test";
import { call, eventsForFile, API, STORAGE, until } from "./testing";
const makeEvent = eventsForFile();
const SHOTS = 5;
interface Watch {
    page: Page;
    bodies: { url: string; body: string }[];
    storageReads: string[];
    errors: string[];
}

async function guest(browser: Browser): Promise<Watch> {
    const context = await browser.newContext();
    const page = await context.newPage();
    const watch: Watch = { page, bodies: [], storageReads: [], errors: [] };
    page.on("response", (res: Response) => {
        const url = res.url();
        if (url.startsWith(API) && res.request().method() === "GET") {
            res.text()
                .then((body) => watch.bodies.push({ url, body }))
                .catch(() => null);
        }
    });
    page.on("request", (req) => {
        if (req.url().includes(STORAGE) && req.method() === "GET")
            watch.storageReads.push(req.url());
    });
    page.on("pageerror", (error) => watch.errors.push(error.message));
    return watch;
}

async function joinAndShoot(watch: Watch, code: string, name: string, shots: number) {
    const { page } = watch;
    await page.goto(`/j/${code}`);
    await page.getByRole("button", { name: "Open camera" }).click();
    await page.getByLabel("Your name").fill(name);
    await page.getByRole("button", { name: "Continue" }).click();
    const shutter = page.getByRole("button", { name: "Take photo" });
    await expect(shutter).toBeVisible();
    await expect(page.getByText("Allow the camera")).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/e/${code}/camera$`));
    await expect(page.getByLabel(`${SHOTS} shots left`)).toBeVisible();
    await expect(page.locator("video")).toBeVisible();
    await expect
        .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth))
        .toBeGreaterThan(0);

    for (let taken = 1; taken <= shots; taken++) {
        await expect(shutter).toBeEnabled();
        await shutter.click();
        const left = SHOTS - taken;
        const label =
            left === 0 ? "No shots left" : left === 1 ? "1 shot left" : `${left} shots left`;
        await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    }
}

function photosIn(body: string): string[] {
    return body.match(/https?:\/\/[^"]*\/shots\/[^"]*/g) ?? [];
}

test("guests join, shoot, and see each other's photos only after the reveal", async ({
    browser,
}) => {
    const event = await makeEvent({ revealMode: "at-end", shots: SHOTS });
    const { token } = event;
    const ana = await guest(browser);
    const ben = await guest(browser);
    await joinAndShoot(ana, event.code, "Ana", SHOTS);
    await joinAndShoot(ben, event.code, "Ben", 2);

    await expect(ana.page.getByText("That's your roll")).toBeVisible();
    await expect(ana.page.getByRole("button", { name: "Take photo" })).toBeDisabled();

    const gallery = () => call("GET", `/v1/e/${event.code}/gallery`, { token });
    const developing = await until(gallery, (g) => g.total === SHOTS + 2);
    expect(developing.kind).toBe("developing");
    expect(Object.keys(developing)).not.toContain("items");

    for (const watch of [ana, ben]) {
        await watch.page.goto(`/e/${event.code}`);
        await expect(watch.page.getByText("Developing").first()).toBeVisible();
        await expect(watch.page.getByLabel(/^Photo by /)).toHaveCount(0);
    }
    for (const watch of [ana, ben]) {
        for (const { url, body } of watch.bodies) {
            expect(photosIn(body), url).toEqual([]);
            expect(body, url).not.toContain("X-Amz-Signature");
        }
        expect(watch.storageReads).toEqual([]);
        const sources = await watch.page
            .locator("img")
            .evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).src));
        expect(sources.filter((src) => src.includes("/shots/"))).toEqual([]);
    }

    await call("PATCH", `/v1/events/${event.id}`, {
        token,
        body: {
            endsAt: new Date(Date.now() + 4_000).toISOString(),
        },
    });
    await until(
        () => call("GET", `/v1/events/${event.id}`, { token }),
        (r) => (r.event as { state: string }).state === "revealed",
    );
    await until(gallery, (g) => g.kind === "photos" && g.total === SHOTS + 2);

    for (const watch of [ana, ben]) {
        const { page } = watch;
        await page.reload();
        await page.getByRole("button", { name: "See every moment" }).click();
        await expect(page.getByLabel("Photo by Ana")).toHaveCount(SHOTS);
        await expect(page.getByLabel("Photo by Ben")).toHaveCount(2);

        const thumbs = await page
            .locator("img")
            .evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).src));
        const signed = thumbs.filter((src) => src.includes("/shots/"));
        expect(signed.length).toBeGreaterThanOrEqual(SHOTS + 2);
        for (const src of signed) {
            expect(src).toContain("X-Amz-Signature");
            const res = await page.request.get(src);
            expect(res.status()).toBe(200);
            expect(res.headers()["content-type"]).toContain("image/jpeg");
        }
        expect(watch.errors).toEqual([]);
    }
});

const simulator = process.env.E2E_IOS_DEVICE;
if (simulator) {
    const flows = process.env.E2E_IOS_FLOWS ?? "apps/app/flows";
    if (process.env.E2E_MAESTRO) {
        test("native release flows", async () => {
            const info = test.info();
            test.setTimeout(1_800_000);
            await promisify(execFile)(
                "maestro",
                [
                    "--device",
                    simulator,
                    "test",
                    flows,
                    "--test-output-dir",
                    info.outputPath("maestro"),
                ],
                { timeout: 1_740_000 },
            );
        });
    }
    test("two guests join an iOS invite and lose access after account deletion", async ({
        browser,
        request,
    }, info) => {
        const output = info.outputPath("maestro");
        const run = promisify(execFile);
        const host = run(
            "maestro",
            [
                "--device",
                simulator,
                "test",
                `${flows}/account.yaml`,
                "--test-output-dir",
                output,
                "-e",
                "BROWSER_GUESTS=2",
                "-e",
                "TEST_PICKER=1",
            ],
            { timeout: 270_000 },
        );
        const join = async () => {
            const screenshot = () => globSync("**/native-host-invite.png", { cwd: output })[0];
            await expect.poll(screenshot, { timeout: 200_000 }).toBeTruthy();
            const file = screenshot();
            assert(file);
            const { stdout } = await run("swift", [
                "-e",
                `
                import CoreImage
                import Foundation
                let image = CIImage(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))!
                let reader = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: nil)!
                for case let qr as CIQRCodeFeature in reader.features(in: image) {
                    print(qr.messageString ?? "")
                }
            `,
                info.outputPath("maestro", file),
            ]);
            const invite = new URL(stdout.trim());
            expect(invite.origin).toBe("http://localhost:8173");
            expect(invite.pathname).toMatch(/^\/j\/[A-Z0-9]{6}$/);
            const code = invite.pathname.slice(3);
            await Promise.all(
                ["Ana", "Ben"].map(async (name) => {
                    const page = await browser.newPage();
                    await page.goto(invite.href);
                    await expect(
                        page.getByText(/You're invited to shoot Account.check/).first(),
                    ).toBeVisible();
                    await page.getByRole("button", { name: /^(Join now|Open camera)$/ }).click();
                    await page.getByLabel("Your name").fill(name);
                    const joined = page.waitForResponse(
                        (res) =>
                            res.request().method() === "POST" &&
                            res.url() === `${API}/v1/e/${code}/join`,
                    );
                    await page.getByRole("button", { name: "Continue" }).click();
                    expect((await joined).status()).toBe(200);
                }),
            );
            return code;
        };
        const [, code] = await Promise.all([host, join()]);
        expect((await request.get(`${API}/v1/e/${code}`)).status()).toBe(404);
    });
}

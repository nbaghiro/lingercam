import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { call, eventsForFile, shoot as send, until } from "./testing";
const makeEvent = eventsForFile();
const SHOTS = 5;
interface Guest {
    context: BrowserContext;
    page: Page;
    device: string;
    errors: string[];
}

async function guest(
    browser: Browser,
    code: string,
    name: string,
    options: { reducedMotion?: "reduce" } = {},
): Promise<Guest> {
    const device = crypto.randomUUID();
    await call("POST", `/v1/e/${code}/join`, { device, body: { name, device } });
    const context = await browser.newContext({ ...options, permissions: ["camera"] });
    await context.addInitScript((id) => {
        window.localStorage.setItem("linger\\device", id);
    }, device);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    return { context, page, device, errors };
}

async function shoot(page: Page, code: string, count: number): Promise<void> {
    await page.goto(`/e/${code}/camera`);
    const allow = page.getByRole("button", { name: "Allow camera" });
    const shutter = page.getByRole("button", { name: "Take photo" });
    await expect(allow.or(shutter)).toBeVisible();
    if (await allow.isVisible()) await allow.click();
    for (let i = 0; i < count; i++) {
        await expect(shutter).toBeEnabled();
        await shutter.click();
        await page.waitForTimeout(400);
    }
}

function gallery(code: string, token: string) {
    return () => call("GET", `/v1/e/${code}/gallery`, { token });
}

test("the reveal lands on the moment within seconds, with the server's three cards", async ({
    browser,
}, testInfo) => {
    const event = await makeEvent({
        title: "Rooftop farewell",
        revealMode: "at-end",
        endsIn: 70_000,
        shots: SHOTS,
        look: "natural@1",
    });
    const { token } = event;
    const { code } = event;

    const ana = await guest(browser, code, "Ana Lopez");
    const ben = await guest(browser, code, "Ben", { reducedMotion: "reduce" });
    const cara = await guest(browser, code, "Cara");

    await shoot(ana.page, code, 3);
    await shoot(ben.page, code, 2);
    await until(gallery(code, token), (g) => g.total === 5);

    await ana.page.goto(`/e/${code}`);
    await expect(ana.page.getByText("Your roll: 3 taken, 2 left")).toBeVisible();
    await expect(ana.page.getByLabel("5 photos developing")).toBeAttached();
    await expect(ana.page.getByText("Ana", { exact: true }).first()).toBeVisible();
    await expect(ana.page.getByRole("button", { name: "Save all photos" })).toHaveCount(0);
    await ana.page.screenshot({ path: testInfo.outputPath("developing.png") });

    await cara.page.route("**/v1/e/*/shots", (route) => route.abort("internetdisconnected"));
    await shoot(cara.page, code, 2);

    const current = await call("GET", `/v1/events/${event.id}`, { token });
    const revealsAt = Date.parse((current.event as { revealsAt: string }).revealsAt);
    await ana.page.reload();

    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
        release = resolve;
    });
    await ben.page.route(`**/v1/e/${code}/gallery*`, async (route) => {
        if (Date.now() >= revealsAt) await released;
        await route.continue();
    });
    await ben.page.goto(`/e/${code}`);
    await expect(ben.page.getByText("Left", { exact: true })).toBeVisible();
    await cara.page.goto(`/e/${code}`);
    await expect(cara.page.getByText(/photos? waiting to upload/)).toBeVisible();

    await expect(ana.page.getByText("It's all here.")).toBeVisible({ timeout: 85_000 });
    expect(Date.now() - revealsAt).toBeLessThan(5_000);
    await expect(ana.page.getByText("5 moments, 2 photographers.")).toBeVisible();
    await expect(ana.page.getByText("3 of these are yours.")).toBeVisible();

    const highlights = await call("GET", `/v1/e/${code}/highlights?for=moment`, {
        device: ana.device,
    });
    const ids = (highlights.items as { id: string }[]).map((item) => item.id);
    expect(ids.length).toBe(3);
    const sources = await ana.page
        .locator("img")
        .evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).src));
    for (const id of ids) expect(sources.some((src) => src.includes(id))).toBe(true);
    await ana.page.screenshot({ path: testInfo.outputPath("moment.png") });

    await ana.page.getByRole("button", { name: "See every moment" }).click();
    await expect(ana.page.getByLabel(/^Photo by /).first()).toBeVisible();
    await expect(ana.page.getByText("It's all here.")).toHaveCount(0);
    await expect(ana.page.getByRole("button", { name: "Watch the recap" })).toBeVisible();
    await expect(ana.page.getByText("Watch the recap")).toBeVisible();
    await expect(ana.page.getByRole("button", { name: "Show code" })).toHaveCount(0);
    await expect(ana.page.getByRole("button", { name: "Save all photos" })).toBeVisible();

    await expect(ben.page.getByText("Now", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(ben.page.getByText("0m", { exact: true })).toHaveCount(0);
    release();
    await expect(ben.page.getByText("It's all here.")).toBeVisible({ timeout: 15_000 });
    await ben.page.getByRole("button", { name: "See every moment" }).click();
    await expect(ben.page.getByText("It's all here.")).toHaveCount(0);
    await expect(ben.page.getByLabel(/^Photo by /).first()).toBeVisible();

    const seeAll = cara.page.getByRole("button", { name: "See every moment" });
    await expect(seeAll).toBeVisible({ timeout: 30_000 });
    await seeAll.click();
    await expect(
        cara.page.getByText("2 of your photos are still sending. They'll appear here."),
    ).toBeVisible();
    let developedAt = Infinity;
    await cara.page.route("**/v1/e/*/gallery*", async (route) => {
        const response = await route.fetch();
        if (Date.now() >= developedAt) return route.fulfill({ response });
        const page = (await response.json()) as {
            kind: string;
            total: number;
            mine: number;
            items?: { photographer: { name: string } }[];
        };
        if (page.kind === "photos" && page.items) {
            const others = page.items.filter((item) => item.photographer.name !== "Cara");
            page.total -= page.items.length - others.length;
            page.mine = 0;
            page.items = others;
        }
        return route.fulfill({ response, json: page });
    });
    await cara.page.unroute("**/v1/e/*/shots");
    await expect(
        cara.page.getByText("2 of your photos are still sending.", { exact: false }),
    ).toBeVisible();
    await until(gallery(code, token), (g) => g.kind === "photos" && g.total === 7);
    developedAt = Date.now() + 10_000;
    await expect(cara.page.getByLabel("Photo by Cara")).toHaveCount(2, { timeout: 40_000 });
    await expect(cara.page.getByText("7", { exact: true }).first()).toBeVisible();

    for (const g of [ana, ben, cara]) expect(g.errors).toEqual([]);
});

test(
    "photos still developing at the reveal join the moment, over a grid back at the top",
    { tag: "@webkit" },
    async ({ browser }) => {
        const jpeg = readFileSync("brand/photos/b-cake.jpg");
        const { code, token } = await makeEvent({
            title: "Last orders",
            revealMode: "at-end",
            endsIn: 25_000,
            shots: 10,
        });
        const ana = await guest(browser, code, "Ana");
        await send(code, ana.device, "Ana", 4, jpeg);
        await send(code, crypto.randomUUID(), "Ben", 4, jpeg);
        await until(gallery(code, token), (g) => g.total === 8);

        // Stands in for a busy worker: nothing is developed at the reveal, then two, then all eight.
        let developed = 0;
        await ana.context.route("**/v1/e/*/gallery*", async (route) => {
            const response = await route.fetch();
            const page = (await response.json()) as {
                kind: string;
                total: number;
                items?: unknown[];
            };
            if (page.kind !== "photos" || !page.items) return route.fulfill({ response });
            const items = page.items.slice(0, developed);
            const mine = Math.min(developed, 4);
            const photographers = developed > 4 ? 2 : Math.min(developed, 1);
            return route.fulfill({
                response,
                json: {
                    ...page,
                    items,
                    total: developed,
                    pending: page.total - developed,
                    mine,
                    photographers,
                },
            });
        });
        await ana.page.goto(`/e/${code}`);
        await expect(ana.page.getByLabel("8 photos developing")).toBeAttached();
        const title = ana.page.getByRole("heading", { name: "Last orders" });
        const atTop = await title.boundingBox();
        await ana.page.mouse.move(200, 500);
        await ana.page.mouse.wheel(0, 400);
        await expect.poll(async () => (await title.boundingBox())?.y).not.toBe(atTop?.y);

        await expect(ana.page.getByText("8 photos developing")).toBeVisible({ timeout: 45_000 });
        await expect(ana.page.getByText("No photos were taken at this event.")).toHaveCount(0);
        const newcomer = await ana.context.newPage();
        await newcomer.goto(`/e/${code}`);
        await expect(newcomer.getByText("8 photos developing")).toBeVisible();
        developed = 2;
        await expect(ana.page.getByText("2 moments, 1 photographer.")).toBeVisible();
        expect((await title.boundingBox())?.y).toBe(atTop?.y);
        developed = 8;
        await expect(ana.page.getByText("8 moments, 2 photographers.")).toBeVisible();
        await expect(ana.page.getByText("4 of these are yours.")).toBeVisible();
        await expect(newcomer.getByText("8 moments, 2 photographers.")).toBeVisible();
        await newcomer.close();
        expect(ana.errors).toEqual([]);
    },
);

test(
    "photos already on screen are never described as still to load",
    { tag: "@webkit" },
    async ({ browser }) => {
        const jpeg = readFileSync("brand/photos/b-cake.jpg");
        const { code, token } = await makeEvent({ title: "Bad signal", revealMode: "right-away" });
        const dev = await guest(browser, code, "Dev");
        await send(code, dev.device, "Dev", 1, jpeg);
        await until(gallery(code, token), (g) => g.kind === "photos" && g.total === 1);
        await dev.page.goto(`/e/${code}`);
        await expect(dev.page.getByLabel("Photo by Dev")).toBeVisible();

        await dev.page.route("**/v1/**", (route) => route.abort());
        await expect(
            dev.page.getByText(
                "LingerCam can't be reached right now. New photos will show once it's back.",
            ),
        ).toBeVisible({ timeout: 45_000 });
        await dev.context.setOffline(true);
        await expect(
            dev.page.getByText("You're offline. New photos will show when you're back online."),
        ).toBeVisible();
        await dev.page.getByRole("button", { name: "Try again" }).click();
        await expect(
            dev.page.getByText("You're offline. New photos will show when you're back online."),
        ).toBeVisible();
        await expect(dev.page.getByText(/The photos are ready/)).toHaveCount(0);
        await dev.page.unroute("**/v1/**");
        await dev.context.setOffline(false);
        await expect(dev.page.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await expect(dev.page.getByLabel("Photo by Dev")).toBeVisible();
    },
);

test(
    "a right-away event reads Live while shooting and closes with the night's line",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await makeEvent({
            title: "Garden brunch",
            revealMode: "right-away",
            endsIn: 52_000,
            shots: SHOTS,
            look: "natural@1",
        });
        const { token } = event;
        const { code } = event;

        const dev = await guest(browser, code, "Dev");
        await shoot(dev.page, code, 2);
        await until(gallery(code, token), (g) => g.kind === "photos" && g.total === 2);

        await dev.page.goto(`/e/${code}`);
        await expect(dev.page.getByText("Live", { exact: true })).toBeVisible();
        await expect(dev.page.getByText("It's all here.")).toHaveCount(0);
        await expect(dev.page.getByLabel("Photo by Dev")).toHaveCount(2);

        const second = crypto.randomUUID();
        await send(code, second, "Ivy", 1, readFileSync("brand/photos/b-cake.jpg"));
        await until(gallery(code, token), (g) => g.total === 3);
        await expect(dev.page.getByLabel("Photo by Ivy")).toHaveCount(1, { timeout: 35_000 });
        await expect(dev.page.getByText("Live", { exact: true })).toBeVisible();
        await expect(dev.page.getByRole("button", { name: "See every moment" })).toHaveCount(0);
        await expect(dev.page.getByText("That's the night. 3 moments from 2 people.")).toBeVisible({
            timeout: 60_000,
        });
        await expect(dev.page.getByRole("button", { name: "Watch the recap" })).toBeVisible();
        expect(dev.errors).toEqual([]);
    },
);

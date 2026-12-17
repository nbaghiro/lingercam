import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { call, eventsForFile, until } from "./testing";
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
    const context = await browser.newContext(options);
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
        endsIn: 3_600_000,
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

    const revealsAt = Date.now() + 20_000;
    await call("PATCH", `/v1/events/${event.id}`, {
        token,
        body: { endsAt: new Date(revealsAt).toISOString() },
    });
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
    await expect(
        cara.page.getByText(/photos? waiting to upload|upload when you have signal/),
    ).toBeVisible();

    await expect(ana.page.getByText("It's all here.")).toBeVisible({ timeout: 45_000 });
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

test("a right-away event reads Live while shooting and closes with the night's line", async ({
    browser,
}) => {
    const event = await makeEvent({
        title: "Garden brunch",
        revealMode: "right-away",
        endsIn: 25_000,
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

    await expect(dev.page.getByText("That's the night. 2 moments from 1 person.")).toBeVisible({
        timeout: 60_000,
    });
    await expect(dev.page.getByRole("button", { name: "Watch the recap" })).toBeVisible();
    expect(dev.errors).toEqual([]);
});

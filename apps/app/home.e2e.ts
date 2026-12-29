import { expect, test, type Page } from "@playwright/test";
import { startApi, stopApi } from "./testing";

test.beforeAll(() => startApi());
test.afterAll(() => stopApi());

const SITE = "http://localhost:8170";

async function recordOpens(page: Page): Promise<() => Promise<string[]>> {
    await page.addInitScript(() => {
        const opened: string[] = [];
        (globalThis as unknown as { opened: string[] }).opened = opened;
        globalThis.open = (url?: string | URL) => {
            opened.push(String(url ?? ""));
            return null;
        };
    });
    return () => page.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
}

test("the web root is the guest home", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText("Have a code?").first()).toBeVisible();
    await expect(page.getByText(/LingerCam gives every guest at an event a camera/)).toBeVisible();
    await expect(page.getByText("Hosting happens in the app")).toHaveCount(0);

    const opened = await recordOpens(page);
    await page.reload();
    await page.getByText("About LingerCam").click();
    await expect.poll(opened).toContain(`${SITE}/`);
});

test("host routes send each store button to its own place", async ({ page }) => {
    const opened = await recordOpens(page);
    for (const path of ["/settings", "/new"]) {
        await page.goto(path);
        await expect(page.getByText("Hosting happens in the app")).toBeVisible();
    }
    await page.getByText("Download on the App Store").click();
    await page.getByText("Get it on Google Play").click();
    await expect.poll(async () => (await opened()).length).toBe(2);
    const [appStore, playStore] = await opened();
    for (const url of [appStore, playStore]) {
        expect(url).not.toBe(SITE);
        expect(url).toMatch(
            /^https:\/\/(apps\.apple\.com|play\.google\.com)\/|\/support\/#get-the-app$/,
        );
    }
});

const JOIN = process.env.E2E_APP_URL ?? "http://localhost:8173";
const API = process.env.E2E_API_URL ?? "http://localhost:8171";
const SEEDED_CODE = "EMMADN";

test.describe("join domain", () => {
    test("serves the universal link and app link files as JSON", async ({ request }) => {
        const aasa = await request.get(`${JOIN}/.well-known/apple-app-site-association`);
        expect(aasa.ok()).toBe(true);
        const apple = (await aasa.json()) as {
            applinks: { details: { appIDs: string[]; components: { "/": string }[] }[] };
        };
        const detail = apple.applinks.details[0];
        expect(detail?.appIDs[0]).toMatch(/\.app\.lingercam$/);
        expect(detail?.components.map((c) => c["/"])).toEqual(
            expect.arrayContaining(["/??????", "/j/*"]),
        );

        const links = await request.get(`${JOIN}/.well-known/assetlinks.json`);
        expect(links.ok()).toBe(true);
        expect(links.headers()["content-type"]).toContain("json");
        const android = (await links.json()) as { target: { package_name: string } }[];
        expect(android[0]?.target.package_name).toBe("app.lingercam");
    });

    test("the page shell fits the screen and names the app", async ({ request }) => {
        const html = await (await request.get(`${JOIN}/`)).text();
        expect(html).toContain("viewport-fit=cover");
        expect(html).toContain('name="description"');
        expect(html).toContain('rel="apple-touch-icon"');
        expect(html).toContain('name="theme-color"');
        const icon = await request.get(`${JOIN}/apple-touch-icon.png`);
        expect(icon.headers()["content-type"]).toContain("image/png");
    });

    test("a shared code link carries the event's preview tags", async ({ request }) => {
        const res = await request.get(
            process.env.E2E_EXPORT ? `${JOIN}/${SEEDED_CODE}` : `${API}/v1/e/${SEEDED_CODE}/page`,
        );
        expect(res.ok()).toBe(true);
        const html = await res.text();
        expect(html).toMatch(
            /<meta property="og:title" content="The photos from [^"]+ are on LingerCam">/,
        );
        expect(html).toContain(
            '<meta property="og:description" content="These photos are for the people who were there.">',
        );
        expect(html).toContain("viewport-fit=cover");
        expect(html).toContain('<div id="root">');
    });

    test("an unknown path says the page doesn't exist", async ({ page }) => {
        for (const path of ["/about", "/not/a/page"]) {
            await page.goto(`${JOIN}${path}`);
            await expect(page.getByText("This page doesn't exist")).toBeVisible();
            await expect(page.getByText("There's no event with that code")).toHaveCount(0);
        }
        await page.getByRole("button", { name: "Go to LingerCam" }).click();
        await expect(page).toHaveURL(`${JOIN}/`);
    });

    test("a code in the path still goes to the join route", async ({ page }) => {
        await page.goto(`${JOIN}/${SEEDED_CODE.toLowerCase()}`);
        await expect(page).toHaveURL(new RegExp(`/(j|e)/${SEEDED_CODE}`));
        await expect(page.getByText("This page doesn't exist")).toHaveCount(0);
    });
});

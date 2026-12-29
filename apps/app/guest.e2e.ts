import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import {
    call,
    eventsForFile,
    API,
    mail,
    mailCount,
    shoot,
    startApi,
    stopApi,
    startWorker,
    stopWorker,
} from "./testing";
const makeEvent = eventsForFile();
const MINUTE = 60_000;
function device(): string {
    return `e2e-${crypto.randomUUID().replace(/-/g, "")}`;
}

async function joinByApi(code: string, name: string, id = device()): Promise<string> {
    await call("POST", `/v1/e/${code}/join`, { device: id, body: { name, device: id } });
    return id;
}

async function joinInBrowser(page: Page, code: string, name: string): Promise<void> {
    await page.goto(`/j/${code}`);
    await page.getByRole("button", { name: /^(Open camera|Join as .+)$/ }).click();
    const camera = new RegExp(`/e/${code}/camera$`);
    const field = page.getByLabel("Your name");
    const named = await Promise.race([
        field.waitFor().then(
            () => true,
            () => false,
        ),
        page.waitForURL(camera).then(
            () => false,
            () => false,
        ),
    ]);
    if (named) {
        await field.fill(name);
        await page.getByRole("button", { name: "Continue" }).click();
    }
    await expect(page).toHaveURL(camera);
}

async function connectionChanged(page: Page): Promise<void> {
    await page.evaluate(() =>
        (navigator as Navigator & { connection?: EventTarget }).connection?.dispatchEvent(
            new Event("change"),
        ),
    );
}

const sheetTitle = (page: Page, text: string | RegExp) => page.getByRole("heading", { name: text });

test.describe("the join sheet", () => {
    test(
        "live and open: the host's name, the rules and one camera button",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ title: "Maya's picnic" });
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, "You're invited to shoot Maya's picnic")).toBeVisible();
            await expect(page.getByText("Alex invited you")).toBeVisible();
            await expect(page.getByText("5 shots each.", { exact: false })).toBeVisible();
            await expect(page.getByText("Photos come from this camera only.")).toBeVisible();
            await expect(page.getByRole("button", { name: "Open camera" })).toBeVisible();
        },
    );

    test(
        "the Terms and the Privacy Policy open the site's pages",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent();
            await page.goto(`/j/${event.code}`);
            const pages = [
                { link: "Terms", heading: "Terms of use" },
                { link: "Privacy Policy", heading: "Privacy policy" },
            ];
            for (const { link, heading } of pages) {
                const opened = page.context().waitForEvent("page");
                await page.getByRole("link", { name: link, exact: true }).click();
                const tab = await opened;
                await tab.waitForLoadState();
                await expect(tab.getByRole("heading", { level: 1, name: heading })).toBeVisible();
                await tab.close();
            }
        },
    );

    test(
        "keyboard join keeps focus in order at a narrow width",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ startsIn: 30 * MINUTE });
            await page.setViewportSize({ width: 320, height: 568 });
            await page.emulateMedia({ reducedMotion: "reduce" });
            await page.goto(`/j/${event.code}`);
            const join = page.getByRole("button", { name: "Join now" });
            await expect(join).toBeVisible();
            await join.press("Enter");
            const field = page.getByLabel("Your name");
            await expect(field).toBeFocused();
            await page.keyboard.type("Ana");
            await page.keyboard.press("Tab");
            const submit = page.getByRole("button", { name: "Continue" });
            await expect(submit).toBeFocused();
            await expect(submit).toBeInViewport({ ratio: 0.95 });
            await page.keyboard.press("Enter");
            await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
        },
    );

    test("loading shows the sheet's shape, not a spinner", { tag: "@webkit" }, async ({ page }) => {
        const event = await makeEvent();
        await page.route(`${API}/v1/e/${event.code}`, async (route) => {
            await new Promise((r) => setTimeout(r, 1500));
            await route.continue();
        });
        await page.goto(`/j/${event.code}`);
        await expect(page.getByLabel("Loading the event")).toBeVisible();
        await expect(sheetTitle(page, /You're invited to shoot/)).toBeVisible();
    });

    test(
        "before the start: when the camera opens, and Join now",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ startsIn: 3 * 60 * MINUTE, endsIn: 5 * 60 * MINUTE });
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, /You're invited to shoot/)).toBeVisible();
            await expect(page.getByText(/^The camera opens .+\.$/)).toBeVisible();
            await page.getByRole("button", { name: "Join now" }).click();
            await page.getByLabel("Your name").fill("Robin");
            await page.getByRole("button", { name: "Continue" }).click();
            await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
        },
    );

    test(
        "a draft says so, retries, and moves on by itself once it goes live",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ title: "Cabin weekend" }, false);
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, "Cabin weekend isn't open yet")).toBeVisible();
            await expect(page.getByText("The host is still setting it up.")).toBeVisible();
            await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
            await call("POST", `/v1/events/${event.id}/live`, { token: event.token });
            await expect(sheetTitle(page, "You're invited to shoot Cabin weekend")).toBeVisible({
                timeout: 15_000,
            });
        },
    );

    test(
        "two guests race for the last place and the waiting guest joins after an upgrade",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await makeEvent({ title: "Game night" });
            for (let i = 0; i < 9; i++) await joinByApi(event.code, "Guest " + i);
            const pages = await Promise.all(
                ["Ana", "Ben"].map(async (name) => {
                    const page = await browser.newPage({ permissions: ["camera"] });
                    await page.goto("/j/" + event.code);
                    await page.getByRole("button", { name: "Open camera" }).click();
                    await page.getByLabel("Your name").fill(name);
                    return page;
                }),
            );
            const results = await Promise.all(
                pages.map(async (page) => {
                    const response = page.waitForResponse(
                        (res) =>
                            res.url() === API + "/v1/e/" + event.code + "/join" &&
                            res.request().method() === "POST",
                    );
                    await page.getByRole("button", { name: "Continue" }).click();
                    return { page, response: await response };
                }),
            );
            const winner = results.find((r) => r.response.ok());
            const waiting = results.find((r) => !r.response.ok());
            assert(winner && waiting);
            expect(await waiting.response.json()).toMatchObject({ code: "event-full" });
            const summary = async () =>
                (await call("GET", "/v1/e/" + event.code, { token: event.token })).event;
            await expect(winner.page.getByRole("button", { name: "Take photo" })).toBeVisible();
            await winner.page.reload();
            await expect(winner.page.getByRole("button", { name: "Take photo" })).toBeVisible();
            expect(await summary()).toMatchObject({ guestCount: 10, full: true });
            const { page } = waiting;
            await expect(sheetTitle(page, "Game night is full")).toBeVisible();
            await call("POST", "/v1/billing/dev-claim", {
                token: event.token,
                body: { eventId: event.id, productId: "linger.tier.30" },
            });
            await page.getByRole("button", { name: "Open camera" }).click({ timeout: 15000 });
            await expect(page.getByLabel("Your name")).toHaveValue(
                pages[0] === page ? "Ana" : "Ben",
            );
            await page.getByRole("button", { name: "Continue" }).click();
            await expect(page.getByRole("button", { name: "Take photo" })).toBeVisible();
            expect(await summary()).toMatchObject({ guestCount: 11, guestLimit: 30, full: false });
        },
    );

    test(
        "full: the title says so, and the sheet opens up when the host makes room",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ title: "Game night" });
            const devices: string[] = [];
            for (let i = 0; i < 10; i++) devices.push(await joinByApi(event.code, `Guest ${i}`));
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, "Game night is full")).toBeVisible();
            await expect(page.getByText("Ask the host to make room.")).toBeVisible();
            await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
            await call("POST", "/v1/billing/dev-claim", {
                token: event.token,
                body: { eventId: event.id, productId: "linger.tier.30" },
            });
            await expect(sheetTitle(page, "You're invited to shoot Game night")).toBeVisible({
                timeout: 15_000,
            });
        },
    );

    test(
        "closed event link: someone new can join for an hour after the camera closes",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ title: "Karaoke night" });
            await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
            await page.goto(`/e/${event.code}`);
            await expect(sheetTitle(page, "The camera has closed")).toBeVisible();
            await expect(page.getByText(/^Photos appear .+\.$/)).toBeVisible();
            await page.getByRole("button", { name: "Join now" }).click();
            await page.getByLabel("Your name").fill("Robin");
            await page.getByRole("button", { name: "Continue" }).click();
            await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
            await expect(page.getByText(/Your roll:/)).toBeVisible();
            await page.goto(`/j/${event.code}`);
            await expect(page.getByRole("button", { name: "See the event" })).toBeVisible();
        },
    );

    test(
        "closed event link: the host ends the event during name entry",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ revealMode: "custom", revealIn: 120 * MINUTE });
            await page.goto(`/j/${event.code}`);
            await page.getByRole("button", { name: "Open camera" }).click();
            await page.getByLabel("Your name").fill("Robin");
            await page.evaluate(() => {
                const media = navigator.mediaDevices;
                if (!media) return;
                const capture = media.getUserMedia.bind(media);
                media.getUserMedia = (options) => {
                    sessionStorage.setItem("requestedCamera", "yes");
                    return capture(options);
                };
            });
            await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
            await page.getByRole("button", { name: "Continue" }).click();
            await expect(page.getByText(/Your roll:/)).toBeVisible();
            await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
            expect(await page.evaluate(() => sessionStorage.getItem("requestedCamera"))).toBeNull();
        },
    );

    test(
        "ended and full: the sheet says so, and opens up when the host makes room",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ title: "Karaoke night" });
            for (let i = 0; i < 10; i++) await joinByApi(event.code, `Guest ${i}`);
            await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, "Karaoke night is full")).toBeVisible();
            await expect(page.getByText("Ask the host to make room.")).toBeVisible();
            await call("POST", "/v1/billing/dev-claim", {
                token: event.token,
                body: { eventId: event.id, productId: "linger.tier.30" },
            });
            await expect(sheetTitle(page, "The camera has closed")).toBeVisible({
                timeout: 15_000,
            });
            await expect(page.getByRole("button", { name: "Join now" })).toBeVisible();
        },
    );

    test(
        "ended over an hour ago: someone new is treated as after the reveal",
        { tag: "@webkit" },
        async ({ page }) => {
            await page.goto("/j/JNHSWM");
            await expect(
                sheetTitle(page, "These photos are for the people who were there"),
            ).toBeVisible();
            await expect(
                page.getByRole("button", { name: "I joined on another device" }),
            ).toBeVisible();
        },
    );

    test(
        "revealed, not a member: no name step, and a way back by email",
        { tag: "@webkit" },
        async ({ page }) => {
            await page.goto("/j/EMMADN");
            await expect(
                sheetTitle(page, "These photos are for the people who were there"),
            ).toBeVisible();
            await expect(page.getByRole("button", { name: "See the photos" })).toHaveCount(0);
            await page.getByRole("button", { name: "I joined on another device" }).click();
            await expect(sheetTitle(page, "Find your photos")).toBeVisible();
            await page.getByRole("button", { name: "Back" }).click();
            await expect(
                sheetTitle(page, "These photos are for the people who were there"),
            ).toBeVisible();
        },
    );

    test(
        "an unknown code offers the code entry, prefilled",
        { tag: "@webkit" },
        async ({ page }) => {
            await page.goto("/j/XQXQXQ");
            await expect(sheetTitle(page, "There's no event with that code")).toBeVisible();
            const field = page.getByLabel("Join code").last();
            await expect(field).toHaveValue("XQXQXQ");
            await field.fill("");
            await field.pressSequentially("maya3x");
            await expect(page).toHaveURL(/\/j\/MAYA3X$/);
            await expect(sheetTitle(page, /You're invited to shoot/)).toBeVisible();
        },
    );

    test(
        "pasting a whole link into the code entry joins that event",
        { tag: "@webkit" },
        async ({ page }) => {
            await page.goto("/j/XQXQXQ");
            await expect(sheetTitle(page, "There's no event with that code")).toBeVisible();
            const field = page.getByLabel("Join code").last();
            await field.fill("https://join.lingercam.app/maya3x");
            await expect(page).toHaveURL(/\/j\/MAYA3X$/);
        },
    );

    test(
        "offline with nothing cached: a line and Try again",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent();
            await page.route(`${API}/v1/e/${event.code}`, (route) => route.abort());
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, "This event couldn't be loaded")).toBeVisible();
            await page.unroute(`${API}/v1/e/${event.code}`);
            await page.getByRole("button", { name: "Try again" }).click();
            await expect(sheetTitle(page, /You're invited to shoot/)).toBeVisible();
        },
    );

    test(
        "a returning guest joins under their name, and can change it",
        { tag: "@webkit" },
        async ({ page }) => {
            const first = await makeEvent();
            const second = await makeEvent({ title: "Second night" });
            await joinInBrowser(page, first.code, "Sam");
            await page.goto(`/j/${second.code}`);
            await expect(page.getByRole("button", { name: "Join as Sam" })).toBeVisible();
            await page.getByRole("button", { name: "Not Sam?" }).click();
            await expect(sheetTitle(page, "What should we call you?")).toBeVisible();
            await page.getByRole("button", { name: "Back" }).click();
            await expect(sheetTitle(page, "You're invited to shoot Second night")).toBeVisible();
            await page.getByRole("button", { name: "Join as Sam" }).click();
            await expect(page).toHaveURL(new RegExp(`/e/${second.code}/camera$`));
        },
    );

    test(
        "a sheet left open moves from live to ended to revealed as the clock passes",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({
                title: "Short one",
                endsIn: 12_000,
                revealMode: "custom",
                revealIn: 24_000,
            });
            await joinByApi(event.code, "Someone");
            await joinInBrowser(page, event.code, "Kai");
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, "You're invited to shoot Short one")).toBeVisible();
            await expect(sheetTitle(page, "The camera has closed")).toBeVisible({
                timeout: 20_000,
            });
            await expect(sheetTitle(page, "The photos are ready")).toBeVisible({ timeout: 25_000 });
            await expect(page.getByText(/moments? from \d+ (person|people)\.$/)).toBeVisible();
            await expect(page.getByRole("button", { name: "See the photos" })).toBeVisible();
        },
    );

    test("the camera reuses what the join sheet loaded", async ({ page }) => {
        const event = await makeEvent();
        const reads: string[] = [];
        page.on("request", (req) => {
            if (req.method() === "GET" && req.url().startsWith(`${API}/v1/e/${event.code}`)) {
                reads.push(new URL(req.url()).pathname);
            }
        });
        await joinInBrowser(page, event.code, "Ana");
        await expect(page.getByLabel("5 shots left")).toBeVisible();
        expect(reads.filter((p) => p === `/v1/e/${event.code}`).length).toBeLessThanOrEqual(2);
        expect(reads.filter((p) => p.endsWith("/me"))).toEqual([]);
    });

    test("the worker catches up a missed reveal and the email transfers access once", async ({
        browser,
    }) => {
        if (!process.env.E2E_SPLIT) throw new Error("Run the browser suite with E2E_SPLIT=1");
        const event = await makeEvent({
            title: "After hours",
            endsIn: 6_000,
            revealMode: "at-end",
        });
        const email = `transfer-${crypto.randomUUID()}@example.com`;
        const original = device();
        const jpeg = await readFile("brand/photos/b-cake.jpg");
        await stopWorker();
        try {
            await shoot(event.code, original, "Mia", 1, jpeg);
            await call("POST", `/v1/e/${event.code}/email`, { device: original, body: { email } });
            const pending = await call("GET", `/v1/e/${event.code}/gallery`, { device: original });
            expect(pending.kind).not.toBe("photos");
            expect(JSON.stringify(pending)).not.toContain("X-Amz");
            const current = await call("GET", `/v1/events/${event.id}`, { token: event.token });
            const { settings } = current.event as { settings: { endsAt: string } };
            await stopApi();
            await expect(fetch(API + "/health")).rejects.toThrow();
            await expect.poll(() => Date.now()).toBeGreaterThan(Date.parse(settings.endsAt));
            await startApi();
            expect(
                (await call("GET", `/v1/events/${event.id}`, { token: event.token })).event,
            ).toMatchObject({ state: "live" });
        } finally {
            await startApi();
            await startWorker();
        }
        const message = await mail(email, /the photos are ready$/);
        const match = message.match(/https?:\/\/\S+\?restore=[A-Za-z0-9_-]+/);
        assert(match);
        const link = new URL(match[0]);
        const page = await browser.newPage();
        await page.goto(link.pathname + link.search);
        await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
        const see = page.getByRole("button", { name: "See every moment" });
        const photo = page.getByLabel("Photo by Mia").first();
        await see.click();
        await expect(see).toHaveCount(0);
        await expect(photo).toBeVisible();
        await page.reload();
        await expect(photo).toBeVisible();
        await expect(see).toHaveCount(0);
        expect(await mailCount(email, /the photos are ready$/)).toBe(1);
        const old = await fetch(`${API}/v1/e/${event.code}/me`, {
            headers: { "x-device": original },
        });
        expect(old.status).toBe(403);
        const replay = device();
        const response = await fetch(`${API}/v1/e/${event.code}/restore`, {
            method: "POST",
            headers: { "x-device": replay, "content-type": "application/json" },
            body: JSON.stringify({ device: replay, token: link.searchParams.get("restore") }),
        });
        expect(await response.json()).toMatchObject({ code: "bad-link" });
    });

    test("an email link moves a guest to this browser", { tag: "@webkit" }, async ({ browser }) => {
        const event = await makeEvent({
            title: "Moved",
            endsIn: 6_000,
            revealMode: "custom",
            revealIn: 6_000,
        });
        const email = `moved-${crypto.randomUUID().slice(0, 8)}@example.com`;
        const id = await joinByApi(event.code, "Noor");
        await call("POST", `/v1/e/${event.code}/email`, { device: id, body: { email } });
        await mail(email, /the photos are ready$/);

        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(`/j/${event.code}`);
        await page.getByRole("button", { name: "I joined on another device" }).click();
        await page.getByLabel("Email").fill(email);
        await page.getByRole("button", { name: "Send link" }).click();
        await expect(page.getByText(/a link is on its way/)).toBeVisible();
        const text = await mail(email, /on this device$/);
        const link = /https?:\/\/\S+\?restore=[A-Za-z0-9_-]+/.exec(text)?.[0];
        expect(link).toBeTruthy();
        await page.goto(new URL(link ?? "").pathname + new URL(link ?? "").search);
        await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
        await context.close();
    });
});

test.describe("the camera", () => {
    test("before the start: when it opens, a countdown, and no shutter", async ({ page }) => {
        const event = await makeEvent({ startsIn: 2 * MINUTE + 30_000, endsIn: 60 * MINUTE });
        await page.goto(`/j/${event.code}`);
        await page.getByRole("button", { name: "Join now" }).click();
        await page.getByLabel("Your name").fill("Pat");
        await page.getByRole("button", { name: "Continue" }).click();
        await page.goto(`/e/${event.code}/camera`);
        await expect(page.getByText(/^The camera opens .+\.$/)).toBeVisible();
        await expect(page.getByText(/^Opens in \dm$/)).toBeVisible();
        await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
    });

    test(
        "closing soon, then closed while open, with when the photos appear",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ endsIn: 9 * MINUTE });
            await joinInBrowser(page, event.code, "Lee");
            await expect(page.getByText(/^Closes in (9|10) min$/)).toBeVisible();
            await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
            await expect(
                page.getByText(/^The camera has closed\. Photos appear .+\.$/),
            ).toBeVisible({
                timeout: 60_000,
            });
            await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
        },
    );

    test("the camera stops once it has closed", async ({ page }) => {
        const event = await makeEvent({ endsIn: 15_000 });
        await joinInBrowser(page, event.code, "Noa");
        await expect.poll(() => cameraLive(page)).toBe(true);
        await expect(page.getByText(/^The camera has closed\./)).toBeVisible({ timeout: 20_000 });
        await expect.poll(() => cameraLive(page)).toBe(false);
    });

    test("the end passing with the camera open closes it on time", async ({ page }) => {
        const event = await makeEvent({ endsIn: 15_000 });
        await joinInBrowser(page, event.code, "Ivy");
        await expect(page.getByRole("button", { name: "Take photo" })).toBeEnabled();
        await expect(page.getByText(/^The camera has closed\./)).toBeVisible({ timeout: 20_000 });
        await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
    });

    test("after the reveal the closed camera says the photos are ready", async ({ page }) => {
        const event = await makeEvent({ endsIn: 10_000, revealMode: "at-end" });
        await joinInBrowser(page, event.code, "Oli");
        await expect(page.getByText("The photos are ready")).toBeVisible({ timeout: 20_000 });
        await expect(page.getByRole("button", { name: "See the photos" })).toBeVisible();
    });

    test(
        "the event screen counts the last minute down in seconds",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ endsIn: 50_000 });
            await joinInBrowser(page, event.code, "Ivy");
            await page.goto(`/e/${event.code}`);
            const seconds = page.getByText(/^\d{1,2}s$/);
            await expect(seconds).toBeVisible();
            const first = await seconds.textContent();
            await expect.poll(() => seconds.textContent(), { timeout: 5000 }).not.toBe(first);
        },
    );

    test(
        "the line in place of the camera counts the reveal's last minute in seconds",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await makeEvent({
                endsIn: 30_000,
                revealMode: "custom",
                revealIn: 40_000,
            });
            const viewers = await Promise.all(
                [
                    { locale: "en-GB", timezoneId: "Europe/London" },
                    { locale: "en-US", timezoneId: "America/Vancouver" },
                ].map(async (options, index) => {
                    const page = await browser.newPage({ ...options, permissions: ["camera"] });
                    await joinInBrowser(page, event.code, index ? "Ivy" : "Lis");
                    return page;
                }),
            );
            await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
            const counters = await Promise.all(
                viewers.map(async (page) => {
                    await page.goto(`/e/${event.code}`);
                    const line = page.getByText(/^Reveals in \d{1,2}s$/);
                    await expect(line).toBeVisible();
                    return line;
                }),
            );
            const seconds = async () =>
                Promise.all(
                    counters.map(async (line) =>
                        parseInt((await line.innerText()).replace("Reveals in ", ""), 10),
                    ),
                );
            const first = await seconds();
            expect(Math.max(...first) - Math.min(...first)).toBeLessThanOrEqual(2);
            await expect
                .poll(async () => Math.max(...(await seconds())), { timeout: 5000 })
                .toBeLessThan(Math.min(...first));
            await Promise.all(
                viewers.map(async (page) => {
                    await expect(page.getByText("No photos were taken at this event.")).toBeVisible(
                        { timeout: 55_000 },
                    );
                    await expect(page.getByText(/^Reveals in/)).toHaveCount(0);
                }),
            );
        },
    );

    test(
        "the developing grid renders forty tiles and counts the remaining photos",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ shots: 24 });
            const jpeg = await readFile("brand/photos/b-cake.jpg");
            await Promise.all([
                shoot(event.code, device(), "Ana", 21, jpeg),
                shoot(event.code, device(), "Ben", 20, jpeg),
            ]);
            await joinInBrowser(page, event.code, "Ivy");
            await page.setViewportSize({ width: 430, height: 6500 });
            await page.goto(`/e/${event.code}`);
            await expect(page.getByLabel("41 photos developing")).toBeAttached();
            await expect(page.getByText("Developing", { exact: true })).toHaveCount(40);
            await expect(page.getByText("1 more developing", { exact: true })).toBeVisible();
        },
    );

    test(
        "a right-away event can still invite from the camera and the event",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ revealMode: "right-away" });
            await joinInBrowser(page, event.code, "Jo");
            const showCode = page.getByRole("button", { name: "Show code" });
            await expect(showCode).toBeEnabled();
            await showCode.click();
            await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
            await page.goto(`/e/${event.code}`);
            await showCode.click();
            await expect(page.getByRole("button", { name: "Share link" })).toBeVisible();
        },
    );

    test(
        "a member can share a return link once late joins close",
        { tag: "@webkit" },
        async ({ page }) => {
            await page.addInitScript(() =>
                localStorage.setItem("linger\\device", "seed-jnhswm-guest-1"),
            );
            await page.goto("/e/JNHSWM");
            await expect(page.getByRole("button", { name: "Share", exact: true })).toBeVisible();
            await expect(page.getByRole("button", { name: "Show code" })).toHaveCount(0);
        },
    );

    test(
        "a right-away event with no photos yet asks for the first one",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ revealMode: "right-away" });
            await joinInBrowser(page, event.code, "Ivy");
            await page.goto(`/e/${event.code}`);
            await expect(
                page.getByText("No photos yet. Open the camera to take the first one."),
            ).toBeVisible();
            await expect(page.getByText("No photos were taken at this event.")).toHaveCount(0);
        },
    );

    test.describe("in a 24-hour clock", () => {
        test.use({ locale: "en-GB", timezoneId: "Asia/Tokyo" });

        test("reveal times keep the hour's leading zero", { tag: "@webkit" }, async ({ page }) => {
            const now = new Date();
            // 03:05 in Tokyo (UTC+9) two days out, far enough to be read as a clock time.
            const at = Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth(),
                now.getUTCDate() + 2,
                -6,
                5,
            );
            const event = await makeEvent({
                endsIn: 60 * MINUTE,
                revealMode: "custom",
                revealIn: at - Date.now(),
            });
            await joinInBrowser(page, event.code, "Ivy");
            await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
            await page.goto(`/e/${event.code}`);
            await expect(page.getByText(/^Reveals \w+ at 03:05$/)).toBeVisible({ timeout: 20_000 });
        });
    });

    test("a device clock that is an hour fast still shoots on the server's time", async ({
        page,
    }) => {
        const event = await makeEvent({ endsIn: 30 * MINUTE });
        await page.clock.install({ time: new Date(Date.now() + 60 * MINUTE) });
        await joinInBrowser(page, event.code, "Max");
        await expect(page.getByRole("button", { name: "Take photo" })).toBeEnabled();
        await expect(page.getByText(/^(2\d|30)m left$/)).toBeVisible();
    });

    test("offline: the camera keeps working and says photos will send later", async ({
        page,
        context,
    }) => {
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Uma");
        await expect(page.getByLabel("5 shots left")).toBeVisible();
        await context.setOffline(true);
        await connectionChanged(page);
        await expect(
            page.getByText("You're offline. Your photos will send when you're back online."),
        ).toBeVisible();
        await page.getByRole("button", { name: "Take photo" }).click();
        await expect(page.getByLabel("4 shots left")).toBeVisible();
        await context.setOffline(false);
    });

    test("offline with nothing cached: Try again loads the camera", async ({ page }) => {
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Vic");
        await page.evaluate((code) => {
            for (const key of Object.keys(localStorage)) {
                if (key.endsWith(`summary:${code}`)) localStorage.removeItem(key);
            }
        }, event.code);
        await page.route(`${API}/v1/e/${event.code}`, (route) => route.abort());
        await page.reload();
        await expect(page).toHaveURL(new RegExp(`/e/${event.code}/camera$`));
        await expect(page.getByText("This event couldn't be loaded")).toBeVisible();
        await expect.poll(() => cameraLive(page)).toBe(false);
        await page.unroute(`${API}/v1/e/${event.code}`);
        await page.getByRole("button", { name: "Try again" }).click();
        await expect(page.getByRole("button", { name: "Take photo" })).toBeEnabled();
        await expect.poll(() => cameraLive(page)).toBe(true);
        await expect(page).toHaveURL(new RegExp(`/e/${event.code}/camera$`));
    });

    test("a camera the browser can't start says so and opens on Try again", async ({ page }) => {
        await page.addInitScript(() => {
            const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            Object.assign(window, { cameraBusy: true });
            navigator.mediaDevices.getUserMedia = (constraints) =>
                (window as unknown as { cameraBusy: boolean }).cameraBusy
                    ? Promise.reject(
                          new DOMException("Could not start video source", "NotReadableError"),
                      )
                    : open(constraints);
        });
        const event = await makeEvent();
        await page.goto(`/j/${event.code}`);
        await page.getByRole("button", { name: "Open camera" }).click();
        await page.getByLabel("Your name").fill("Noor");
        await page.getByRole("button", { name: "Continue" }).click();
        await expect(page).toHaveURL(new RegExp(`/e/${event.code}/camera$`));
        await expect(
            page.getByText(
                "LingerCam couldn't start the camera. Close any other app that's using it, then try again.",
            ),
        ).toBeVisible();
        await expect(page.getByText(/blocked the camera|couldn't find a camera/)).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();

        await page.evaluate(() => Object.assign(window, { cameraBusy: false }));
        await page.getByRole("button", { name: "Try again" }).click();
        await expect
            .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth))
            .toBeGreaterThan(0);
        await expect(page.getByRole("button", { name: "Take photo" })).toBeEnabled();
    });

    test("tools: flash cycles and is remembered, a single lens has no zoom pill", async ({
        page,
    }) => {
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Wen");
        await expect(page.getByRole("radio", { name: "Zoom 0.5" })).toHaveCount(0);
        await expect(page.getByRole("radio", { name: "Zoom 1×" })).toHaveCount(0);
        const flash = page.getByRole("button", { name: "Flash" });
        await expect(flash).toBeDisabled();

        await page.addInitScript(() => {
            const capabilities = MediaStreamTrack.prototype.getCapabilities;
            MediaStreamTrack.prototype.getCapabilities = function () {
                return Object.assign(capabilities.call(this), { torch: true });
            };
        });
        await page.reload();
        await expect(flash).toBeEnabled();
        await expect(flash).toHaveAccessibleName("Flash, Auto");
        await flash.click();
        await expect(flash).toHaveAccessibleName("Flash, On");
        await flash.click();
        await expect(flash).toHaveAccessibleName("Flash, Off");
        await page.reload();
        await expect(flash).toBeEnabled();
        await expect(flash).toHaveAccessibleName("Flash, Off");
    });

    test("the last shot survives leaving and reopening the camera", async ({ page }) => {
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Zoe");
        await expect(page.getByRole("button", { name: "See the event" }).last()).toBeVisible();
        await page.getByRole("button", { name: "Take photo" }).click();
        await expect(page.getByLabel("4 shots left")).toBeVisible();
        await page.goto(`/e/${event.code}`);
        await page.goto(`/e/${event.code}/camera`);
        await expect(
            page.getByRole("button", {
                name: /^(Most recent photo\. See the event|See the event\. 1)/,
            }),
        ).toBeVisible();
    });

    test("the screen stays awake, and the camera stops on a hidden tab", async ({ page }) => {
        await page.addInitScript(() => {
            const calls: string[] = [];
            (window as unknown as { wakeCalls: string[] }).wakeCalls = calls;
            Object.defineProperty(navigator, "wakeLock", {
                value: {
                    request: () => {
                        calls.push("request");
                        return Promise.resolve({ release: () => Promise.resolve() });
                    },
                },
            });
        });
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Ari");
        await expect
            .poll(() =>
                page.evaluate(() => (window as unknown as { wakeCalls: string[] }).wakeCalls),
            )
            .toContain("request");

        const live = () => cameraLive(page);
        await expect.poll(live).toBe(true);
        await setHidden(page, true);
        await expect.poll(live).toBe(false);
        await setHidden(page, false);
        await expect.poll(live).toBe(true);
    });

    test(
        "a deleted event says so in the camera and on the join sheet",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent();
            await joinInBrowser(page, event.code, "Bo");
            await expect(page.getByLabel("5 shots left")).toBeVisible();
            await call("DELETE", `/v1/events/${event.id}`, { token: event.token });
            const closed = page.getByRole("heading", {
                name: "This event isn't available any more.",
            });
            await expect(closed).toBeVisible({ timeout: 60_000 });
            await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
            await page.reload();
            await expect(page.getByText("This event isn't available any more.")).toBeVisible();
            await expect(page.getByRole("button", { name: "Back to your events" })).toBeVisible();
            await page.goto(`/j/${event.code}`);
            await expect(sheetTitle(page, "This event isn't available any more.")).toBeVisible();
        },
    );

    test("the event under the camera reads focus only after it renders", async ({ page }) => {
        const warnings: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "warning") warnings.push(message.text());
        });
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Di");
        await page.getByRole("button", { name: "See the event" }).last().click();
        await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
        await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
        expect(warnings.filter((text) => text.includes("isFocused"))).toEqual([]);
    });

    test("a deleted event takes its last shot and counts off this browser", async ({ page }) => {
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Cy");
        await page.getByRole("button", { name: "Take photo" }).click();
        await expect(page.getByLabel("4 shots left")).toBeVisible();
        const kept = () =>
            page.evaluate(
                (code) =>
                    Object.keys(localStorage).filter(
                        (key) =>
                            key.endsWith(`lastShot:${code}`) || key.endsWith(`shotsLeft:${code}`),
                    ),
                event.code,
            );
        await expect.poll(kept).toHaveLength(2);
        await call("DELETE", `/v1/events/${event.id}`, { token: event.token });
        await page.reload();
        await expect(page.getByText("This event isn't available any more.")).toBeVisible();
        await expect.poll(kept).toEqual([]);
        await expect(
            page.getByRole("button", { name: "See the event", exact: true }),
        ).toBeVisible();
        await expect(page.getByLabel(/shots? left/)).toHaveCount(0);
    });

    test("a photo still waiting when the event is deleted is kept for the guest", async ({
        page,
    }) => {
        const event = await makeEvent();
        await joinInBrowser(page, event.code, "Dee");
        await page.route(`${API}/v1/e/${event.code}/shots`, (route) => route.abort());
        await page.getByRole("button", { name: "Take photo" }).click();
        await expect(page.getByLabel("4 shots left")).toBeVisible();
        await call("DELETE", `/v1/events/${event.id}`, { token: event.token });
        await page.unroute(`${API}/v1/e/${event.code}/shots`);
        await page.reload();
        await expect(page.getByText("This event isn't available any more.")).toBeVisible();
        const download = page.getByRole("button", { name: "Download", exact: true });
        await expect(download).toBeVisible();
        await page.goto(`/e/${event.code}`);
        await expect(download).toBeVisible();
        const file = page.waitForEvent("download");
        await download.click();
        const saved = await file;
        expect(await saved.failure()).toBeNull();
        expect((await readFile(await saved.path())).length).toBeGreaterThan(0);
        await expect(download).toHaveCount(0);
        await page.reload();
        await expect(page.getByText("This event isn't available any more.")).toBeVisible();
        await expect(download).toHaveCount(0);
    });
});

const INSTAGRAM_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 410.0.0.30.120 (iPhone17,1; iOS 26_5; en_US; en; scale=3.00; 1206x2622; 812345678)";
const HOME_SCREEN_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const INSTAGRAM_ANDROID =
    "Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A.250605.031; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 Instagram 410.0.0.30.120 Android (36/16; 420dpi; 1080x2424; Google; Pixel 9; tokay; tokay; en_US; 812345678)";

test.describe("in-app browsers", () => {
    const inAppLine = (app: string) =>
        `The camera can't open in this app's browser. Copy the link, then paste it into ${app} to take photos.`;

    test(
        "Instagram's browser tells the guest to open the link in Safari or Chrome",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await makeEvent();
            const link = new RegExp(`/(j/)?${event.code}$`);
            for (const [userAgent, app] of [
                [INSTAGRAM_IPHONE, "Safari"],
                [INSTAGRAM_ANDROID, "Chrome"],
            ] as const) {
                const context = await browser.newContext({ userAgent });
                const member = await joinByApi(event.code, `Guest in ${app}`);
                // An app's web view refuses the camera, as Instagram's does.
                await context.addInitScript(() => {
                    const seen = { cameras: 0, copied: [] as string[] };
                    (window as unknown as { seen: typeof seen }).seen = seen;
                    MediaDevices.prototype.getUserMedia = () => {
                        seen.cameras += 1;
                        return Promise.reject(
                            new DOMException("No camera here.", "NotAllowedError"),
                        );
                    };
                    Object.defineProperty(navigator, "clipboard", {
                        value: {
                            writeText: (text: string) => {
                                seen.copied.push(text);
                                return Promise.resolve();
                            },
                        },
                    });
                });
                const page = await context.newPage();
                const seen = () =>
                    page.evaluate(
                        () =>
                            (window as unknown as { seen: { cameras: number; copied: string[] } })
                                .seen,
                    );

                await page.goto(`/j/${event.code}`);
                await expect(sheetTitle(page, `Open this page in ${app}`)).toBeVisible();
                await expect(page.getByText(inAppLine(app))).toBeVisible();
                await expect(page.getByText(link)).toBeVisible();
                await expect(page.getByRole("button", { name: "Open camera" })).toHaveCount(0);
                await page.getByRole("button", { name: "Copy link" }).click();
                await expect(page.getByRole("button", { name: "Link copied" })).toBeVisible();
                expect(await seen()).toEqual({ cameras: 0, copied: [expect.stringMatching(link)] });

                await page.evaluate((id) => localStorage.setItem("linger\\device", id), member);
                await page.goto(`/e/${event.code}/camera`);
                await expect(page.getByText(inAppLine(app))).toBeVisible();
                await expect(page.getByText(link)).toBeVisible();
                await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
                expect((await seen()).cameras).toBeGreaterThan(0);
                await context.close();
            }
        },
    );

    test(
        "a guest whose app browser does open the camera keeps shooting",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await makeEvent();
            const context = await browser.newContext({
                userAgent: INSTAGRAM_ANDROID,
                permissions: ["camera"],
            });
            const member = await joinByApi(event.code, "Guest with a camera");
            await context.addInitScript((id) => localStorage.setItem("linger\\device", id), member);
            const page = await context.newPage();
            await page.goto(`/e/${event.code}/camera`);
            await expect
                .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth))
                .toBeGreaterThan(0);
            await expect(page.getByRole("button", { name: "Take photo" })).toBeEnabled();
            await expect(page.getByText(inAppLine("Chrome"))).toHaveCount(0);
            await context.close();
        },
    );

    test(
        "a site added to the iPhone Home Screen isn't taken for an app's browser",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await makeEvent();
            const context = await browser.newContext({ userAgent: HOME_SCREEN_IPHONE });
            await context.addInitScript(() =>
                Object.defineProperty(navigator, "standalone", { value: true }),
            );
            const page = await context.newPage();
            await page.goto(`/j/${event.code}`);
            await expect(page.getByRole("button", { name: "Open camera" })).toBeVisible();
            await expect(page.getByText(inAppLine("Safari"))).toHaveCount(0);
            await context.close();
        },
    );

    test(
        "a copy the app's browser refuses says so and leaves the link to copy",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await makeEvent();
            const context = await browser.newContext({ userAgent: INSTAGRAM_ANDROID });
            await context.addInitScript(() => {
                Object.defineProperty(navigator, "clipboard", {
                    value: { writeText: () => Promise.reject(new Error("Refused.")) },
                });
                document.execCommand = () => false;
            });
            const page = await context.newPage();
            await page.goto(`/j/${event.code}`);
            await page.getByRole("button", { name: "Copy link" }).click();
            await expect(
                page.getByText("The link didn't copy. Press and hold it to copy it instead."),
            ).toBeVisible();
            await expect(page.getByRole("button", { name: "Link copied" })).toHaveCount(0);
            await expect(page.getByText(new RegExp(`/(j/)?${event.code}$`))).toBeVisible();
            await context.close();
        },
    );
});

test.describe("the guest home", () => {
    test(
        "events this browser joined are listed, and a deleted one drops out",
        { tag: "@webkit" },
        async ({ page }) => {
            const kept = await makeEvent({ title: "Kept party" });
            const dropped = await makeEvent({ title: "Dropped party", startsIn: 600_000 });
            await joinInBrowser(page, kept.code, "Cy");
            await page.goto("/");
            await expect(page.getByRole("button", { name: /^Kept party\./ })).toBeVisible();
            const home = await page.evaluate(() => performance.timeOrigin);
            await page.getByLabel("Join code").fill(dropped.code);
            await page.getByRole("button", { name: "Join as Cy" }).click();
            await expect(page).toHaveURL(new RegExp(`/e/${dropped.code}$`));
            await page.goBack();
            await expect(page).toHaveURL("/");
            expect(await page.evaluate(() => performance.timeOrigin)).toBe(home);
            await expect(
                page.getByRole("button", { name: /^Kept party\. Camera open$/ }),
            ).toBeVisible();
            await expect(page.getByRole("button", { name: /^Dropped party\./ })).toBeVisible();
            await call("DELETE", `/v1/events/${dropped.id}`, { token: dropped.token });
            await page.reload();
            await expect(page.getByRole("button", { name: /^Kept party\./ })).toBeVisible();
            await expect(page.getByRole("button", { name: /^Dropped party\./ })).toHaveCount(0);
            await page.getByRole("button", { name: /^Kept party\./ }).click();
            await expect(page).toHaveURL(new RegExp(`/e/${kept.code}`));
        },
    );

    test(
        "an event joined right after the list loaded is on it, under its state",
        { tag: "@webkit" },
        async ({ page }) => {
            const now = await makeEvent({ title: "Tonight" });
            const later = await makeEvent({
                title: "Next week",
                startsIn: 2 * 60 * MINUTE,
                endsIn: 6 * 60 * MINUTE,
            });
            await joinInBrowser(page, now.code, "Cy");
            await page.goto("/");
            await expect(page.getByRole("button", { name: /^Tonight\./ })).toBeVisible();
            await page.getByLabel("Join code").fill(later.code);
            await page.getByRole("button", { name: "Join as Cy" }).click();
            await expect(page).toHaveURL(new RegExp(`/e/${later.code}$`));
            await page.goBack();
            await expect(page).toHaveURL(/\/$/);
            await expect(
                page.getByRole("button", { name: /^Next week\. Camera opens/ }),
            ).toBeVisible();
            const lines = await page
                .getByText(/^(Live now|Tonight|Coming up|Next week)$/)
                .allTextContents();
            expect(lines).toEqual(["Live now", "Tonight", "Coming up", "Next week"]);
        },
    );

    test(
        "with no connection the events joined stay listed after a reload",
        { tag: "@webkit" },
        async ({ page }) => {
            const event = await makeEvent({ title: "Cabin weekend" });
            await joinInBrowser(page, event.code, "Cy");
            await page.goto("/");
            const row = page.getByRole("button", { name: /^Cabin weekend\. Camera open$/ });
            await expect(row).toBeVisible();
            await page.evaluate(() => {
                const key = Object.keys(localStorage).find((name) => name.endsWith("cache:joined"));
                if (!key) throw new Error("Missing joined events cache");
                localStorage.setItem(key, "[{}]");
            });
            await page.reload();
            await expect(row).toBeVisible();
            let refused = 0;
            await page.route(`${API}/v1/joined`, (route) => {
                refused += 1;
                return route.abort();
            });
            await page.reload();
            await expect(row).toBeVisible();
            await expect.poll(() => refused).toBeGreaterThan(0);
            await expect(row).toBeVisible();
        },
    );

    test(
        "an event this browser has no place in any more leaves the list",
        { tag: "@webkit" },
        async ({ page }) => {
            const removed = await makeEvent({ title: "Removed party" });
            const moved = await makeEvent({ title: "Moved party" });
            for (const event of [removed, moved]) await joinInBrowser(page, event.code, "Cy");
            const asked = page.waitForRequest(`${API}/v1/joined`);
            await page.goto("/");
            const here = (await asked).headers()["x-device"] ?? "";
            const removedRow = page.getByRole("button", { name: /^Removed party\./ });
            const movedRow = page.getByRole("button", { name: /^Moved party\./ });
            await expect(removedRow).toBeVisible();
            await expect(movedRow).toBeVisible();

            await page.route(`${API}/v1/joined`, (route) => route.abort());
            const me = await call("GET", `/v1/e/${removed.code}/me`, { device: here });
            const { id } = me.guest as { id: string };
            await call("DELETE", `/v1/events/${removed.id}/guests/${id}`, { token: removed.token });
            await removedRow.click();
            await expect(page.getByText("The host removed you from this event.")).toBeVisible();
            await page.goBack();
            await expect(movedRow).toBeVisible();
            await expect(removedRow).toHaveCount(0);
            await page.reload();
            await expect(movedRow).toBeVisible();
            await expect(removedRow).toHaveCount(0);

            const email = `away-${crypto.randomUUID().slice(0, 8)}@example.com`;
            await call("POST", `/v1/e/${moved.code}/email`, { device: here, body: { email } });
            await call("POST", `/v1/e/${moved.code}/restore/send`, { body: { email } });
            const token = /\?restore=([A-Za-z0-9_-]+)/.exec(
                await mail(email, /on this device$/),
            )?.[1];
            await call("POST", `/v1/e/${moved.code}/restore`, {
                body: { token, device: device() },
            });
            await movedRow.click();
            await expect(page).toHaveURL(new RegExp(`/j/${moved.code}$`));
            await page.goBack();
            await expect(page).toHaveURL(/\/$/);
            await expect(movedRow).toHaveCount(0);
        },
    );

    test(
        "a list that couldn't load comes back with the connection",
        { tag: "@webkit" },
        async ({ page, context }) => {
            const event = await makeEvent({ title: "Back online" });
            const refuse = (route: Route) => route.abort();
            await page.route(`${API}/v1/joined`, refuse);
            await joinInBrowser(page, event.code, "Cy");
            const failed = page.waitForEvent(
                "requestfailed",
                (r) => r.url() === `${API}/v1/joined`,
            );
            await page.goto("/");
            await failed;
            const row = page.getByRole("button", { name: /^Back online\./ });
            await expect(row).toHaveCount(0);
            await context.setOffline(true);
            await page.unroute(`${API}/v1/joined`, refuse);
            await context.setOffline(false);
            await expect(row).toBeVisible();
        },
    );

    test(
        "Have a code? takes a typed code to its join sheet",
        { tag: "@webkit" },
        async ({ page }) => {
            await page.goto("/");
            await page.getByLabel("Join code").fill("MAYA3X");
            await expect(page).toHaveURL(/\/j\/MAYA3X$/);
        },
    );
});

function cameraLive(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const stream = document.querySelector("video")?.srcObject as MediaStream | null;
        return stream?.getVideoTracks().some((t) => t.readyState === "live") ?? false;
    });
}

async function setHidden(page: Page, hidden: boolean): Promise<void> {
    await page.evaluate((value) => {
        Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => (value ? "hidden" : "visible"),
        });
        document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
}

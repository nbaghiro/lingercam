import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { call, eventsForFile, API, STORAGE, type Made } from "./testing";
const makeEvent = eventsForFile();
const APP = process.env.E2E_APP_URL ?? "http://localhost:8173";
const liveEvent = (title: string, shots: number) =>
    makeEvent({ title, shots, revealMode: "at-end" });
async function arrived(event: Made): Promise<number> {
    const gallery = await call("GET", `/v1/e/${event.code}/gallery`, { token: event.token });
    return Number(gallery.total);
}

async function openCamera(page: Page, code: string, name: string): Promise<void> {
    await page.goto(`/j/${code}`);
    await page.getByRole("button", { name: "Open camera" }).click();
    await page.getByLabel("Your name").fill(name);
    await page.getByRole("button", { name: "Continue" }).click();
    const allow = page.getByRole("button", { name: "Allow camera" });
    const shutter = page.getByRole("button", { name: "Take photo" });
    await expect(allow.or(shutter)).toBeVisible();
    if (await allow.isVisible()) await allow.click();
    await expect(page).toHaveURL(new RegExp(`/e/${code}/camera$`));
    await expect
        .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth))
        .toBeGreaterThan(0);
}

async function shoot(page: Page, times: number): Promise<void> {
    const shutter = page.getByRole("button", { name: "Take photo" });
    for (let i = 0; i < times; i++) {
        await expect(shutter).toBeEnabled();
        await shutter.click();
    }
}

function storedPhotos(page: Page): Promise<number> {
    return page.evaluate(
        () =>
            new Promise<number>((resolve, reject) => {
                const request = indexedDB.open("linger-uploads", 1);
                request.onupgradeneeded = () => request.result.createObjectStore("photos");
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const counted = request.result
                        .transaction("photos", "readonly")
                        .objectStore("photos")
                        .count();
                    counted.onsuccess = () => {
                        request.result.close();
                        resolve(counted.result);
                    };
                    counted.onerror = () => reject(counted.error);
                };
            }),
    );
}

function clearStoredPhotos(page: Page): Promise<void> {
    return page.evaluate(
        () =>
            new Promise<void>((resolve, reject) => {
                const request = indexedDB.open("linger-uploads", 1);
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const transaction = request.result.transaction("photos", "readwrite");
                    transaction.objectStore("photos").clear();
                    transaction.oncomplete = () => {
                        request.result.close();
                        resolve();
                    };
                };
            }),
    );
}

async function holdReservations(context: BrowserContext, code: string): Promise<string> {
    const pattern = `${API}/v1/e/${code}/shots`;
    await context.route(pattern, (route: Route) =>
        route.request().method() === "POST"
            ? route.abort("internetdisconnected")
            : route.continue(),
    );
    return pattern;
}

function problem(route: Route, status: number, code: string): Promise<void> {
    return route.fulfill({
        status,
        contentType: "application/json",
        headers: { "access-control-allow-origin": APP },
        body: JSON.stringify({ code, message: code }),
    });
}

test("thirty photos taken without signal survive a reload and all upload", async ({ browser }) => {
    const event = await liveEvent("Long table dinner", 30);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Ana");

    const held = await holdReservations(context, event.code);
    await shoot(page, 30);
    await expect(page.getByLabel("No shots left", { exact: true })).toBeVisible();
    await expect.poll(() => storedPhotos(page)).toBe(30);

    const local = await page.evaluate(() =>
        Object.fromEntries(
            Object.keys(localStorage).map((key) => [key, localStorage.getItem(key) ?? ""] as const),
        ),
    );
    for (const [key, value] of Object.entries(local)) {
        if (key.includes("lastShot:")) expect(value.length).toBeLessThan(64_000);
        else expect(value).not.toContain("data:image");
    }

    await page.reload();
    await expect.poll(() => storedPhotos(page)).toBe(30);
    expect(await arrived(event)).toBe(0);

    await context.unroute(held);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => arrived(event), { timeout: 120_000 }).toBe(30);
    await expect.poll(() => storedPhotos(page)).toBe(0);
    await context.close();
});

test("after PUT a reopened tab confirms exactly one shot", async ({ browser }) => {
    const event = await liveEvent("Interrupted", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Rory");
    await page.route("**/v1/shots/*/confirm", (route) => route.abort());
    const confirmed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/confirm"));
    const uploaded = page.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    await shoot(page, 1);
    await uploaded;
    await confirmed;
    await expect.poll(() => storedPhotos(page)).toBe(1);
    const url = page.url();
    await page.close();
    const next = await context.newPage();
    await next.goto(url);
    await expect.poll(() => arrived(event)).toBe(1);
    await expect.poll(() => storedPhotos(next)).toBe(0);
    await expect(next.getByLabel("4 shots left")).toBeVisible();
});

test("camera access can recover after the browser denies it", async ({ page }) => {
    const event = await liveEvent("Camera access", 5);
    await call("POST", `/v1/e/${event.code}/join`, {
        device: event.id,
        body: { name: "Sam", device: event.id },
    });
    await page.addInitScript((id) => localStorage.setItem("linger\\device", id), event.id);
    await page.context().grantPermissions(["local-network-access", "camera"]);
    const path = `/e/${event.code}/camera`;
    await page.route(
        path,
        async (route) => {
            const response = await route.fetch();
            await route.fulfill({
                response,
                headers: { ...response.headers(), "Permissions-Policy": "camera=()" },
            });
        },
        { times: 1 },
    );
    await page.goto(path);
    await expect(page.getByText(/The browser blocked the camera/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
    await page.reload();
    await expect
        .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth))
        .toBeGreaterThan(0);
});

test("reconnecting sends a waiting photo at once instead of at the next retry", async ({
    browser,
}) => {
    const event = await liveEvent("Back porch", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Ben");

    await context.setOffline(true);
    await shoot(page, 1);
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const queue = JSON.parse(localStorage.getItem("linger\\uploads") ?? "[]") as {
                        nextAt: number;
                    }[];
                    return (queue[0]?.nextAt ?? 0) - Date.now();
                }),
            { timeout: 30_000 },
        )
        .toBeGreaterThan(12_000);
    expect(await arrived(event)).toBe(0);

    const back = Date.now();
    await context.setOffline(false);
    await expect.poll(() => arrived(event), { timeout: 10_000 }).toBe(1);
    expect(Date.now() - back).toBeLessThan(10_000);
    await context.close();
});

test("a photo the event refuses for good is kept until the guest downloads it", async ({
    browser,
}) => {
    const event = await liveEvent("Garden party", 5);
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await openCamera(page, event.code, "Cleo");

    await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
    // The HTTP Date used for capture timestamps has one-second precision.
    await page.waitForFunction((ended) => Date.now() > ended + 1000, Date.now());
    const refused = page.waitForResponse(
        (r) => r.url().endsWith("/shots") && r.request().method() === "POST",
    );
    let downloads = 0;
    page.on("download", () => {
        downloads += 1;
    });
    await shoot(page, 1);
    expect(await (await refused).json()).toMatchObject({ code: "not-shooting" });
    await expect.poll(() => storedPhotos(page)).toBe(1);

    await page.goto(`/e/${event.code}`);
    await expect(
        page.getByText("1 photo couldn't be added to the event. Download it to keep it."),
    ).toBeVisible();
    expect(downloads).toBe(0);
    await expect.poll(() => storedPhotos(page)).toBe(1);

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download" }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toMatch(/\.jpg$/);
    expect((await saved.path()).length).toBeGreaterThan(0);
    const kept = page.getByText("1 photo couldn't be added to the event, so it was downloaded.");
    await expect(kept).toBeVisible();
    await expect.poll(() => storedPhotos(page)).toBe(0);
    await kept.click();
    await expect(kept).toBeHidden();
    expect(await arrived(event)).toBe(0);
    await context.close();
});

test("a photo refused as too large is made smaller and sent once more", async ({ browser }) => {
    const event = await liveEvent("Rooftop", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Dev");

    const puts: number[] = [];
    page.on("request", (req) => {
        if (req.url().includes(STORAGE) && req.method() === "PUT") {
            puts.push(req.postDataBuffer()?.length ?? 0);
        }
    });
    let refused = 0;
    await context.route(`${API}/v1/shots/*/confirm`, (route) => {
        if (refused > 0) return route.continue();
        refused += 1;
        return problem(route, 413, "too-large");
    });

    await shoot(page, 1);
    await expect.poll(() => arrived(event), { timeout: 60_000 }).toBe(1);
    expect(refused).toBe(1);
    expect(puts).toHaveLength(2);
    await expect.poll(() => storedPhotos(page)).toBe(0);
    await context.close();
});

test("a queued photo whose file is gone is dropped and reported", async ({ browser }) => {
    const event = await liveEvent("Picnic", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Eli");

    const held = await holdReservations(context, event.code);
    await shoot(page, 1);
    await expect.poll(() => storedPhotos(page)).toBe(1);
    await clearStoredPhotos(page);

    await page.goto(`/e/${event.code}`);
    await context.unroute(held);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByText("1 photo couldn't be read.")).toBeVisible();
    expect(await arrived(event)).toBe(0);
    await context.close();
});

test("photos waiting without signal are counted, then all in for 3 seconds", async ({
    browser,
}) => {
    const event = await liveEvent("Lantern walk", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Fay");

    const held = await holdReservations(context, event.code);
    await shoot(page, 2);
    await expect.poll(() => storedPhotos(page)).toBe(2);
    await page.goto(`/e/${event.code}`);
    await expect(page.getByText("2 photos waiting to upload")).toBeVisible();
    await expect(page.getByText(/when you have signal/)).toHaveCount(0);

    const retry = page.getByRole("button", { name: "Try again", exact: true });
    await expect(retry).toBeVisible();
    await context.unroute(held);
    await retry.click();
    const allIn = page.getByText("All 2 of your photos are in.");
    await expect(allIn).toBeVisible({ timeout: 20_000 });
    const shown = Date.now();
    await expect(allIn).toBeHidden({ timeout: 6_000 });
    expect(Date.now() - shown).toBeGreaterThan(2_000);
    expect(await arrived(event)).toBe(2);
    await context.close();
});

test("a reconnect whose first try fails still sends within seconds", async ({ browser }) => {
    const event = await liveEvent("Harbour lights", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Gus");

    const held = await holdReservations(context, event.code);
    await shoot(page, 1);
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const queue = JSON.parse(localStorage.getItem("linger\\uploads") ?? "[]") as {
                        nextAt: number;
                    }[];
                    return (queue[0]?.nextAt ?? 0) - Date.now();
                }),
            { timeout: 30_000 },
        )
        .toBeGreaterThan(12_000);
    await context.unroute(held);
    let settling = 1;
    await context.route(`${API}/v1/e/${event.code}/shots`, (route) => {
        if (route.request().method() !== "POST" || settling === 0) return route.continue();
        settling -= 1;
        return route.abort("internetdisconnected");
    });

    const back = Date.now();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => arrived(event), { timeout: 10_000 }).toBe(1);
    expect(settling).toBe(0);
    expect(Date.now() - back).toBeLessThan(10_000);
    await context.close();
});

test("a guest removed while a photo waits is told it wasn't added", async ({ browser }) => {
    const event = await liveEvent("Night market", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Hana");

    const held = await holdReservations(context, event.code);
    await shoot(page, 1);
    await expect.poll(() => storedPhotos(page)).toBe(1);
    const device = await page.evaluate(() => localStorage.getItem("linger\\device") ?? "");
    const me = await call("GET", `/v1/e/${event.code}/me`, { device });
    const guestId = (me.guest as { id: string }).id;
    await call("DELETE", `/v1/events/${event.id}/guests/${guestId}`, { token: event.token });

    await page.goto(`/e/${event.code}`);
    await context.unroute(held);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page).toHaveURL(new RegExp(`/j/${event.code}$`));
    await expect(
        page.getByText("1 photo couldn't be added to the event. Download it to keep it."),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Join as Hana" }).click();
    await expect(page.getByText("The host removed you from this event.")).toBeVisible();
    expect(await arrived(event)).toBe(0);
    await context.close();
});

test("a removed guest whose waiting photo can't be read is told on the invite", async ({
    browser,
}) => {
    const event = await liveEvent("Rooftop", 5);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openCamera(page, event.code, "Ivo");

    const held = await holdReservations(context, event.code);
    await shoot(page, 1);
    await expect.poll(() => storedPhotos(page)).toBe(1);
    await clearStoredPhotos(page);
    const device = await page.evaluate(() => localStorage.getItem("linger\\device") ?? "");
    const me = await call("GET", `/v1/e/${event.code}/me`, { device });
    const guestId = (me.guest as { id: string }).id;
    await call("DELETE", `/v1/events/${event.id}/guests/${guestId}`, { token: event.token });

    await page.goto(`/e/${event.code}`);
    await context.unroute(held);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page).toHaveURL(new RegExp(`/j/${event.code}$`));
    const line = page.getByText("1 photo couldn't be read.");
    await expect(line).toBeVisible();
    await line.click();
    await expect(line).toBeHidden();
    expect(await arrived(event)).toBe(0);
    await context.close();
});

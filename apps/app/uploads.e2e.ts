import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import {
    call,
    eventsForFile,
    API,
    STORAGE,
    storageUnavailable,
    signIn,
    until,
    type Made,
} from "./testing";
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

// Every count the camera shows from the next page load on, so a brief wrong one is caught too.
async function recordShotsLeft(target: Page | BrowserContext): Promise<void> {
    await target.addInitScript(() => {
        const seen = new Set<string>();
        Object.assign(window, { seen });
        new MutationObserver(() => {
            for (const element of document.querySelectorAll("[aria-label]")) {
                const label = element.getAttribute("aria-label") ?? "";
                if (/shots? left$/.test(label)) seen.add(label);
            }
        }).observe(document, { subtree: true, childList: true, attributes: true });
    });
}

function shotsLeftSeen(page: Page): Promise<string[]> {
    return page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen]);
}

function problem(route: Route, status: number, code: string): Promise<void> {
    return route.fulfill({
        status,
        contentType: "application/json",
        headers: { "access-control-allow-origin": APP },
        body: JSON.stringify({ code, message: code }),
    });
}

if (process.env.E2E_EXPORT) {
    test(
        "offline camera reload survives a waiting service worker upgrade with unsent originals",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await liveEvent("Update night", 5);
            const context = await browser.newContext({ permissions: ["camera"] });
            const page = await context.newPage();
            await openCamera(page, event.code, "Jules");
            await expect
                .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
                .toBe(APP + "/offline.js");
            await page.evaluate(async () => {
                await navigator.serviceWorker.register("/offline.js?upgrade", {
                    type: "module",
                    scope: "/",
                });
            });
            await expect
                .poll(() =>
                    page.evaluate(
                        async () =>
                            (await navigator.serviceWorker.getRegistration())?.waiting?.scriptURL,
                    ),
                )
                .toBe(APP + "/offline.js?upgrade");
            await context.setOffline(true);
            await shoot(page, 3);
            await expect.poll(() => storedPhotos(page)).toBe(3);
            await page.goto("about:blank");
            await context.setOffline(false);
            await page.goto("/apple-touch-icon.png");
            await expect
                .poll(() =>
                    page.evaluate(
                        async () =>
                            (await navigator.serviceWorker.getRegistration())?.active?.scriptURL,
                    ),
                )
                .toBe(APP + "/offline.js?upgrade");
            await expect
                .poll(() =>
                    page.evaluate(async () =>
                        (await caches.keys()).filter((k) => k.startsWith("lingercam-camera-")),
                    ),
                )
                .toEqual([expect.stringMatching(/^lingercam-camera-next-/)]);
            expect(await storedPhotos(page)).toBe(3);
            await context.setOffline(true);
            await page.goto("/e/" + event.code + "/camera");
            await expect(page.getByLabel("2 shots left", { exact: true })).toBeVisible();
            await context.setOffline(false);
            await expect.poll(() => arrived(event), { timeout: 60_000 }).toBe(3);
            await expect.poll(() => storedPhotos(page)).toBe(0);
        },
    );

    test(
        "offline camera reload preserves five shots and uploads them once on reconnect",
        { tag: "@webkit" },
        async ({ browser }) => {
            const event = await liveEvent("Lake day", 10);
            const context = await browser.newContext({ permissions: ["camera"] });
            const page = await context.newPage();
            await openCamera(page, event.code, "June");
            await expect
                .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
                .toBe(true);
            await context.setOffline(true);
            await shoot(page, 5);
            await expect(page.getByLabel("5 shots left", { exact: true })).toBeVisible();
            await page.reload();
            await expect(page.getByLabel("5 shots left", { exact: true })).toBeVisible();
            await expect(page.getByRole("button", { name: "Take photo" })).toBeEnabled();
            expect(await storedPhotos(page)).toBe(5);
            await context.setOffline(false);
            await expect.poll(() => arrived(event), { timeout: 60_000 }).toBe(5);
            await expect.poll(() => storedPhotos(page)).toBe(0);
            await expect(
                page.getByRole("button", { name: "Most recent photo. See the event" }),
            ).toBeVisible();
            await context.close();
        },
    );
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

test(
    "photos waiting to send survive a reload where IndexedDB refuses Blobs",
    { tag: "@webkit" },
    async ({ browser, browserName }) => {
        const event = await liveEvent("Private tab", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
        // Safari's private browsing refuses a Blob in IndexedDB; WebKit's test contexts already do.
        if (browserName === "chromium") {
            await context.addInitScript(() => {
                const put = IDBObjectStore.prototype.put;
                IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
                    if (value instanceof Blob)
                        throw new DOMException("No Blobs here.", "DataError");
                    return put.call(this, value, key);
                };
            });
        }
        const page = await context.newPage();
        await openCamera(page, event.code, "Pia");

        const held = await holdReservations(context, event.code);
        await shoot(page, 2);
        await expect(page.getByLabel("3 shots left", { exact: true })).toBeVisible();
        expect(await storedPhotos(page)).toBe(2);

        await page.reload();
        await context.unroute(held);
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await expect.poll(() => arrived(event), { timeout: 60_000 }).toBe(2);
        await expect(page.getByText(/couldn't be read/)).toHaveCount(0);
        await context.close();
    },
);

if (process.env.E2E_STORAGE_FAULT === "1") {
    test("a storage outage during PUT keeps the original and the same reservation across relaunch", async ({
        browser,
    }) => {
        const event = await liveEvent("Storage down", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
        const page = await context.newPage();
        const ids = new Set<string>();
        page.on("request", (r) => {
            if (r.method() === "POST" && r.url() === API + "/v1/e/" + event.code + "/shots") {
                const data: unknown = r.postDataJSON();
                assert(
                    data &&
                        typeof data === "object" &&
                        "clientId" in data &&
                        typeof data.clientId === "string",
                );
                ids.add(data.clientId);
            }
        });
        await openCamera(page, event.code, "Lia");
        await storageUnavailable(async () => {
            const failed = page.waitForEvent("requestfailed", {
                predicate: (r) => new URL(r.url()).host === STORAGE && r.method() === "PUT",
                timeout: 20_000,
            });
            await shoot(page, 1);
            await failed;
            expect(await storedPhotos(page)).toBe(1);
            expect(await arrived(event)).toBe(0);
        });
        await page.reload();
        await expect.poll(() => arrived(event), { timeout: 60_000 }).toBe(1);
        await expect.poll(() => storedPhotos(page)).toBe(0);
        await expect(page.getByLabel("4 shots left")).toBeVisible();
        expect(ids.size).toBe(1);
    });
}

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

test(
    "a reload shows the shots left this device counted, not the copy from its first visit",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await liveEvent("Second round", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
        const page = await context.newPage();
        await openCamera(page, event.code, "Lou");
        await shoot(page, 3);
        await expect.poll(() => arrived(event)).toBe(3);
        await expect(page.getByLabel("2 shots left", { exact: true })).toBeVisible();

        let answer = (): void => undefined;
        const answered = new Promise<void>((resolve) => (answer = resolve));
        const me = `${API}/v1/e/${event.code}/me`;
        await page.route(me, async (route) => {
            await answered;
            await route.continue();
        });
        await recordShotsLeft(page);
        const asked = page.waitForRequest(me);
        await page.reload();
        await asked;
        await expect(page.getByLabel("2 shots left", { exact: true })).toBeVisible();
        const replied = page.waitForResponse(me);
        answer();
        await replied;
        await expect(page.getByLabel("2 shots left", { exact: true })).toBeVisible();
        expect(await shotsLeftSeen(page)).toEqual(["2 shots left"]);
        await context.close();
    },
);

test(
    "a new visit sends a waiting photo at once, whatever its last retry said",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await liveEvent("Fresh start", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
        const page = await context.newPage();
        await openCamera(page, event.code, "Kit");
        const held = await holdReservations(context, event.code);
        await shoot(page, 1);
        await expect.poll(() => storedPhotos(page)).toBe(1);
        const url = page.url();
        await page.close();

        await context.unroute(held);
        await context.addInitScript(() => {
            const key = "linger\\uploads";
            const queue = JSON.parse(localStorage.getItem(key) ?? "[]") as { nextAt: number }[];
            const later = Date.now() + 10 * 60_000;
            localStorage.setItem(key, JSON.stringify(queue.map((u) => ({ ...u, nextAt: later }))));
        });
        const next = await context.newPage();
        await next.goto(url);
        await expect.poll(() => arrived(event), { timeout: 20_000 }).toBe(1);
        await expect.poll(() => storedPhotos(next)).toBe(0);
        await context.close();
    },
);

test(
    "a count the server read before a reservation doesn't undo it",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await liveEvent("Crossed replies", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
        const page = await context.newPage();
        await openCamera(page, event.code, "Rae");
        await shoot(page, 2);
        await expect.poll(() => arrived(event)).toBe(2);
        const held = await holdReservations(context, event.code);
        await shoot(page, 1);
        await expect(page.getByLabel("2 shots left", { exact: true })).toBeVisible();
        await expect.poll(() => storedPhotos(page)).toBe(1);
        const url = page.url();
        // Closed rather than reloaded, so its retry can't reach the server first.
        await page.close();
        await context.unroute(held);

        // The next visit's /me is read on the server first, and its reply lands after the
        // reservation's.
        const next = await context.newPage();
        let read = (): void => undefined;
        const wasRead = new Promise<void>((resolve) => (read = resolve));
        let release = (): void => undefined;
        const released = new Promise<void>((resolve) => (release = resolve));
        await next.route(`${API}/v1/e/${event.code}/me`, async (route) => {
            const response = await route.fetch();
            read();
            await released;
            await route.fulfill({ response });
        });
        await next.route(`${API}/v1/e/${event.code}/shots`, async (route) => {
            if (route.request().method() === "POST") await wasRead;
            await route.continue();
        });
        await recordShotsLeft(next);
        await next.goto(url);
        await expect.poll(() => arrived(event)).toBe(3);
        release();
        // The page has taken in the late reply once it keeps its copy, which says 3.
        await expect
            .poll(() =>
                next.evaluate(
                    (key) =>
                        (JSON.parse(localStorage.getItem(key) ?? "{}") as { shotsLeft?: unknown })
                            .shotsLeft,
                    `linger\\cache:me:${event.code}`,
                ),
            )
            .toBe(3);
        await expect(next.getByLabel("2 shots left", { exact: true })).toBeVisible();
        expect(await shotsLeftSeen(next)).toEqual(["2 shots left"]);
        await context.close();
    },
);

test(
    "the camera takes a newer count that the event screen fetched",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await liveEvent("More shots", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
        const page = await context.newPage();
        await openCamera(page, event.code, "Noa");
        await shoot(page, 2);
        await expect.poll(() => arrived(event)).toBe(2);
        await expect(page.getByLabel("3 shots left", { exact: true })).toBeVisible();

        await call("POST", "/v1/billing/dev-claim", {
            token: event.token,
            body: { eventId: event.id, productId: "linger.addon.unlimited" },
        });
        const me = page.waitForResponse(`${API}/v1/e/${event.code}/me`);
        await page.goto(`/e/${event.code}`);
        await me;
        await page.getByRole("button", { name: "Open camera" }).click();
        await expect(page).toHaveURL(new RegExp(`/e/${event.code}/camera$`));
        await expect(page.getByLabel("Unlimited shots", { exact: true })).toBeVisible();
        await context.close();
    },
);

test(
    "a photo whose reservation reply was lost doesn't count twice after a reload",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await liveEvent("Lost reply", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
        const page = await context.newPage();
        await openCamera(page, event.code, "Max");
        const reserve = `${API}/v1/e/${event.code}/shots`;
        await page.route(reserve, async (route) => {
            if (route.request().method() !== "POST") return route.continue();
            await route.fetch();
            await route.abort("internetdisconnected");
        });
        const lost = page.waitForEvent("requestfailed", (r) => r.url() === reserve);
        await shoot(page, 1);
        await lost;
        await expect(page.getByLabel("4 shots left", { exact: true })).toBeVisible();
        const url = page.url();
        await page.close();

        let answer = (): void => undefined;
        const answered = new Promise<void>((resolve) => (answer = resolve));
        await context.route(reserve, async (route) => {
            await answered;
            await route.continue();
        });
        await recordShotsLeft(context);
        const next = await context.newPage();
        const me = next.waitForResponse(`${API}/v1/e/${event.code}/me`);
        await next.goto(url);
        await me;
        await expect(next.getByLabel("4 shots left", { exact: true })).toBeVisible();
        answer();
        await expect.poll(() => arrived(event)).toBe(1);
        await expect(next.getByLabel("4 shots left", { exact: true })).toBeVisible();
        expect(await shotsLeftSeen(next)).toEqual(["4 shots left"]);
        await context.close();
    },
);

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

test(
    "server time rescues a skewed clock but a queued pre-join photo is recoverable after closing",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await makeEvent({
            title: "Bad clock",
            startsIn: -3600000,
            revealMode: "next-morning",
        });
        const context = await browser.newContext({ permissions: ["camera"] });
        const page = await context.newPage();
        await page.clock.install({ time: new Date(Date.now() - 2 * 3600000) });
        await openCamera(page, event.code, "Sam");
        const held = await holdReservations(context, event.code);
        const before = Date.now();
        await shoot(page, 2);
        await expect.poll(() => storedPhotos(page)).toBe(2);
        const captures = await page.evaluate(() => {
            const queue = JSON.parse(localStorage.getItem("linger\\uploads") ?? "[]") as {
                id: string;
                takenAt: string;
            }[];
            return queue.map(({ id, takenAt }) => ({ id, time: Date.parse(takenAt) }));
        });
        expect(captures).toHaveLength(2);
        const [stale, valid] = captures;
        assert(stale && valid && stale.id !== valid.id);
        for (const { time } of captures) {
            expect(time).toBeGreaterThanOrEqual(before - 3000);
            expect(time).toBeLessThanOrEqual(Date.now());
        }
        await page.goto("about:blank");
        await call("POST", "/v1/events/" + event.id + "/end", { token: event.token });
        await context.unroute(held);
        await page.addInitScript(
            ({ id, old }) => {
                const key = "linger\\uploads";
                const queue = JSON.parse(localStorage.getItem(key) ?? "[]") as {
                    id: string;
                    takenAt: string;
                }[];
                const item = queue.find((q) => q.id === id);
                if (!item) throw new Error("Missing queued photo");
                item.takenAt = old;
                localStorage.setItem(key, JSON.stringify(queue));
            },
            { id: stale.id, old: new Date(before - 300000).toISOString() },
        );
        const outcomes: Record<string, number> = {};
        page.on("response", (response) => {
            const request = response.request();
            if (request.method() !== "POST" || request.url() !== held) return;
            const { clientId } = request.postDataJSON() as { clientId: string };
            outcomes[clientId] = response.status();
        });
        await page.goto("/e/" + event.code);
        await expect.poll(() => outcomes).toEqual({ [stale.id]: 409, [valid.id]: 201 });
        await expect(
            page.getByText("1 photo couldn't be added to the event. Download it to keep it."),
        ).toBeVisible();
        await expect.poll(() => arrived(event)).toBe(1);
        await expect.poll(() => storedPhotos(page)).toBe(1);
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "Download", exact: true }).click();
        expect(await (await download).failure()).toBeNull();
        await expect.poll(() => storedPhotos(page)).toBe(0);
        expect(await arrived(event)).toBe(1);
    },
);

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

test(
    "a queued host capture waits for the original account after switching sessions",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await liveEvent("Private roll", 5);
        const other = await signIn();
        const sessionFor = async (token: string) => {
            const { host } = await call("GET", "/v1/me", { token });
            return JSON.stringify({ session: token, host });
        };
        const page = await browser.newPage({
            permissions: ["camera"],
            storageState: {
                cookies: [],
                origins: [
                    {
                        origin: APP,
                        localStorage: [
                            { name: "linger.session", value: await sessionFor(event.token) },
                        ],
                    },
                ],
            },
        });
        const changeHost = async (token: string) =>
            page.evaluate(
                (session) => localStorage.setItem("linger.session", session),
                await sessionFor(token),
            );
        try {
            await page.goto("/e/" + event.code + "/camera");
            await expect(page.getByLabel("5 shots left")).toBeVisible();
            const held = await holdReservations(page.context(), event.code);
            await shoot(page, 2);
            await expect.poll(() => storedPhotos(page)).toBe(2);
            await changeHost(other);
            await page.goto("about:blank");
            await page.context().unroute(held);
            const sends: string[] = [];
            page.on("request", (req) => {
                if (req.method() === "POST" && req.url() === API + "/v1/e/" + event.code + "/shots")
                    sends.push(req.url());
            });
            await page.goto("/j/" + event.code);
            await expect(page.getByRole("button", { name: "Join as Alex" })).toBeVisible();
            await expect(page.getByText(/waiting to upload|couldn't be added/)).toHaveCount(0);
            expect(sends).toEqual([]);
            expect(await arrived(event)).toBe(0);
            expect(await storedPhotos(page)).toBe(2);
            await changeHost(event.token);
            await page.goto("/e/" + event.code + "/camera");
            await expect.poll(() => arrived(event), { timeout: 30_000 }).toBe(2);
            await expect.poll(() => storedPhotos(page)).toBe(0);
            await expect(page.getByLabel("3 shots left")).toBeVisible();
            expect(sends).toHaveLength(2);
            expect(
                (await call("GET", "/v1/e/" + event.code, { token: event.token })).event,
            ).toMatchObject({ guestCount: 0, viewer: { role: "host", shotsTaken: 2 } });
        } finally {
            await call("DELETE", "/v1/me", { token: other });
        }
    },
);

test(
    "deleting a host revokes two guest sessions, purges the object and preserves an unsent original",
    { tag: "@webkit" },
    async ({ browser }) => {
        const other = await liveEvent("Other host", 5);
        const token = await signIn();
        let deleted = false;
        try {
            const event = await makeEvent({ revealMode: "right-away" }, true, token);
            await call("PATCH", "/v1/me", { token, body: { name: "Rowan Lake" } });
            const sent = await browser.newPage({ permissions: ["camera"] });
            const queued = await browser.newPage({ permissions: ["camera"] });
            await sent.goto("/j/" + event.code);
            await expect(sent.getByText("Rowan invited you")).toBeVisible();
            await openCamera(sent, event.code, "Ana");
            await shoot(sent, 1);
            const path = "/v1/e/" + event.code;
            const gallery = await until(
                () => call("GET", path + "/gallery", { token }),
                (g) => g.total === 1,
            );
            const [photo] = gallery.items as { url: string }[];
            assert(photo);
            const { url } = photo;
            expect((await fetch(url)).status).toBe(200);
            await openCamera(queued, event.code, "Bo");
            const held = await holdReservations(queued.context(), event.code);
            await shoot(queued, 1);
            await expect.poll(() => storedPhotos(queued)).toBe(1);
            await call("DELETE", "/v1/me", { token });
            deleted = true;
            await expect(call("GET", "/v1/me", { token })).rejects.toThrow(/returned 401/);
            await queued.context().unroute(held);
            await queued.evaluate(() => window.dispatchEvent(new Event("online")));
            for (const page of [sent, queued]) {
                const device = await page.evaluate(
                    () => localStorage.getItem("linger\\device") ?? "",
                );
                expect(device).toBeTruthy();
                await expect(call("GET", path + "/gallery", { device })).rejects.toThrow(
                    /returned 404/,
                );
                await page.reload();
                await expect(page.getByText("This event isn't available any more.")).toBeVisible();
                await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
            }
            const download = queued.waitForEvent("download");
            await queued
                .getByRole("button", { name: "Download", exact: true })
                .click({ timeout: 20_000 });
            const file = await download;
            expect((await readFile(await file.path())).subarray(0, 3)).toEqual(
                Buffer.from([255, 216, 255]),
            );
            await expect.poll(() => storedPhotos(queued)).toBe(0);
            await expect.poll(async () => (await fetch(url)).status, { timeout: 60000 }).toBe(404);
            expect(await arrived(other)).toBe(0);
        } finally {
            if (!deleted) await call("DELETE", "/v1/me", { token });
        }
    },
);

test(
    "a guest removed while a photo waits is told it wasn't added",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await liveEvent("Night market", 5);
        const context = await browser.newContext({ permissions: ["camera"] });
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
        await expect(page.getByText("The host removed you from this event.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Join as Hana" })).toHaveCount(0);
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "Download", exact: true }).click();
        const saved = await download;
        expect(saved.suggestedFilename()).toMatch(/\.jpg$/);
        expect(await saved.failure()).toBeNull();
        await expect.poll(() => storedPhotos(page)).toBe(0);
        await expect(page.getByText("The host removed you from this event.")).toBeVisible();
        expect(await arrived(event)).toBe(0);
        await context.close();
    },
);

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

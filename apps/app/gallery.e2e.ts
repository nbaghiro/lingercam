import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { photoSaver } from "./src/save.web";
import { unzipSync } from "fflate";
import {
    expect,
    test,
    type Browser,
    type Locator,
    type Page,
    type Download,
} from "@playwright/test";
import {
    call,
    eventsForFile,
    API,
    mail,
    shoot,
    STORAGE,
    storageUnavailable,
    until,
} from "./testing";
const makeEvent = eventsForFile();
const ANA_SHOTS = 31;
const BEN_SHOTS = 3;
const TOTAL = ANA_SHOTS + BEN_SHOTS;

let jpeg: Uint8Array;
let code = "";
let token = "";
const ana = `e2e-ana-${crypto.randomUUID()}`;
const ben = `e2e-ben-${crypto.randomUUID()}`;

test.beforeAll(async ({ browser }) => {
    const painter = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await painter.setContent(
        '<body style="margin:0;background:linear-gradient(135deg,#c97b4a,#2b3a55)"></body>',
    );
    jpeg = new Uint8Array(await painter.screenshot({ type: "jpeg", quality: 85 }));
    await painter.close();

    const event = await makeEvent({
        title: "Gallery night",
        shots: 36,
        revealMode: "at-end",
        look: "natural@1",
    });
    token = event.token;
    code = event.code;
    await shoot(code, ana, "Ana", ANA_SHOTS, jpeg);
    await shoot(code, ben, "Ben", BEN_SHOTS, jpeg);
    await until(
        () => call("GET", `/v1/e/${code}/gallery`, { token }),
        (g) => g.total === TOTAL,
    );
    await call("POST", `/v1/events/${event.id}/end`, { token });
    await until(
        () => call("GET", `/v1/e/${code}/gallery`, { token }),
        (g) => g.kind === "photos" && g.total === TOTAL,
    );
});

async function asGuest(browser: Browser, device: string, userAgent?: string): Promise<Page> {
    const context = await browser.newContext(userAgent ? { userAgent } : {});
    await context.addInitScript(
        ([id, joinCode]) => {
            localStorage.setItem("linger\\device", id);
            localStorage.setItem(`linger\\moment:${joinCode}`, "true");
        },
        [device, code] as const,
    );
    return context.newPage();
}

function photos(page: Page, route: string) {
    return page
        .waitForResponse(
            (r) =>
                r.request().method() === "GET" &&
                r.url().startsWith(`${API}/v1/e/${code}/${route}`) &&
                r.ok(),
            { timeout: 60_000 },
        )
        .then(async (r) => ((await r.json()) as { items: { id: string; url: string }[] }).items);
}

function signedAt(stamp: string): number {
    return Date.parse(
        stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"),
    );
}

function expiryOf(url: string): number {
    const query = new URL(url).searchParams;
    const date = query.get("X-Amz-Date");
    assert(date);
    return signedAt(date) + Number(query.get("X-Amz-Expires")) * 1000;
}

async function holdClockUpdates(page: Page) {
    const { promise, resolve } = Promise.withResolvers<void>();
    for (const url of [`${API}/v1/e/${code}`, `${API}/v1/joined`]) {
        await page.route(url, async (route) => {
            await promise;
            await route.continue();
        });
    }
    return resolve;
}

async function beforeRenewal(page: Page, url: string) {
    const expiry = expiryOf(url);
    const now = await page.evaluate(() => Date.now());
    expect(expiry - now).toBeGreaterThan(11 * 60_000);
    const jump = expiry - now - 11 * 60_000;
    await page.clock.fastForward(jump);
    return jump;
}

function slideImage(page: Page, id: string) {
    return page.locator(`img[src*="/shots/${id}/developed"]`);
}

function slideLeft(page: Page, id: string): Promise<number> {
    return slideImage(page, id).evaluate((image) => image.getBoundingClientRect().left);
}

function opacityOf(target: Locator): Promise<number> {
    return target.evaluate((element) => {
        let opacity = 1;
        for (let el: Element | null = element; el; el = el.parentElement)
            opacity *= Number(getComputedStyle(el).opacity);
        return opacity;
    });
}

/** Which photo is under a point near the right edge, as a person would see it. */
function photoAtRightEdge(page: Page): Promise<string | undefined> {
    return page.evaluate(() => {
        const under = document.elementsFromPoint(window.innerWidth - 12, 200);
        const image = under.find((el): el is HTMLImageElement => el instanceof HTMLImageElement);
        return image && /\/shots\/([^/]+)\//.exec(image.src)?.[1];
    });
}

/** Moves the browser, the API's clock and storage's expiry check on together. */
async function agingServer(page: Page) {
    let aged = 0;
    const requested: string[] = [];
    const refused: string[] = [];
    const later = (stamp: string) =>
        new Date(signedAt(stamp) + aged).toISOString().replace(/[-:]|\.\d{3}/g, "");
    await page.route(`${API}/**`, async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        await route.fulfill({
            response,
            headers: {
                ...response.headers(),
                date: new Date(Date.now() + aged).toUTCString(),
            },
            body: body.replace(
                /X-Amz-Date=(\w+)/g,
                (_, stamp: string) => `X-Amz-Date=${later(stamp)}`,
            ),
        });
    });
    await page.route(
        (url) => url.host === STORAGE,
        (route) => {
            const url = route.request().url();
            requested.push(url);
            if (expiryOf(url) > Date.now() + aged)
                return route.fulfill({ contentType: "image/jpeg", body: Buffer.from(jpeg) });
            refused.push(url);
            return route.fulfill({ status: 403 });
        },
    );
    return {
        requested,
        refused,
        async pass(ms: number) {
            aged += ms;
            await page.clock.fastForward(ms);
        },
    };
}

function galleryRequests(page: Page): string[] {
    const urls: string[] = [];
    page.on("request", (req) => {
        if (req.url().startsWith(`${API}/v1/e/${code}/gallery`)) urls.push(req.url());
    });
    return urls;
}

test("a roll pages from the server and the viewer pages within it", async ({ browser }) => {
    const event = await makeEvent({
        title: "Long roll",
        revealMode: "right-away",
        look: "natural@1",
    });
    await call("POST", "/v1/billing/dev-claim", {
        token: event.token,
        body: { eventId: event.id, productId: "linger.addon.unlimited" },
    });
    await shoot(event.code, ana, "Ana", 61, jpeg);
    await shoot(event.code, ben, "Ben", 1, jpeg);
    const path = `/v1/e/${event.code}/gallery`;
    const gallery = await until(
        () => call("GET", path, { device: ben }),
        (g) => g.total === 62 && g.kind === "photos",
    );
    const match = (gallery.items as { photographer: { id: string; name: string } }[]).find(
        (p) => p.photographer.name === "Ana",
    );
    assert(match);
    const guest = match.photographer.id;
    const page = await asGuest(browser, ben);
    const pages: string[][] = [];
    page.on("response", async (res) => {
        const url = new URL(res.url());
        if (
            url.pathname === path &&
            url.searchParams.get("guest") === guest &&
            res.request().method() === "GET"
        ) {
            const { items } = (await res.json()) as { items: { id: string }[] };
            pages[url.searchParams.has("cursor") ? 1 : 0] = items.map((i) => i.id);
        }
    });
    await page.goto(`/e/${event.code}`);
    await page.getByRole("button", { name: /People/ }).click();
    await page.getByRole("button", { name: /^Ana, / }).click();
    await expect.poll(() => pages[0]?.length).toBe(60);
    await expect(page.getByLabel("Photo by Ben")).toHaveCount(0);
    await page.getByLabel("Photo by Ana").first().click();
    await expect(page.getByText("1 of 61")).toBeVisible();
    for (let i = 2; i <= 61; i++) {
        await page.keyboard.press("ArrowRight");
        await expect(page.getByText(`${i} of 61`, { exact: true })).toBeVisible();
    }
    expect(pages[1]).toHaveLength(1);
    expect(new Set(pages.flat()).size).toBe(61);
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText("60 of 61", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByText("Hide photos from Ana", { exact: true }).click();
    await page.getByText("Hide photos from Ana", { exact: true }).last().click();
    await page.goto(`/e/${event.code}`);
    await expect(page.getByLabel("Photo by Ana")).toHaveCount(0);
    await page.getByLabel("Photo by Ben").first().click();
    await expect(page.getByText("1 of 1", { exact: true })).toBeVisible();
    const refreshed = page.waitForResponse(
        (r) => r.ok() && r.url().includes(`/v1/e/${event.code}/gallery?cursor=`),
    );
    await page.keyboard.press("Escape");
    await refreshed;
    const save = page.getByRole("button", { name: "Save all photos" });
    await expect(save).toBeVisible();
    const stopped = page.waitForRequest(`**/v1/e/${event.code}/gallery`);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(
        `**/v1/e/${event.code}/gallery`,
        async (route) => {
            await hold;
            await route.continue();
        },
        { times: 1 },
    );
    const cursors: string[] = [];
    page.on("request", (request) => {
        if (request.url().includes("/gallery?cursor=")) cursors.push(request.url());
    });
    await save.click();
    try {
        await stopped;
        await page.getByRole("button", { name: "Stop", exact: true }).click();
    } finally {
        release();
    }
    await expect(save).toBeVisible();
    expect(cursors).toHaveLength(0);
    const download = page.waitForEvent("download");
    await save.click();
    expect(Object.keys(unzipSync(await readFile(await (await download).path())))).toHaveLength(1);
});

test(
    "the viewer moves with the arrow keys and closes with Escape",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben);
        await page.goto(`/e/${code}`);
        await page
            .getByLabel(/^Photo by /)
            .first()
            .click();
        await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
        await page.keyboard.press("ArrowRight");
        await expect(page.getByText(`2 of ${TOTAL}`)).toBeVisible();
        await page.keyboard.press("ArrowLeft");
        await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page).toHaveURL(new RegExp(`/e/${code}$`));
    },
);

test(
    "a toast leaves the photographer's name in the viewer clear",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben);
        await page.goto(`/e/${code}`);
        await page
            .getByLabel(/^Photo by /)
            .first()
            .click();
        await page.getByRole("button", { name: "Save", exact: true }).click();
        const toast = await page.getByRole("alert").boundingBox();
        const name = await page.getByRole("button", { name: /'s roll$/ }).boundingBox();
        assert(toast && name);
        expect(toast.y + toast.height).toBeLessThan(name.y);
    },
);

test("signed URLs are renewed before they lapse", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.clock.install();
    const requests = galleryRequests(page);
    const first = photos(page, "gallery");
    await page.goto(`/e/${code}`);
    await page
        .getByLabel(/^Photo by /)
        .first()
        .click();
    await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
    const before = requests.length;

    const [photo] = await first;
    assert(photo);
    const jump = await beforeRenewal(page, photo.url);
    await expect
        .poll(() => page.evaluate(() => Number(localStorage.getItem("linger\\clockOffset"))))
        .toBeLessThan(-jump + 30_000);
    const release = await holdClockUpdates(page);
    await page.clock.fastForward(120_000);
    expect(requests).toHaveLength(before);
    const renewed = photos(page, "gallery");
    await page.clock.fastForward(jump);
    expect((await renewed).map((p) => p.id)).toEqual((await first).map((p) => p.id));
    release();
    expect(requests).toHaveLength(before + 1);
    await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
    await expect
        .poll(() =>
            page.locator("img").evaluateAll((imgs) => {
                const shots = (imgs as HTMLImageElement[]).filter((img) =>
                    img.src.includes("/shots/"),
                );
                const done = shots.filter((img) => img.complete);
                return done.length > 0 && done.every((img) => img.naturalWidth > 0);
            }),
        )
        .toBe(true);
});

test("recap renews the same slides after likes change", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install();
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const picked = await first;
    await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
    assert(picked[0]);
    await beforeRenewal(page, picked[0].url);
    const all = await call("GET", `/v1/e/${code}/gallery`, { device: ana });
    const other = (all.items as { id: string }[]).find(
        (p) => !picked.some((item) => p.id === item.id),
    );
    assert(other);
    await call("POST", `/v1/shots/${other.id}/like`, { device: ana });
    const renewed = photos(page, "highlights?for=recap&ids=");
    await page.clock.fastForward(120000);
    expect((await renewed).map((p) => p.id)).toEqual(picked.map((p) => p.id));
    await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
});

test("a recap paused past its links' expiry still loads the slides it hadn't", async ({
    browser,
}) => {
    const page = await asGuest(browser, ben);
    await page.clock.install();
    const server = await agingServer(page);
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const slides = await first;
    expect(slides).toHaveLength(12);
    const [opening] = slides;
    assert(opening);
    await expect(slideImage(page, opening.id)).toHaveJSProperty("complete", true);

    await page.mouse.move(215, 400);
    await page.mouse.down();
    await expect(page.getByLabel("Paused")).toBeVisible();
    const loaded = (id: string) => server.requested.some((url) => url.includes(`/${id}/developed`));
    const waiting = slides.filter((slide) => !loaded(slide.id));
    expect(waiting.length).toBeGreaterThan(8);

    const renewed = photos(page, "highlights?for=recap&ids=");
    await server.pass(3 * 3_600_000);
    for (const slide of slides)
        expect(expiryOf(slide.url)).toBeLessThan(Date.now() + 3 * 3_600_000);
    expect((await renewed).map((slide) => slide.id)).toEqual(slides.map((slide) => slide.id));
    await expect(page.getByLabel("Paused")).toBeVisible();
    await page.mouse.up();

    for (const slide of slides.slice(1)) {
        await page.mouse.click(390, 400);
        await expect
            .poll(() =>
                slideImage(page, slide.id).evaluateAll((images) =>
                    (images as HTMLImageElement[]).some((image) => image.naturalWidth > 0),
                ),
            )
            .toBe(true);
        await expect.poll(() => photoAtRightEdge(page)).toBe(slide.id);
    }
    expect(waiting.every((slide) => loaded(slide.id))).toBe(true);
    expect(server.refused).toEqual([]);
});

test("a landscape slide pans across the frame without uncovering it", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const [opening, second] = await first;
    assert(opening && second);
    const left = (id: string) => slideLeft(page, id);
    await expect.poll(() => photoAtRightEdge(page)).toBe(opening.id);
    const from = await left(opening.id);
    // The photo is wider than two screens, so a slide that moves as one box is gone by now.
    await expect.poll(() => left(opening.id)).toBeLessThan(from - 500);
    expect(await photoAtRightEdge(page)).toBe(opening.id);

    const reached = await left(opening.id);
    await page.mouse.click(390, 400);
    await expect.poll(() => photoAtRightEdge(page)).toBe(second.id);
    expect(await left(opening.id)).toBeLessThanOrEqual(reached);
});

test("going back in the recap draws each photo once", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const [opening, second, third] = await first;
    assert(opening && second && third);
    await expect(slideImage(page, opening.id)).toHaveCount(1);
    await page.mouse.click(390, 400);
    await expect(slideImage(page, third.id)).toHaveCount(1);
    await page.mouse.click(40, 400);
    await expect(slideImage(page, third.id)).toHaveCount(0);
    await expect(slideImage(page, second.id)).toHaveCount(1);
    await expect(slideImage(page, opening.id)).toHaveCount(1);
    await page.mouse.click(390, 400);
    await expect(slideImage(page, third.id)).toHaveCount(1);
});

test("slides hidden while the recap is open give way to the next one", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.clock.install();
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const slides = await first;
    const [opening, second, third, fourth] = slides;
    assert(opening && second && third && fourth);
    await expect(slideImage(page, opening.id)).toHaveCount(1);
    for (let i = 0; i < 2; i++) await page.mouse.click(390, 400);
    await expect(slideImage(page, fourth.id)).toHaveCount(1);
    await expect.poll(() => slideLeft(page, third.id)).toBeLessThan(-300);
    await page.mouse.down();
    await expect(page.getByLabel("Paused")).toBeVisible();
    await beforeRenewal(page, opening.url);
    const hide = async (hidden: boolean) => {
        for (const { id } of [second, third]) {
            await call("POST", `/v1/shots/${id}/hide`, { token, body: { hidden } });
        }
    };
    await hide(true);
    try {
        const renewed = photos(page, "highlights?for=recap&ids=");
        await page.clock.fastForward(120_000);
        expect(await renewed).toHaveLength(slides.length - 2);
        await expect(slideImage(page, third.id)).toHaveCount(0);
        await expect.poll(() => photoAtRightEdge(page)).toBe(fourth.id);
        // It plays from its own beginning, not from where the hidden one had got to.
        await expect.poll(() => slideLeft(page, fourth.id)).toBeGreaterThan(-20);
    } finally {
        await hide(false);
    }
});

test("a slide waits for its photo without showing the one before it", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.clock.install();
    const slow = new Set<string>();
    let release!: () => void;
    const arrived = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(/\/shots\/.*developed/, async (route) => {
        const id = /\/shots\/([^/]+)\//.exec(route.request().url())?.[1];
        if (id && slow.has(id)) await arrived;
        await route.continue();
    });
    await page.route(`${API}/v1/e/${code}/highlights?**`, async (route) => {
        const response = await route.fetch();
        const { items } = (await response.json()) as { items: { id: string }[] };
        if (items[1]) slow.add(items[1].id);
        await route.fulfill({ response });
    });
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const [opening, second, third, fourth] = await first;
    assert(opening && second && third && fourth);
    await expect(slideImage(page, opening.id)).toHaveJSProperty("complete", true);
    try {
        await page.mouse.click(390, 400);
        await expect.poll(() => opacityOf(slideImage(page, second.id).first())).toBe(1);
        await page.clock.fastForward(20_000);
        await expect(slideImage(page, third.id)).toHaveCount(1);
        await expect(slideImage(page, fourth.id)).toHaveCount(0);
    } finally {
        release();
    }
    await expect.poll(() => slideLeft(page, second.id)).toBeLessThan(-100);
    await expect(slideImage(page, fourth.id)).toHaveCount(1);
});

test(
    "leaving the recap opens the event, from there or from its own link",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben);
        const watch = page.getByRole("button", { name: "Watch the recap" });
        const skip = async () => {
            await expect(page.getByRole("button", { name: "Save photo" })).toBeVisible();
            for (let i = 0; i < 12; i++) await page.mouse.click(390, 400);
            await page.getByRole("button", { name: "See every moment" }).click();
        };
        await page.goto(`/e/${code}/recap`);
        await skip();
        await expect(watch).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/e/${code}$`));
        await watch.click();
        await page.getByRole("button", { name: "Close" }).click();
        await expect(watch).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/e/${code}$`));
        await watch.click();
        await expect(page).toHaveURL(new RegExp(`/e/${code}/recap$`));
        await page.goBack();
        await expect(page).toHaveURL(new RegExp(`/e/${code}$`));
        await expect(watch).toBeVisible();
    },
);

/** Lets one photo at a time fail, or wait until it's released. */
async function troublePhotos(page: Page) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
        release = resolve;
    });
    const trouble = { id: "", mode: "fail" as "fail" | "hold" | "ok", failures: 0, release };
    await page.route(/\/shots\/.*developed/, async (route) => {
        if (!route.request().url().includes(`/shots/${trouble.id}/`)) return route.continue();
        if (trouble.mode === "fail") {
            trouble.failures += 1;
            return route.abort();
        }
        if (trouble.mode === "hold") await released;
        return route.continue();
    });
    return trouble;
}

function drawn(page: Page, id: string): Promise<boolean> {
    return slideImage(page, id).evaluateAll((images) =>
        (images as HTMLImageElement[]).some((image) => image.naturalWidth > 0),
    );
}

test("a recap photo that failed is tried again each time its slide comes up", async ({
    browser,
}) => {
    const page = await asGuest(browser, ben);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const trouble = await troublePhotos(page);
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const [opening, second, third, fourth] = await first;
    assert(opening && second && third && fourth);
    await expect.poll(() => drawn(page, second.id)).toBe(true);
    trouble.id = third.id;
    await page.mouse.click(390, 400);
    await expect.poll(() => trouble.failures).toBe(1);
    await page.mouse.click(390, 400);
    await expect.poll(() => trouble.failures).toBe(2);
    await page.mouse.click(390, 400);
    await expect.poll(() => photoAtRightEdge(page)).toBe(fourth.id);
    trouble.mode = "ok";
    await page.mouse.click(40, 400);
    await expect.poll(() => drawn(page, third.id)).toBe(true);
});

test("Watch again waits for a photo that failed the first time", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.clock.install();
    const trouble = await troublePhotos(page);
    await page.route(`${API}/v1/e/${code}/highlights?**`, async (route) => {
        const response = await route.fetch();
        const { items } = (await response.json()) as { items: { id: string }[] };
        trouble.id = items[1]?.id ?? "";
        await route.fulfill({ response });
    });
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const slides = await first;
    const [opening, second, third, fourth] = slides;
    assert(opening && second && third && fourth);
    await expect.poll(() => drawn(page, opening.id)).toBe(true);
    for (let i = 0; i < slides.length; i++) await page.mouse.click(390, 400);
    expect(trouble.failures).toBeGreaterThan(0);
    trouble.mode = "hold";
    try {
        await page.getByRole("button", { name: "Watch again" }).click();
        await page.mouse.click(390, 400);
        await expect(slideImage(page, third.id)).toHaveCount(1);
        await page.clock.runFor(8000);
        await expect(slideImage(page, fourth.id)).toHaveCount(0);
    } finally {
        trouble.release();
    }
    await expect.poll(() => drawn(page, second.id)).toBe(true);
});

test("the recap's title doesn't come back when another slide is hidden", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install();
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const slides = await first;
    const [opening, , , fourth] = slides;
    assert(opening && fourth);
    const title = page.getByText(/The whole night in \d+ seconds/);
    await expect(title).toBeVisible();
    await page.clock.runFor(5000);
    await expect.poll(() => opacityOf(title)).toBe(0);
    await beforeRenewal(page, opening.url);
    const hide = (hidden: boolean) =>
        call("POST", `/v1/shots/${fourth.id}/hide`, { token, body: { hidden } });
    await hide(true);
    try {
        const renewed = photos(page, "highlights?for=recap&ids=");
        await page.clock.fastForward(120_000);
        expect(await renewed).toHaveLength(slides.length - 1);
        await expect(page.getByText("The whole night in 55 seconds")).toHaveCount(1);
        await page.clock.runFor(500);
        expect(await opacityOf(title)).toBe(0);
    } finally {
        await hide(false);
    }
});

test("the recap's title stays up for three seconds with Reduce Motion on", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install();
    await page.goto(`/e/${code}/recap`);
    const title = page.getByText(/The whole night in \d+ seconds/);
    await expect(title).toBeVisible();
    await page.clock.runFor(1500);
    expect(await opacityOf(title)).toBe(1);
    await page.clock.runFor(4000);
    await expect.poll(() => opacityOf(title)).toBe(0);
});

interface WakeLocks {
    held: Set<object>;
    requests: () => number;
    grant: () => void;
}

/** Stands in for the browser's wake lock. A slow one grants each request when told to. */
async function wakeLocks(page: Page, slow = false) {
    await page.addInitScript((slow) => {
        const held = new Set<object>();
        const asked: (() => void)[] = [];
        const grant = () => {
            for (const give of asked.splice(0)) give();
        };
        Object.assign(window, { held, grant, requests: () => asked.length });
        Object.defineProperty(navigator, "wakeLock", {
            value: {
                request: () =>
                    new Promise((resolve) => {
                        asked.push(() => {
                            const lock = {
                                addEventListener: () => undefined,
                                release: () => Promise.resolve(held.delete(lock)),
                            };
                            held.add(lock);
                            resolve(lock);
                        });
                        if (!slow) grant();
                    }),
            },
        });
    }, slow);
    return {
        awake: () => page.evaluate(() => (window as unknown as WakeLocks).held.size > 0),
        grant: () => page.evaluate(() => (window as unknown as WakeLocks).grant()),
    };
}

test("a direct camera link returns to the event and releases a delayed wake lock", async ({
    browser,
}) => {
    const event = await makeEvent({ title: "Camera link" });
    await shoot(event.code, ben, "Ben", 0, jpeg);
    const page = await asGuest(browser, ben);
    const { awake, grant } = await wakeLocks(page, true);
    await page.goto(`/e/${event.code}/camera`);
    await expect(page.getByRole("button", { name: "Take photo" })).toBeVisible();
    await expect
        .poll(() => page.evaluate(() => (window as unknown as WakeLocks).requests()))
        .toBeGreaterThan(0);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/e/${event.code}$`));
    await grant();
    await expect.poll(awake).toBe(false);
});

test(
    "a direct photo link returns to the event with reduced motion",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(`/e/${code}`);
        await page
            .getByLabel(/^Photo by /)
            .first()
            .click();
        await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
        await page.reload();
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/e/${code}$`));
        await expect(page.getByLabel(/^Photo by /).first()).toBeVisible();
    },
);

test("a wake lock granted after the recap was paused and closed is let go", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    const { awake, grant } = await wakeLocks(page, true);
    await page.goto(`/e/${code}/recap`);
    await expect(page.getByRole("button", { name: "Save photo" })).toBeVisible();
    await page.mouse.move(215, 400);
    await page.mouse.down();
    await expect(page.getByLabel("Paused")).toBeVisible();
    await page.mouse.up();
    await expect(page.getByLabel("Paused")).toHaveCount(0);
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("button", { name: "Watch the recap" })).toBeVisible();
    await grant();
    await expect.poll(awake).toBe(false);
});

test("the recap moves once Reduce Motion is turned off while it's open", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const [, second] = await first;
    assert(second);
    await expect.poll(() => drawn(page, second.id)).toBe(true);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.mouse.click(390, 400);
    // Partway across, where a pan that skips to its end never is.
    await expect.poll(() => slideLeft(page, second.id), { intervals: [100] }).toBeLessThan(-50);
    expect(await slideLeft(page, second.id)).toBeGreaterThan(-600);
});

test("the screen stays awake only while the recap plays", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    const { awake } = await wakeLocks(page);
    const trouble = await troublePhotos(page);
    const first = photos(page, "highlights?for=recap");
    await page.goto(`/e/${code}/recap`);
    const [, , third, fourth] = await first;
    assert(third && fourth);
    trouble.id = third.id;
    await expect.poll(awake).toBe(true);
    await page.mouse.move(215, 400);
    await page.mouse.down();
    await expect(page.getByLabel("Paused")).toBeVisible();
    await expect.poll(awake).toBe(false);
    await page.mouse.up();
    await expect.poll(awake).toBe(true);
    // A slide that's still waiting for its photo counts as playing.
    trouble.mode = "hold";
    try {
        await page.mouse.click(390, 400);
        await expect(slideImage(page, third.id)).toHaveCount(1);
        await page.mouse.click(390, 400);
        await expect(slideImage(page, fourth.id)).toHaveCount(1);
        expect(await drawn(page, third.id)).toBe(false);
        expect(await awake()).toBe(true);
    } finally {
        trouble.release();
    }
    for (let i = 0; i < 10; i++) await page.mouse.click(390, 400);
    await expect(page.getByRole("button", { name: "Watch again" })).toBeVisible();
    await expect.poll(awake).toBe(false);
});

test("the recap plays a fixed set, ends on a card and shares the photo", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.addInitScript(() => {
        const shared: { name: string; type: string }[] = [];
        Object.assign(window, { shared });
        Object.assign(navigator, {
            canShare: () => true,
            share: async (data: { files?: File[] }) => {
                for (const file of data.files ?? [])
                    shared.push({ name: file.name, type: file.type });
            },
        });
    });
    const highlights: string[] = [];
    page.on("request", (req) => {
        if (req.url().includes(`/v1/e/${code}/highlights`)) highlights.push(req.url());
    });
    await page.goto(`/e/${code}/recap`);
    await expect(page.getByText("Gallery night").filter({ visible: true })).toBeVisible();
    expect(highlights).toHaveLength(1);
    expect(highlights[0]).toContain("for=recap");

    const gallery = await call("GET", `/v1/e/${code}/gallery`, { device: ana });
    const last = (gallery.items as { id: string }[]).at(-1);
    if (last) await call("POST", `/v1/shots/${last.id}/like`, { device: ana });

    await page.getByRole("button", { name: "Share" }).click();
    await expect
        .poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared))
        .toEqual([{ name: "linger.jpg", type: "image/jpeg" }]);

    const box = page.viewportSize() ?? { width: 430, height: 932 };
    for (let i = 0; i < 12; i++) await page.mouse.click(box.width - 40, box.height / 2);
    await expect(page.getByRole("button", { name: "Watch again" })).toBeVisible();
    await expect(page.getByRole("button", { name: "See every moment" })).toBeVisible();
    expect(highlights).toHaveLength(1);

    await page.getByRole("button", { name: "Watch again" }).click();
    await expect(page.getByText(/The whole night in \d+ seconds/)).toBeVisible();
});

test("stopping Save all finishes the current file and a fresh run can complete", async ({
    browser,
}) => {
    const page = await asGuest(browser, ben);
    await page.goto(`/e/${code}`);
    const save = page.getByRole("button", { name: "Save all photos" });
    await expect(save).toBeVisible();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
        release = resolve;
    });
    let held = false;
    const downloads: Download[] = [];
    page.on("download", (file) => downloads.push(file));
    await page.route(/\/shots\/.*developed.*\.jpg/, async (route) => {
        if (!held && route.request().resourceType() === "fetch") {
            held = true;
            await pending;
        }
        await route.continue();
    });
    try {
        await save.click();
        await expect.poll(() => held).toBe(true);
        await page.getByRole("button", { name: "Stop", exact: true }).click();
    } finally {
        release();
    }
    await expect(page.getByText("1 photo downloaded.", { exact: true })).toBeVisible();
    await expect.poll(() => downloads.length).toBe(1);
    await save.click();
    await expect(page.getByText(`${TOTAL} photos downloaded`, { exact: false })).toBeVisible();
    await expect.poll(() => downloads.length).toBe(2);
    for (const [index, download] of downloads.entries()) {
        expect(download.suggestedFilename()).toMatch(/\.zip$/);
        const files = Object.values(unzipSync(await readFile(await download.path())));
        expect(files).toHaveLength(index === 0 ? 1 : TOTAL);
        for (const file of files) expect([...file.slice(0, 2)]).toEqual([255, 216]);
    }
});

test("Download all carries on past a failure and says how many were saved", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    let failed = false;
    await page.route(/\/shots\/.*\.jpg/, async (route) => {
        if (!failed && route.request().url().includes("developed")) {
            failed = true;
            await route.fulfill({ status: 500, body: "" });
            return;
        }
        await route.continue();
    });
    await page.goto(`/e/${code}`);
    await page.getByRole("button", { name: "Save all photos" }).click();
    await expect(
        page.getByText(`${TOTAL - 1} of ${TOTAL} saved. 1 couldn't be saved.`, { exact: false }),
    ).toBeVisible({ timeout: 120_000 });
});

test("phone browsers are told to save from the viewer", async ({ browser }) => {
    const page = await asGuest(browser, ben, IPHONE);
    await page.goto(`/e/${code}`);
    await page.getByRole("button", { name: "Save all photos" }).click();
    await expect(page.getByText("Save photos one at a time from the viewer.")).toBeVisible();
});

const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/** A share sheet that, like Safari's, opens only within a moment of the tap. */
async function asIPhone(browser: Browser): Promise<Page> {
    const page = await asGuest(browser, ben, IPHONE);
    await page.addInitScript(() => {
        const shares: string[] = [];
        let tapped = -Infinity;
        addEventListener("click", () => (tapped = performance.now()), true);
        Object.assign(window, { shares });
        Object.assign(navigator, {
            canShare: () => true,
            share: async (data: { files?: File[] }) => {
                if (performance.now() - tapped > 1000)
                    throw new DOMException("No longer in the tap", "NotAllowedError");
                for (const file of data.files ?? []) shares.push(`${file.name} ${file.size > 0}`);
            },
        });
    });
    return page;
}

const sharesOf = (page: Page) =>
    page.evaluate(() => (window as unknown as { shares: string[] }).shares);

/** Slows or refuses the photo files the page downloads, leaving the ones it draws alone. */
async function onDownload(page: Page, act: (n: number) => Promise<"refuse" | undefined>) {
    let n = 0;
    await page.route(/\/shots\/.*developed.*\.jpg/, async (route) => {
        if (route.request().resourceType() === "fetch" && (await act(++n)) === "refuse")
            await route.fulfill({ status: 500, body: "" });
        else await route.continue();
    });
}

test(
    "on an iPhone, sharing is how a photo is saved and starts with the tap",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asIPhone(browser);
        let release!: () => void;
        const slow = new Promise<void>((resolve) => {
            release = resolve;
        });
        await onDownload(page, async () => {
            await slow;
            return undefined;
        });
        await page.goto(`/e/${code}`);
        await page
            .getByLabel(/^Photo by /)
            .first()
            .click();
        const share = page.getByRole("button", { name: "Save or share" });
        await expect(share).toBeDisabled();
        await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
        release();
        await expect(share).toBeEnabled();
        await share.click();
        await expect.poll(() => sharesOf(page)).toEqual(["linger.jpg true"]);
        await expect(page.getByRole("alert")).toHaveCount(0);
    },
);

test(
    "in the recap on an iPhone, sharing waits for the photo",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asIPhone(browser);
        await page.emulateMedia({ reducedMotion: "reduce" });
        let release!: () => void;
        const slow = new Promise<void>((resolve) => {
            release = resolve;
        });
        await onDownload(page, async () => {
            await slow;
            return undefined;
        });
        await page.goto(`/e/${code}/recap`);
        const share = page.getByRole("button", { name: "Save or share" });
        await expect(share).toBeDisabled();
        release();
        await expect(share).toBeEnabled();
        await share.click();
        await expect.poll(() => sharesOf(page)).toEqual(["linger.jpg true"]);
        await expect(page.getByRole("alert")).toHaveCount(0);
    },
);

test("on an iPhone, photos swiped past stop downloading", async ({ browser }) => {
    const page = await asIPhone(browser);
    let running = 0;
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
        release = resolve;
    });
    page.on("requestfailed", (request) => {
        if (request.resourceType() === "fetch" && request.url().includes("developed")) running -= 1;
    });
    await onDownload(page, async () => {
        running += 1;
        await slow;
        return undefined;
    });
    await page.goto(`/e/${code}`);
    await page
        .getByLabel(/^Photo by /)
        .first()
        .click();
    await expect.poll(() => running).toBe(1);
    for (let i = 2; i <= 5; i++) {
        await page.keyboard.press("ArrowRight");
        await expect(page.getByText(`${i} of ${TOTAL}`)).toBeVisible();
    }
    await expect.poll(() => running).toBe(1);
    release();
    await page.getByRole("button", { name: "Save or share" }).click();
    await expect.poll(() => sharesOf(page)).toEqual(["linger.jpg true"]);
});

test("on an iPhone, coming back to a photo waits for it again before sharing", async ({
    browser,
}) => {
    const page = await asIPhone(browser);
    let asked = 0;
    await onDownload(page, async (n) => {
        asked = n;
        if (n > 1) await new Promise((resolve) => setTimeout(resolve, 1500));
        return undefined;
    });
    await page.goto(`/e/${code}`);
    await page
        .getByLabel(/^Photo by /)
        .first()
        .click();
    const share = page.getByRole("button", { name: "Save or share" });
    await expect(share).toBeEnabled();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => asked).toBe(2);
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
    await share.click();
    await expect.poll(() => sharesOf(page)).toEqual(["linger.jpg true"]);
    await expect(page.getByRole("alert")).toHaveCount(0);
});

test("on an iPhone, the recap stays on a slow photo until it can be shared", async ({
    browser,
}) => {
    const page = await asIPhone(browser);
    await onDownload(page, async (n) => {
        if (n === 1) await new Promise((resolve) => setTimeout(resolve, 6000));
        return undefined;
    });
    await page.goto(`/e/${code}/recap`);
    await page.getByRole("button", { name: "Save or share" }).click();
    await expect.poll(() => sharesOf(page)).toEqual(["linger.jpg true"]);
    await expect(page.getByText(/^The whole night in/)).toBeAttached();
});

test("the recap waits on the selected photo while the share sheet is open", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.clock.install();
    await page.addInitScript(() => {
        Object.assign(navigator, {
            canShare: () => true,
            share: () =>
                new Promise<void>((resolve) => {
                    document.body.dataset.sharing = "yes";
                    window.addEventListener("finish-share", () => resolve(), { once: true });
                }),
        });
    });
    await page.goto(`/e/${code}/recap`);
    const title = page.getByText(/^The whole night in/);
    const share = page.getByRole("button", { name: "Share", exact: true });
    await share.click();
    await expect(page.locator("body")).toHaveAttribute("data-sharing", "yes");
    await page.clock.fastForward(7000);
    await expect(title).toBeAttached();
    await page.evaluate(() => window.dispatchEvent(new Event("finish-share")));
    await expect(share).toBeEnabled();
    await page.clock.fastForward(7000);
    await expect(title).toHaveCount(0);
});

test("a photo that couldn't be shared says so, and the next tap shares it", async ({ browser }) => {
    const page = await asIPhone(browser);
    await onDownload(page, async (n) => {
        if (n <= 2) return "refuse";
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return undefined;
    });
    await page.goto(`/e/${code}`);
    await page
        .getByLabel(/^Photo by /)
        .first()
        .click();
    const share = page.getByRole("button", { name: "Save or share" });
    const failed = page.getByText("The photo couldn't be shared. Please try again.");
    await share.click();
    await expect(failed).toBeVisible();
    await expect(failed).toBeHidden();
    // The photo arrives this time, but too late for the tap that asked for it.
    await share.click();
    await expect(failed).toBeVisible();
    expect(await sharesOf(page)).toEqual([]);
    await share.click();
    await expect.poll(() => sharesOf(page)).toEqual(["linger.jpg true"]);
});

test(
    "an iPhone without a working share API can still download the photo",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben, IPHONE);
        await page.addInitScript(() => {
            Object.defineProperty(navigator, "canShare", { value: () => true });
            Object.defineProperty(navigator, "share", { value: undefined });
        });
        await page.goto(`/e/${code}`);
        await page
            .getByLabel(/^Photo by /)
            .first()
            .click();
        await expect(page.getByRole("button", { name: "Save or share" })).toHaveCount(0);
        const pending = page.waitForEvent("download");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        const download = await pending;
        expect(download.suggestedFilename()).toMatch(/^linger-\d+\.jpg$/);
        expect((await readFile(await download.path())).length).toBeGreaterThan(0);
    },
);

test("a browser says a photo was downloaded, and Save all still says its size once", async ({
    browser,
}) => {
    const page = await asGuest(browser, ben);
    await page.goto(`/e/${code}`);
    await page
        .getByLabel(/^Photo by /)
        .first()
        .click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/^linger-\d+\.jpg$/);
    await expect(page.getByRole("alert")).toHaveText("Photo downloaded");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Save all photos" }).click();
    await expect(
        page.getByText(
            `${TOTAL} photos downloaded. Photos are saved at 2048 px on the longest side.`,
            { exact: true },
        ),
    ).toBeVisible();
});

test("sharing an event's link without a share sheet says it was copied", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.addInitScript(() => Object.assign(navigator, { share: undefined }));
    await page.goto(`/e/${code}`);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("Link copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
        new RegExp(`/j/${code}$`),
    );
});

test("Save all follows the gallery past 6,000 photos", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.goto(`/e/${code}`);
    await expect(page.getByLabel(/^Photo by /).first()).toBeVisible();
    const gallery = await call("GET", `/v1/e/${code}/gallery`, { device: ben });
    const [photo] = gallery.items as { id: string; url: string }[];
    assert(photo);
    const PAGES = 102;
    const SIZE = 60;
    await page.route(`${API}/v1/e/${code}/gallery*`, async (route) => {
        const at = Number(new URL(route.request().url()).searchParams.get("cursor") ?? 0);
        const items = Array.from({ length: SIZE }, (_, i) => ({ ...photo, id: `p${at}-${i}` }));
        await route.fulfill({
            headers: { "access-control-allow-origin": "*" },
            json: {
                ...gallery,
                total: PAGES * SIZE,
                items,
                nextCursor: at + 1 < PAGES ? String(at + 1) : null,
            },
        });
    });
    await page.evaluate((url) => {
        const real = window.fetch;
        window.fetch = async (input, init) =>
            input === url ? new Response(new Uint8Array([255, 216])) : real(input, init);
    }, photo.url);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save all photos" }).click();
    await expect(page.getByText(/6,120 photos downloaded/)).toBeVisible({ timeout: 60_000 });
    expect(Object.keys(unzipSync(await readFile(await (await download).path())))).toHaveLength(
        PAGES * SIZE,
    );
});

test("a failed renewal retries without moving the viewer", async ({ browser }) => {
    const page = await asGuest(browser, ben);
    await page.clock.install();
    const first = photos(page, "gallery");
    await page.goto(`/e/${code}`);
    await page
        .getByLabel(/^Photo by /)
        .first()
        .click();
    await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText(`2 of ${TOTAL}`)).toBeVisible();
    const [photo] = await first;
    assert(photo);
    const release = await holdClockUpdates(page);
    await beforeRenewal(page, photo.url);
    await page.context().setOffline(true);
    const failed = page.waitForEvent("requestfailed", {
        predicate: (r) => r.url().endsWith("/gallery"),
        timeout: 20_000,
    });
    await page.clock.fastForward(120000);
    await failed;
    let galleryLoaded = false;
    page.on("response", (response) => {
        if (
            response.url() === `${API}/v1/e/${code}/gallery` &&
            response.request().method() === "GET" &&
            response.ok()
        )
            galleryLoaded = true;
    });
    try {
        await page.context().setOffline(false);
        await expect
            .poll(async () => {
                await page.clock.fastForward(31000);
                return galleryLoaded;
            })
            .toBe(true);
    } finally {
        release();
    }
    await expect(page.getByText(`2 of ${TOTAL}`)).toBeVisible();
});

test(
    "likes roll back offline, persist online and local hiding survives reopening",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben);
        await page.goto(`/e/${code}`);
        await page.getByLabel("Photo by Ana").first().click();
        const like = page.getByRole("button", { name: /^Like, / });
        const initial = await like.getAttribute("aria-label");
        assert(initial);
        await page.context().setOffline(true);
        const failed = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/like"));
        await like.click();
        await failed;
        await expect(like).toHaveAttribute("aria-label", initial);
        await page.context().setOffline(false);
        const saved = page.waitForResponse(
            (r) => r.url().endsWith("/like") && r.request().method() === "POST" && r.ok(),
        );
        await like.click();
        await saved;
        await page.reload();
        await expect(like).not.toHaveAttribute("aria-label", initial);
        await page.getByRole("button", { name: "More", exact: true }).click();
        await page.getByText("Hide photos from Ana", { exact: true }).click();
        await expect(page.getByText("Hide Ana's photos?")).toBeVisible();
        await page.getByText("Hide photos from Ana", { exact: true }).last().click();
        await page.goto(`/e/${code}`);
        await expect(page.getByLabel("Photo by Ben").first()).toBeVisible();
        await expect(page.getByLabel("Photo by Ana")).toHaveCount(0);
        await page.getByRole("button", { name: "Save all photos" }).click();
        await expect(page.getByText(/3 photos downloaded/)).toBeVisible();
        const other = await asGuest(browser, ana);
        await other.goto(`/e/${code}`);
        await expect(other.getByLabel("Photo by Ana").first()).toBeVisible();
    },
);

const galleryOf = (event: string, guest?: string) => (url: URL) =>
    url.pathname === `/v1/e/${event}/gallery` &&
    (guest === undefined || url.searchParams.get("guest") === guest);

test(
    "a roll that fails to load says so, and Try again loads it",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben);
        await page.goto(`/e/${code}`);
        await page.getByRole("button", { name: /People/ }).click();
        const { people } = await call("GET", `/v1/e/${code}/people`, { device: ben });
        const guest = (people as { id: string; name: string }[]).find((p) => p.name === "Ana")?.id;
        const roll = galleryOf(code, guest);
        await page.route(roll, (route) => route.abort());
        await page.getByRole("button", { name: /^Ana, / }).click();
        await expect(page.getByText("Ana's roll")).toBeVisible();
        const retry = page.getByRole("button", { name: "Try again" });
        await expect(retry).toBeVisible();
        await expect(page.getByText(/No photos/)).toHaveCount(0);
        await page.unroute(roll);
        await retry.click();
        await expect(page.getByLabel("Photo by Ana").first()).toBeVisible();
        await expect(page.getByLabel("Photo by Ben")).toHaveCount(0);
        await expect(retry).toHaveCount(0);
    },
);

for (const recovery of ["manual", "automatic"])
    test(
        `broken photos recover after storage returns (${recovery})`,
        { tag: "@webkit" },
        async ({ browser }) => {
            const page = await asGuest(browser, ben);
            const retry = page.getByRole("button", { name: "Try again" });
            const drawn = () =>
                page
                    .locator('img[src*="/shots/"]')
                    .evaluateAll(
                        (all) => (all as HTMLImageElement[]).filter((i) => i.naturalWidth).length,
                    );
            const openBrokenGallery = async () => {
                await page.goto(`/e/${code}`);
                await expect(page.getByText(String(TOTAL), { exact: true })).toBeVisible();
                await expect(page.getByText("Some photos couldn't be loaded.")).toBeVisible();
                expect(await drawn()).toBe(0);
            };
            if (process.env.E2E_STORAGE_FAULT === "1" && recovery === "automatic") {
                await storageUnavailable(openBrokenGallery);
            } else {
                const storage = (url: URL) => url.host === STORAGE;
                await page.route(storage, (route) => route.abort());
                await openBrokenGallery();
                await page.unroute(storage);
            }
            if (recovery === "manual") await retry.click();
            await expect
                .poll(drawn, { timeout: recovery === "manual" ? 3000 : 30_000 })
                .toBeGreaterThan(3);
            await expect(retry).toHaveCount(0);
        },
    );

test(
    "a failed load or refresh offers a retry that works",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await asGuest(browser, ben);
        const api = (url: URL) => url.href.startsWith(`${API}/v1/e/`);
        const retry = page.getByRole("button", { name: "Try again" });
        await page.route(api, (route) => route.abort());
        await page.goto(`/e/${code}`);
        await expect(page.getByText("This event couldn't be loaded.")).toBeVisible();
        await page.unroute(api);
        await retry.click();
        await expect(page.getByLabel("Photo by Ana").first()).toBeVisible();
        await expect(retry).toHaveCount(0);

        await page.route(api, (route) => route.abort());
        await page.getByLabel("Photo by Ana").first().click();
        await expect(page.getByText(`1 of ${TOTAL}`)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(
            page.getByText(
                "LingerCam can't be reached right now. New photos will show once it's back.",
            ),
        ).toBeVisible();
        await page.unroute(api);
        await retry.click();
        await expect(retry).toHaveCount(0);
    },
);

async function festival(browser: Browser) {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem("linger\\device", "seed-fstv28-guest-0");
        localStorage.setItem("linger\\moment:FSTV28", "true");
    });
    return context.newPage();
}

test(
    "a direct photo link stops at a failed page and retries on request",
    { tag: "@webkit" },
    async ({ browser }) => {
        const gallery = await call("GET", "/v1/e/FSTV28/gallery?limit=100", {
            device: "seed-fstv28-guest-0",
        });
        const last = (gallery.items as { id: string }[]).at(-1);
        assert(last);
        const page = await festival(browser);
        const next = (url: URL) => galleryOf("FSTV28")(url) && url.searchParams.has("cursor");
        let tries = 0;
        await page.route(next, (route) => {
            tries++;
            return route.abort();
        });
        await page.goto(`/e/FSTV28/${last.id}`);
        const retry = page.getByRole("button", { name: "Try again" });
        await expect(retry).toBeVisible();
        await expect(page.getByText("The next photos couldn't be loaded.")).toBeVisible();
        await page.keyboard.press("ArrowRight");
        await expect(retry).toBeVisible();
        expect(tries).toBe(1);
        await page.unroute(next);
        await retry.click();
        await expect(page.getByText("100 of 3,012")).toBeVisible();
    },
);

test(
    "a next page that fails can be loaded from the end of the grid",
    { tag: "@webkit" },
    async ({ browser }) => {
        const page = await festival(browser);
        const next = (url: URL) => galleryOf("FSTV28")(url) && url.searchParams.has("cursor");
        let asks = 0;
        await page.route(next, (route) => {
            asks++;
            return route.abort();
        });
        await page.goto("/e/FSTV28");
        await expect(page.getByText("3,012")).toBeVisible();
        await page
            .getByLabel(/^Photo by /)
            .first()
            .hover();
        await expect
            .poll(
                async () => {
                    if (!asks) await page.mouse.wheel(0, 900);
                    return asks;
                },
                { intervals: [250] },
            )
            .toBe(1);
        const message = page.getByText("The next photos couldn't be loaded.");
        await expect(message).toBeVisible();
        const retry = page.getByRole("button", { name: "Try again" }).last();
        await retry.scrollIntoViewIfNeeded();
        await expect(retry).toBeInViewport();
        await page.mouse.wheel(0, 900);
        await expect(message).toBeInViewport();
        expect(asks).toBe(1);
        await page.unroute(next);
        const loaded = page.waitForResponse((r) => next(new URL(r.url())) && r.ok());
        await retry.click();
        await loaded;
        await expect(message).toHaveCount(0);
        await expect(retry).toHaveCount(0);
    },
);

test("closing a photo far down the grid leaves the grid where it was", async ({ browser }) => {
    const page = await festival(browser);
    await page.goto("/e/FSTV28");
    await expect(page.getByText("3,012")).toBeVisible();
    const tiles = page.getByLabel(/^Photo by /);
    await tiles.first().hover();
    const scrolled = (ms: number) =>
        page.evaluate(async (watch) => {
            const until = performance.now() + watch;
            let least = Infinity;
            do {
                await new Promise((next) => requestAnimationFrame(next));
                const tops = [...document.querySelectorAll("div")].map((d) => d.scrollTop);
                const top = Math.max(...tops);
                // The grid reads 0 while the viewer covers it.
                if (top > 0) least = Math.min(least, top);
            } while (performance.now() < until);
            return least === Infinity ? 0 : least;
        }, ms);
    await expect
        .poll(
            async () => {
                await page.mouse.wheel(0, 2500);
                return scrolled(200);
            },
            { intervals: [150] },
        )
        .toBeGreaterThan(20_000);
    const from = await scrolled(800);
    expect(from).toBeGreaterThan(20_000);
    const visibleTile = () =>
        tiles.evaluateAll((all) =>
            all.findIndex((tile) => {
                const { top, bottom } = tile.getBoundingClientRect();
                return top > 150 && bottom < window.innerHeight - 100;
            }),
        );
    const inView = await visibleTile();
    expect(inView).toBeGreaterThanOrEqual(0);
    await tiles.nth(inView).click();
    await expect(page.getByText(/ of 3,012$/)).toBeVisible();
    await page.keyboard.press("Escape");
    expect(Math.abs((await scrolled(1500)) - from)).toBeLessThanOrEqual(1);
    expect(await visibleTile()).toBe(inView);
});

test(
    "a photo stays on screen when an earlier one arrives late",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await makeEvent({
            title: "Late arrival",
            startsIn: -60 * 60_000,
            revealMode: "right-away",
            look: "natural@1",
        });
        await shoot(event.code, ana, "Ana", 4, jpeg);
        const path = `/v1/e/${event.code}/gallery`;
        const { items } = await until(
            () => call("GET", path, { device: ana }),
            (g) => g.kind === "photos" && g.total === 4,
        );
        const second = (items as { id: string }[])[1]?.id;
        const page = await asGuest(browser, ana);
        await page.addInitScript(
            (joinCode) => localStorage.setItem(`linger\\moment:${joinCode}`, "true"),
            event.code,
        );
        await page.goto(`/e/${event.code}`);
        await page.getByLabel("Photo by Ana").nth(1).click();
        const shown = page.locator(`img[src*="/shots/${second}/developed"]`);
        await expect(page.getByText("2 of 4")).toBeVisible();
        await expect(shown).toBeInViewport({ ratio: 0.9 });

        await shoot(event.code, ben, "Ben", 1, jpeg, new Date(Date.now() - 30 * 60_000));
        await until(
            () => call("GET", path, { device: ana }),
            (g) => g.total === 5,
        );
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await expect(page.getByText("3 of 5")).toBeVisible();
        await expect(shown).toBeInViewport({ ratio: 0.9 });
        await page.keyboard.press("ArrowLeft");
        await expect(page.getByText("2 of 5")).toBeVisible();
        await expect(shown).not.toBeInViewport();
    },
);

test("a photo that fails far down the grid says so at the top, not above the grid", async ({
    browser,
}) => {
    const page = await asGuest(browser, ben);
    const failed = page.getByText("Some photos couldn't be loaded.");
    await page.goto(`/e/${code}`);
    await expect(page.getByLabel(/^Photo by /).first()).toBeVisible();
    await page.route(
        (url) => url.host === STORAGE,
        (route) => route.abort(),
    );
    await page.mouse.move(200, 600);
    const refused = new Map<string, number>();
    page.on("requestfailed", (req) => {
        refused.set(req.url(), (refused.get(req.url()) ?? 0) + 1);
    });
    await page.mouse.wheel(0, 2500);
    await expect.poll(() => Math.max(0, ...refused.values())).toBeGreaterThan(1);
    await page.waitForTimeout(500);
    await expect(failed).toHaveCount(0);
    await page.mouse.wheel(0, -10_000);
    await expect(failed).toBeVisible();
});

test("a people list that fails isn't an empty one", { tag: "@webkit" }, async ({ browser }) => {
    const page = await asGuest(browser, ben);
    const people = (url: URL) => url.pathname === `/v1/e/${code}/people`;
    await page.route(people, (route) => route.abort());
    await page.goto(`/e/${code}`);
    await page.getByRole("button", { name: /People/ }).click();
    await expect(page.getByText("The people here couldn't be loaded.")).toBeVisible();
    await expect(page.getByText(/^\d+ people$/)).toHaveCount(0);
    await page.unroute(people);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { name: "3 people" })).toBeVisible();
});

test(
    "in an Only me event a guest is told whose photos they can see",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await makeEvent({
            title: "Only me check",
            revealMode: "at-end",
            visibility: "host-only",
            look: "natural@1",
        });
        await shoot(event.code, ana, "Ana", 2, jpeg);
        await shoot(event.code, ben, "Ben", 0, jpeg);

        const early = await asGuest(browser, ana);
        await early.addInitScript(
            (joinCode) => localStorage.setItem(`linger\\moment:${joinCode}`, "true"),
            event.code,
        );
        await early.goto(`/e/${event.code}`);
        await early.getByRole("button", { name: /People/ }).click();
        await expect(
            early.getByText(
                "Shot counts so far. At the reveal, only the host sees everyone's photos.",
            ),
        ).toBeVisible();
        await expect(early.getByText(/Everyone's photos appear/)).toHaveCount(0);

        await call("POST", `/v1/events/${event.id}/end`, { token: event.token });
        await until(
            () => call("GET", `/v1/e/${event.code}/gallery`, { token: event.token }),
            (g) => g.kind === "photos" && g.total === 2,
        );
        // The list left open changes with the reveal, even while it can't be loaded again.
        await early.route(
            (url) => url.pathname === `/v1/e/${event.code}/people`,
            (route) => route.abort(),
        );
        await early.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await expect(early.getByText("Only the host sees everyone's photos.")).toBeVisible();
        await expect(early.getByRole("button", { name: /^Ana, .*2 shots$/ })).toBeVisible();
        await expect(early.getByLabel(/^Ben, Joined [^,]+$/)).toBeVisible();

        const empty = await asGuest(browser, ben);
        await empty.goto(`/e/${event.code}`);
        await expect(
            empty.getByText("No photos of yours to show. Only the host sees everyone's photos."),
        ).toBeVisible();

        const page = await asGuest(browser, ana);
        await page.addInitScript(
            (joinCode) => localStorage.setItem(`linger\\moment:${joinCode}`, "true"),
            event.code,
        );
        await page.goto(`/e/${event.code}`);
        await expect(page.getByLabel("Photo by Ana")).toHaveCount(2);
        // People says the same when the photos themselves can't load.
        const photos = galleryOf(event.code);
        await page.route(photos, (route) => route.abort());
        await page.reload();
        await page.getByRole("button", { name: /People/ }).click();
        await expect(page.getByText("Only the host sees everyone's photos.")).toBeVisible();
        await expect(page.getByText("Tap anyone to see their roll.")).toHaveCount(0);
        await expect(page.getByRole("button", { name: /^Ana, .*2 shots$/ })).toBeVisible();
        await expect(page.getByLabel(/^Ben, Joined [^,]+$/)).toBeVisible();
    },
);

test(
    "offline before the reveal, the photos aren't called ready while it tries again",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await makeEvent({ title: "Not yet", revealMode: "next-morning" });
        await shoot(event.code, ana, "Ana", 1, jpeg);
        const page = await asGuest(browser, ana);
        const gallery = galleryOf(event.code);
        await page.route(gallery, (route) => route.abort());
        await page.goto(`/e/${event.code}`);
        const down = page.getByText(
            "LingerCam can't be reached right now. Your photos will send once it's back.",
        );
        await expect(down).toBeVisible();
        await page.context().setOffline(true);
        const offline = page.getByText(
            "You're offline. Your photos will send when you're back online.",
        );
        await expect(offline).toBeVisible();
        await page.unroute(gallery);
        let release = () => {};
        const held = new Promise<void>((done) => (release = done));
        const asked = page.waitForRequest((request) => gallery(new URL(request.url())));
        await page.route(gallery, async (route) => {
            await held;
            await route.continue();
        });
        try {
            await page.context().setOffline(false);
            await asked;
            await expect(down).toBeVisible();
            await expect(page.getByText(/The photos are ready/)).toHaveCount(0);
        } finally {
            release();
        }
        await expect(down).toHaveCount(0);
        await expect(offline).toHaveCount(0);
    },
);

test(
    "an open viewer drops restricted photos and revoked guests lose their own roll",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await makeEvent({
            title: "Access check",
            revealMode: "right-away",
            look: "natural@1",
        });
        await shoot(event.code, ana, "Ana", 1, jpeg);
        await shoot(event.code, ben, "Ben", 1, jpeg);
        const path = "/v1/e/" + event.code + "/gallery";
        const host = () => call("GET", path, { token: event.token });
        const gallery = await until(host, (g) => g.total === 2);
        const items = gallery.items as { id: string; photographer: { id: string; name: string } }[];
        const shared = items.find((i) => i.photographer.name === "Ana");
        const mine = items.find((i) => i.photographer.name === "Ben");
        assert(shared && mine);
        const page = await asGuest(browser, ben);
        const more = page.getByRole("button", { name: "More", exact: true });
        const unavailable = page.getByText("This photo isn't available.");
        await page.goto("/e/" + event.code + "/" + shared.id);
        await expect(more).toBeVisible();
        await call("PATCH", "/v1/events/" + event.id, {
            token: event.token,
            body: { visibility: "host-only" },
        });
        await expect(unavailable).toBeVisible();
        await expect(more).toHaveCount(0);
        await page.goto("/e/" + event.code + "/" + mine.id);
        await expect(more).toBeVisible();
        await call("DELETE", "/v1/events/" + event.id + "/guests/" + mine.photographer.id, {
            token: event.token,
        });
        await expect(unavailable).toBeVisible();
        await expect(more).toHaveCount(0);
        await page.reload();
        await expect(unavailable).toBeVisible();
        expect((await host()).items).toEqual([expect.objectContaining({ id: shared.id })]);
    },
);

test(
    "reports hide a photo across devices and a host can review it",
    { tag: "@webkit" },
    async ({ browser }) => {
        const event = await makeEvent({
            title: "Report check",
            revealMode: "right-away",
            look: "natural@1",
        });
        await shoot(event.code, ana, "Ana", 2, jpeg);
        await shoot(event.code, ben, "Ben", 1, jpeg);
        const path = `/v1/e/${event.code}/gallery`;
        const host = () => call("GET", path, { token: event.token });
        const guest = () => call("GET", path, { device: ben });
        const gallery = await until(guest, (g) => g.total === 3);
        const rows = gallery.items as { id: string; photographer: { name: string; id: string } }[];
        const shot = rows.find((p) => p.photographer.name === "Ana");
        assert(shot);
        for (const [index, device] of [ben, crypto.randomUUID(), crypto.randomUUID()].entries()) {
            if (device !== ben)
                await call("POST", `/v1/e/${event.code}/join`, {
                    device,
                    body: { name: "Guest " + index, device },
                });
            const page = await asGuest(browser, device);
            await page.goto(`/e/${event.code}/${shot.id}`);
            await page.getByRole("button", { name: "More", exact: true }).click();
            await page.getByText("Report photo", { exact: true }).click();
            await expect(page.getByText("Report this photo?")).toBeVisible();
            await page.getByText("Report photo", { exact: true }).last().click();
            await expect(page.getByText(/Thanks. The photo has been reported/)).toBeVisible();
        }
        expect((await host()).items).toContainEqual(
            expect.objectContaining({ id: shot.id, reports: 3, hidden: true }),
        );
        expect((await guest()).total).toBe(2);
        const report = await mail(
            process.env.MODERATION_EMAIL || "support@lingercam.app",
            new RegExp(event.code),
        );
        expect(report).toContain(shot.id);
        await call("POST", `/v1/shots/${shot.id}/hide`, {
            token: event.token,
            body: { hidden: false },
        });
        expect((await guest()).total).toBe(3);
        const owner = await asGuest(browser, ana);
        await owner.goto(`/e/${event.code}/${shot.id}`);
        await owner.getByRole("button", { name: "More", exact: true }).click();
        await owner.getByText("Remove my photo", { exact: true }).click();
        await expect(owner.getByText("Remove this photo?")).toBeVisible();
        await owner.getByText("Remove my photo", { exact: true }).last().click();
        await expect.poll(async () => (await guest()).total).toBe(2);
        await call("PATCH", `/v1/events/${event.id}`, {
            token: event.token,
            body: { visibility: "host-only" },
        });
        expect((await guest()).items).toEqual([
            expect.objectContaining({ photographer: expect.objectContaining({ name: "Ben" }) }),
        ]);
        expect((await host()).total).toBe(2);
        await call("DELETE", `/v1/events/${event.id}/guests/${shot.photographer.id}`, {
            token: event.token,
        });
        await expect(
            call("POST", `/v1/e/${event.code}/join`, {
                device: ana,
                body: { name: "Ana", device: ana },
            }),
        ).rejects.toThrow(/removed/);
        expect((await host()).total).toBe(1);
    },
);

test("the people list draws only what is on screen", { tag: "@webkit" }, async ({ browser }) => {
    const page = await festival(browser);
    await page.goto("/e/FSTV28");
    await page.getByRole("button", { name: /People/ }).click();
    await expect(page.getByRole("heading", { name: /people$/ })).toBeVisible();
    const drawn = await page.getByText(/^Joined /).count();
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(250);
});

test("split archives preserve each original JPEG exactly once", async () => {
    const files: Blob[] = [];
    const saver = await photoSaver("Test", jpeg.length * 2, (blob) => files.push(blob));
    const url = URL.createObjectURL(new Blob([new Uint8Array(jpeg)]));
    try {
        for (let i = 0; i < 5; i++) await saver.add(url);
        saver.finish();
    } finally {
        URL.revokeObjectURL(url);
    }
    expect(files).toHaveLength(3);
    const names: string[] = [];
    for (const file of files)
        for (const [name, bytes] of Object.entries(
            unzipSync(new Uint8Array(await file.arrayBuffer())),
        )) {
            names.push(name);
            expect(Buffer.from(bytes).equals(Buffer.from(jpeg))).toBe(true);
        }
    expect(names).toEqual([1, 2, 3, 4, 5].map((i) => `linger-0000${i}.jpg`));
});

for (const hours of [-6, 6])
    test(`Save all uses server time with a ${hours} hour device offset`, async ({ browser }) => {
        const page = await asGuest(browser, ben);
        await page.clock.install({ time: new Date(Date.now() + hours * 3600000) });
        const requests = galleryRequests(page);
        await page.goto(`/e/${code}`);
        await expect(page.getByLabel("Photo by Ana").first()).toBeVisible();
        const before = requests.length;
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "Save all photos" }).click();
        expect(Object.keys(unzipSync(await readFile(await (await download).path())))).toHaveLength(
            TOTAL,
        );
        expect(requests.length - before).toBe(1);
    });

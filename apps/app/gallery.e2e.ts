import { expect, test, type Browser, type Page } from "@playwright/test";
import { call, eventsForFile, API, until } from "./testing";
const makeEvent = eventsForFile();
const ANA_SHOTS = 31;
const BEN_SHOTS = 3;
const TOTAL = ANA_SHOTS + BEN_SHOTS;

async function shoot(code: string, device: string, name: string, shots: number, jpeg: Uint8Array) {
    await call("POST", `/v1/e/${code}/join`, { device, body: { name, device } });
    for (let i = 0; i < shots; i++) {
        const reserved = await call("POST", `/v1/e/${code}/shots`, {
            device,
            body: {
                takenAt: new Date().toISOString(),
                clientId: crypto.randomUUID(),
            },
        });
        const put = await fetch(String(reserved.uploadUrl), {
            method: "PUT",
            headers: { "content-type": "image/jpeg" },
            body: jpeg as Uint8Array<ArrayBuffer>,
        });
        if (!put.ok) throw new Error(`Upload failed with ${put.status}`);
        await call("POST", `/v1/shots/${String(reserved.shotId)}/confirm`, { device });
    }
}

let jpeg: Uint8Array;
let code = "";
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
    const { token } = event;
    code = event.code;
    await shoot(code, ana, "Ana", ANA_SHOTS, jpeg);
    await shoot(code, ben, "Ben", BEN_SHOTS, jpeg);
    await until(
        () => call("GET", `/v1/e/${code}/gallery`, { token }),
        (g) => g.total === TOTAL,
    );
    await call("PATCH", `/v1/events/${event.id}`, {
        token,
        body: { endsAt: new Date(Date.now() + 3_000).toISOString() },
    });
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
        )
        .then(async (r) => ((await r.json()) as { items: { id: string; url: string }[] }).items);
}

async function beforeRenewal(page: Page, url: string) {
    const query = new URL(url).searchParams;
    const stamp = query
        .get("X-Amz-Date")!
        .replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z");
    const expiry = Date.parse(stamp) + Number(query.get("X-Amz-Expires")) * 1000;
    const now = await page.evaluate(() => Date.now());
    expect(expiry - now).toBeGreaterThan(11 * 60_000);
    await page.clock.fastForward(expiry - now - 11 * 60_000);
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
    const guest = (gallery.items as { photographer: { id: string; name: string } }[]).find(
        (p) => p.photographer.name === "Ana",
    )!.photographer.id;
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
});

test("the viewer moves with the arrow keys and closes with Escape", async ({ browser }) => {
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
});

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

    await beforeRenewal(page, (await first)[0]!.url);
    expect(requests).toHaveLength(before);
    const renewed = photos(page, "gallery");
    await page.clock.fastForward(120_000);
    expect((await renewed).map((p) => p.id)).toEqual((await first).map((p) => p.id));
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
    await beforeRenewal(page, picked[0]!.url);
    const all = await call("GET", `/v1/e/${code}/gallery`, { device: ana });
    const other = (all.items as { id: string }[]).find(
        (p) => !picked.some((item) => p.id === item.id),
    )!;
    await call("POST", `/v1/shots/${other.id}/like`, { device: ana });
    const renewed = photos(page, "highlights?for=recap&ids=");
    await page.clock.fastForward(120000);
    expect((await renewed).map((p) => p.id)).toEqual(picked.map((p) => p.id));
    await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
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
    const page = await asGuest(
        browser,
        ben,
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    );
    await page.goto(`/e/${code}`);
    await page.getByRole("button", { name: "Save all photos" }).click();
    await expect(page.getByText("Save photos one at a time from the viewer.")).toBeVisible();
});

test("the people list draws only what is on screen", async ({ browser }) => {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem("linger\\device", "seed-fstv28-guest-0");
        localStorage.setItem("linger\\moment:FSTV28", "true");
    });
    const page = await context.newPage();
    await page.goto("/e/FSTV28");
    await page.getByRole("button", { name: /People/ }).click();
    await expect(page.getByRole("heading", { name: /people$/ })).toBeVisible();
    const drawn = await page.getByText(/^Joined /).count();
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(250);
});

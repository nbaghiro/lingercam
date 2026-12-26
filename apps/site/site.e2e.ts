import { TIERS, UNLIMITED_SHOTS, formatPrice } from "@linger/core/pricing";
import { expect, test } from "@playwright/test";

const SITE = process.env.E2E_SITE_URL ?? "http://127.0.0.1:8170";
test.describe("site", () => {
    test("the hero and the acts describe what ships", async ({ page }) => {
        await page.goto(`${SITE}/`);
        await expect(page.locator(".hero h1")).toHaveText(
            /Every guest gets a camera\.\s*Everyone gets the night\./,
        );
        await expect(page.locator("#shoot")).toContainText(
            "Guests join from the QR code in their browser, or in the app if they have it.",
        );
        await expect(page.locator("#shoot")).toContainText(
            "A Live Activity for guests with the iPhone app",
        );
        await expect(page.locator("body")).not.toContainText("App Clip");
        await expect(page.locator("#pricing")).toContainText("Free");
        await expect(page.locator("#pricing")).not.toContainText("$0.00");
    });

    test("each nav tab has its own page, and the home sections link to them", async ({ page }) => {
        const pages: [string, RegExp][] = [
            ["/how-it-works/", /How LingerCam works/],
            ["/guests/", /Guests join with a name/],
            ["/reveal/", /The reveal/],
            ["/pricing/", /Pay once, by guest count/],
            ["/questions/", /Questions/],
        ];
        for (const [path, heading] of pages) {
            await page.goto(`${SITE}${path}`);
            await expect(page.locator("main h1")).toHaveText(heading);
            await expect(page.locator(`.nav a[href="${path}"]`)).toHaveAttribute(
                "aria-current",
                "page",
            );
            const overflow = await page.evaluate(
                () => document.documentElement.scrollWidth - window.innerWidth,
            );
            expect(overflow).toBeLessThanOrEqual(0);
        }

        await page.goto(`${SITE}/`);
        for (const [section, path] of [
            ["#setup", "/how-it-works/"],
            ["#shoot", "/guests/"],
            ["#reveal", "/reveal/"],
            ["#pricing", "/pricing/"],
            ["#faq", "/questions/"],
        ] as const) {
            await expect(page.locator(`${section} a.more`)).toHaveAttribute("href", path);
        }
        await expect(page.locator("#faq details")).toHaveCount(7);
        await page.goto(`${SITE}/questions/`);
        expect(await page.locator("main details").count()).toBeGreaterThan(20);
        await page.getByText("I arrived after the camera closed").click();
        await expect(page.locator("main")).toContainText("someone new can still join the event");
    });

    test("Try LingerCam opens the guest home on the join domain", async ({ page }) => {
        await page.goto(`${SITE}/`);
        const link = page.locator(".try a.qr");
        await expect(link).toHaveAttribute("href", "https://join.lingercam.app/");
        await expect(page.locator(".try")).toContainText("Have a code?");
    });

    test("legal pages and account deletion are reachable from the footer", async ({ page }) => {
        await page.goto(SITE);
        for (const [path, title] of [
            ["terms", "Terms of use"],
            ["delete-account", "Delete your account"],
        ] as const) {
            await page.locator(`footer a[href="/${path}/"]`).first().click();
            await expect(page.locator("main h1")).toHaveText(title);
        }
    });
    test("all guest limits and prices match checkout", async ({ page }) => {
        await page.goto(`${SITE}/pricing/`);
        const cards = page.locator(".tier-card");
        await expect(cards).toHaveCount(TIERS.length);
        for (const [index, tier] of TIERS.entries()) {
            await expect(cards.nth(index).locator(".tier-guests")).toHaveText(
                `Up to ${tier.guests} guests`,
            );
            await expect(cards.nth(index).locator(".tier-price")).toHaveText(
                tier.priceCents ? formatPrice(tier.priceCents) : "Free",
            );
        }
        await expect(page.locator(".tiers-addon")).toContainText(
            formatPrice(UNLIMITED_SHOTS.priceCents),
        );
    });

    test("privacy covers the guest's optional email", async ({ page }) => {
        await page.goto(`${SITE}/privacy/`);
        await expect(page.locator("main")).toContainText("Email address, if you leave one.");
        await expect(page.locator("main")).toContainText(
            /A guest['’]s email address is kept with their place in the event/,
        );
    });

    test("support describes the hosting tools the app has", async ({ page }) => {
        await page.goto(`${SITE}/support/`);
        const main = page.locator("main");
        await expect(main).toContainText("tap Manage");
        await expect(main).toContainText("Can I end the event early?");
        await expect(main).toContainText("How do I delete an event?");
    });
});

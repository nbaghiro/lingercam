import { beforeEach, expect, test, vi } from "vitest";
import { cardRules, printCards, tableCards, type CardFacts } from "./invite";

const platform = vi.hoisted(() => ({ OS: "ios" }));
const printAsync = vi.hoisted(() => vi.fn());
vi.mock("react-native", () => ({
    Platform: platform,
    StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock("react-native-reanimated", () => ({ default: {} }));
vi.mock("react-native-qrcode-svg", () => ({ default: {} }));
vi.mock("react-native-safe-area-context", () => ({}));
vi.mock("expo-asset", () => ({}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-file-system", () => ({}));
vi.mock("expo-print", () => ({ printAsync }));
vi.mock("expo-localization", () => ({ getCalendars: () => [{ uses24hourClock: true }] }));
vi.mock("@/api", () => ({}));
vi.mock("@/notify", () => ({}));
vi.mock("@/ui", () => ({ color: {}, radius: {}, space: {} }));

const facts: CardFacts = {
    title: "Alexandra & Christopher's Midsummer Wedding, Willowbrook Hal",
    code: "MAYA3X",
    revealMode: "custom",
    startsAt: "2026-12-29T03:00:00Z",
    endsAt: "2026-12-29T09:00:00Z",
    revealsAt: "2026-12-31T04:45:00Z",
    timeZone: "Asia/Tokyo",
    shotsPerGuest: 24,
};
const count = (html: string, part: string) => html.split(part).length - 1;

beforeEach(() => {
    platform.OS = "ios";
});

test("four cards carry the code, the title and the rules, timed in the event's zone", () => {
    const html = tableCards(facts, "QR");
    expect(count(html, '<div class="card">')).toBe(4);
    expect(count(html, '<p class="code">MAYA3X</p>')).toBe(4);
    expect(
        count(
            html,
            "<h2>Alexandra &amp; Christopher&#39;s Midsummer Wedding, Willowbrook Hal</h2>",
        ),
    ).toBe(4);
    expect(
        count(
            html,
            '<p class="rules">24 shots each. Photos appear Thursday 31 December at 13:45.</p>',
        ),
    ).toBe(4);
});

test("a card says tomorrow only for an event that is over the day it starts", () => {
    const night = { ...facts, revealsAt: "2026-12-30T01:00:00Z" };
    expect(cardRules(night)).toBe("24 shots each. Photos appear tomorrow at 10:00.");
    const weekend = { ...facts, endsAt: "2026-12-30T07:00:00Z", revealsAt: "2026-12-30T07:00:00Z" };
    expect(cardRules(weekend)).toBe("24 shots each. Photos appear Wednesday 30 December at 16:00.");
});

// expo-print's own margins work on iOS only, and Android has to read them from the page.
test("the page has a margin a printer can reach on each platform", () => {
    expect(tableCards(facts, "QR")).toContain("@page { margin: 0; }");
    platform.OS = "android";
    expect(tableCards(facts, "QR")).toContain("@page { margin: 12mm; }");
});

test("iOS prints the text at the size the card was measured for", () => {
    expect(tableCards(facts, "QR")).toContain("-webkit-text-size-adjust: 100%;");
});

test("the text keeps its size on a phone with large text, so the code keeps its room", async () => {
    await printCards(facts, "QR");
    expect(printAsync).toHaveBeenCalledWith(expect.objectContaining({ textZoom: 100 }));
});

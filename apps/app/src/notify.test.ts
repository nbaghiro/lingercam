import type { EventSummary } from "@linger/core/events";
import type { NotificationResponse } from "expo-notifications";
import { beforeEach, expect, test, vi } from "vitest";
import { formatNudge } from "./copy";
import {
    cancelHostReminders,
    farReveal,
    followAccount,
    handleNotificationOpen,
    remindAtReveal,
    resyncReminders,
    type ReminderEvent,
} from "./notify";

const phone = vi.hoisted(() => ({
    platform: { OS: "ios" },
    kept: new Map<string, string | boolean>(),
    scheduled: new Map<string, { body: string; at: number }>(),
    data: new Map<string, Record<string, unknown>>(),
    opened: vi.fn(),
    exact: false,
    host: null as string | null,
    push: vi.fn(async (_token: string) => ({ sends: false })),
    joined: vi.fn(async () => [] as unknown[]),
    hosted: vi.fn(async () => [] as unknown[]),
    summary: vi.fn(async (_code: string): Promise<unknown> => ({})),
}));

vi.mock("react-native", () => ({
    Platform: phone.platform,
    Linking: {},
    StyleSheet: { create: (styles: unknown) => styles },
    View: "View",
}));
vi.mock("expo-router", () => ({ router: { push: phone.opened }, useFocusEffect: vi.fn() }));
vi.mock("expo-constants", () => ({ default: { easConfig: { projectId: "project" } } }));
vi.mock("expo-localization", () => ({ getCalendars: () => [{ uses24hourClock: true }] }));
vi.mock("@/ui", () => ({ color: {}, grid: {}, radius: {}, space: {} }));
vi.mock("@/api", () => ({
    PUSH_KEY: "push",
    api: {
        push: phone.push,
        guest: { joined: phone.joined, summary: phone.summary },
        events: { list: phone.hosted },
    },
    asApiError: (error: unknown) => error,
    invalidate: vi.fn(),
    currentHostId: () => phone.host,
    storage: {
        getString: (key: string) => phone.kept.get(key),
        getBoolean: (key: string) => phone.kept.get(key),
        set: (key: string, value: string | boolean) => phone.kept.set(key, value),
        remove: (key: string) => phone.kept.delete(key),
    },
}));
vi.mock("expo-notifications", () => ({
    SchedulableTriggerInputTypes: { DATE: "date" },
    setNotificationHandler: vi.fn(),
    addNotificationReceivedListener: vi.fn(),
    getPermissionsAsync: async () => ({ granted: true }),
    getExactAlarmPermissionsAsync: async () => ({ granted: phone.exact }),
    getExpoPushTokenAsync: async () => ({ data: "ExponentPushToken[phone]" }),
    getAllScheduledNotificationsAsync: async () =>
        [...phone.scheduled.keys()].map((identifier) => ({
            identifier,
            content: { data: phone.data.get(identifier) },
        })),
    clearLastNotificationResponse: vi.fn(),
    cancelScheduledNotificationAsync: async (id: string) => phone.scheduled.delete(id),
    scheduleNotificationAsync: async (request: {
        identifier: string;
        content: { body: string; data: Record<string, unknown> };
        trigger: { date: Date };
    }) => {
        phone.data.set(request.identifier, request.content.data);
        phone.scheduled.set(request.identifier, {
            body: request.content.body,
            at: request.trigger.date.getTime(),
        });
    },
}));

const DAY = 86_400_000;
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

function event(code: string, change: Partial<ReminderEvent> = {}): ReminderEvent {
    return {
        code,
        title: "Birthday",
        revealsAt: later(DAY),
        revealMode: "custom",
        timeZone: "UTC",
        ...change,
    };
}

let owner = 0;
beforeEach(() => {
    vi.clearAllMocks();
    phone.kept.clear();
    phone.scheduled.clear();
    phone.platform.OS = "ios";
    phone.exact = false;
    // A registration is remembered per account, so each test signs in as someone else.
    phone.host = `host-${++owner}`;
    phone.push.mockResolvedValue({ sends: false });
});

test("a phone keeps its own reminder while the server can't send pushes", async () => {
    const birthday = event("MAYA3X");
    await remindAtReveal(birthday);
    expect(phone.scheduled.get("reveal-MAYA3X")).toEqual({
        body: "Birthday: the photos are ready.",
        at: Date.parse(birthday.revealsAt),
    });
    expect(phone.kept.has("push")).toBe(false);
});

test("once pushes reach the phone, every reminder it held goes, so each reveal is told once", async () => {
    await remindAtReveal(event("MAYA3X"));
    await remindAtReveal(event("EMMADN"));
    expect(phone.scheduled.size).toBe(2);
    phone.host = "signed-in";
    phone.push.mockResolvedValue({ sends: true });
    await remindAtReveal(event("JNHSWM"));
    expect(phone.scheduled.size).toBe(0);
});

test("offline, a phone that gets pushes doesn't also set a reminder", async () => {
    phone.kept.set("push", `ExponentPushToken[phone]|${phone.host}`);
    phone.push.mockRejectedValue(new Error("offline"));
    await remindAtReveal(event("MAYA3X"));
    expect(phone.scheduled.size).toBe(0);
});

test("a reminder follows a new time and a new name", async () => {
    await remindAtReveal(event("MAYA3X"));
    const moved = event("MAYA3X", { title: "Maya turns thirty", revealsAt: later(2 * DAY) });
    await remindAtReveal({ ...moved, title: "Birthday" });
    expect(phone.scheduled.get("reveal-MAYA3X")?.at).toBe(Date.parse(moved.revealsAt));
    await remindAtReveal(moved);
    expect(phone.scheduled.get("reveal-MAYA3X")?.body).toBe(
        "Maya turns thirty: the photos are ready.",
    );
});

test("Android sets a reminder again once exact alarms are allowed", async () => {
    phone.platform.OS = "android";
    const birthday = event("MAYA3X");
    await remindAtReveal(birthday);
    phone.scheduled.clear();
    await remindAtReveal(birthday);
    expect(phone.scheduled.size).toBe(0);
    phone.exact = true;
    await remindAtReveal(birthday);
    expect(phone.scheduled.size).toBe(1);
});

test("a launch sets reminders for joined and hosted events and drops a removed guest's", async () => {
    await remindAtReveal(event("GONE22"));
    phone.joined.mockResolvedValue([event("JNHSWM")]);
    const { title, revealMode, timeZone, ...own } = event("MAYA3X");
    const settings = { title, revealMode, timeZone };
    phone.hosted.mockResolvedValue([
        { ...own, state: "live", settings },
        { ...own, code: "DRAFT2", state: "draft", settings },
    ]);
    const removed = { viewer: { role: "none" } as EventSummary["viewer"] };
    phone.summary.mockResolvedValue({ ...event("GONE22"), ...removed });
    await resyncReminders();
    expect([...phone.scheduled.keys()].sort()).toEqual(["reveal-JNHSWM", "reveal-MAYA3X"]);
});

test("signing out drops the reminders for hosted events and keeps a guest's", async () => {
    await remindAtReveal({ ...event("MAYA3X"), viewer: { role: "host" } });
    await remindAtReveal({ ...event("JNHSWM"), viewer: { role: "guest" } });
    await cancelHostReminders();
    expect([...phone.scheduled.keys()]).toEqual(["reveal-JNHSWM"]);
});

test("a late push registration cannot clear a different account's reminder", async () => {
    phone.push.mockImplementationOnce(async () => {
        phone.host = "new-owner";
        await remindAtReveal(event("JNHSWM", { viewer: { role: "host" } }));
        return { sends: true };
    });
    await remindAtReveal(event("MAYA3X", { viewer: { role: "host" } }));
    expect(phone.kept.has("push")).toBe(false);
    expect([...phone.scheduled.keys()]).toEqual(["reveal-JNHSWM"]);
});

test("a delayed event list cannot restore a host's reminders after sign-out", async () => {
    phone.joined.mockResolvedValue([]);
    phone.hosted.mockImplementationOnce(async () => {
        phone.host = null;
        await followAccount();
        const { title, revealMode, timeZone, ...own } = event("MAYA3X");
        return [{ ...own, state: "live", settings: { title, revealMode, timeZone } }];
    });
    await resyncReminders();
    expect(phone.hosted).toHaveBeenCalledOnce();
    expect(phone.scheduled.size).toBe(0);
});

test("signing out and in again brings a host's reminders back", async () => {
    const { title, revealMode, timeZone, ...own } = event("MAYA3X");
    const settings = { title, revealMode, timeZone };
    phone.hosted.mockResolvedValue([{ ...own, state: "live", settings }]);
    phone.joined.mockResolvedValue([event("JNHSWM")]);
    const host = phone.host;
    await followAccount();
    expect([...phone.scheduled.keys()].sort()).toEqual(["reveal-JNHSWM", "reveal-MAYA3X"]);
    phone.host = null;
    await followAccount();
    expect([...phone.scheduled.keys()]).toEqual(["reveal-JNHSWM"]);
    phone.host = host;
    await followAccount();
    expect([...phone.scheduled.keys()].sort()).toEqual(["reveal-JNHSWM", "reveal-MAYA3X"]);
});

test("a tap opens the event once, and a later banner for the same reveal still opens it", () => {
    const banner = (date: number) =>
        ({
            notification: {
                date,
                request: { identifier: "reveal-MAYA3X", content: { data: { code: "MAYA3X" } } },
            },
        }) as unknown as NotificationResponse;
    handleNotificationOpen(banner(1));
    handleNotificationOpen(banner(1));
    expect(phone.opened).toHaveBeenCalledTimes(1);
    handleNotificationOpen(banner(2));
    expect(phone.opened).toHaveBeenCalledTimes(2);
});

test("only a reveal days away counts as far", () => {
    const now = new Date();
    expect(farReveal(event("MAYA3X", { revealsAt: later(14 * DAY) }), now)).toBe(true);
    expect(farReveal(event("MAYA3X", { revealsAt: later(2 * DAY) }), now)).toBe(false);
    const rightAway = event("MAYA3X", { revealsAt: later(14 * DAY), revealMode: "right-away" });
    expect(farReveal(rightAway, now)).toBe(false);
});

test("the nudge names the day once the reveal is more than a day away", () => {
    const now = new Date("2026-12-29T12:00:00Z");
    expect(formatNudge(now, new Date("2026-12-29T18:30:00Z"))).toMatch(/^at \d\d:30$/);
    expect(formatNudge(now, new Date("2027-01-12T12:00:00Z"))).toMatch(/12 January/);
});

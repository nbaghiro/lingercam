import { expect, test, vi } from "vitest";
import { api, cached, storage, useLoad, type EventSummary } from "./api";

vi.mock("react", async (original) => ({
    ...(await original<object>()),
    useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
    useEffect: (run: () => unknown) => {
        run();
    },
    useEffectEvent: (fn: unknown) => fn,
    useCallback: (fn: unknown) => fn,
}));
vi.mock("react-native", () => ({
    AppState: { addEventListener: vi.fn() },
    Platform: { OS: "ios" },
}));
vi.mock("react-native-mmkv", () => ({
    createMMKV: () => {
        const kept = new Map<string, string>();
        return {
            getString: (key: string) => kept.get(key),
            getNumber: () => undefined,
            set: (key: string, value: string) => kept.set(key, value),
            remove: (key: string) => kept.delete(key),
        };
    },
}));
vi.mock("expo-application", () => ({ getAndroidId: vi.fn() }));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("expo-file-system", () => ({}));
vi.mock("expo-notifications", () => ({}));
vi.mock("expo-router", () => ({ useFocusEffect: vi.fn(), useIsFocused: () => true }));
vi.mock("expo-secure-store", () => ({
    AFTER_FIRST_UNLOCK: 0,
    getItem: () => null,
    setItem: vi.fn(),
    setItemAsync: vi.fn(),
    deleteItemAsync: vi.fn(),
}));

const at = "2026-12-01T10:00:00Z";
const host = { id: "alex", email: "alex@example.com", name: "Alex", createdAt: at };
const joinedEvent = (code: string): EventSummary => ({
    code,
    title: code,
    occasion: "party",
    state: "live",
    hostName: "Alex",
    coverUrl: null,
    startsAt: at,
    endsAt: at,
    timeZone: "UTC",
    revealMode: "at-end",
    revealsAt: at,
    shotsPerGuest: 10,
    look: "natural@1",
    visibility: "everyone",
    guestCount: 1,
    full: false,
    guestLimit: null,
    photoCount: 0,
    photographerCount: 0,
    viewer: { role: "guest", guestId: "sam", shotsTaken: 0, shotsLeft: 10, removed: false },
    now: at,
});
const codes = () => cached<EventSummary[]>("joined")?.map((event) => event.code);

test("signing in keeps the joined events until the new list arrives", async () => {
    let answer: () => Response = () =>
        new Response(JSON.stringify({ events: [joinedEvent("MINE22"), joinedEvent("THEIRS")] }));
    const asked = vi.fn();
    vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
        if (new URL(url).pathname === "/v1/auth/demo")
            return new Response(JSON.stringify({ session: "host-session", host }));
        asked(init.headers.Authorization);
        return answer();
    });
    const useJoined = () => useLoad("joined", () => api.guest.joined());
    useJoined();
    await vi.waitFor(() => expect(codes()).toEqual(["MINE22", "THEIRS"]));

    answer = () => {
        throw new TypeError("Network request failed");
    };
    await api.auth.demo();
    await vi.waitFor(() => expect(useJoined().error?.code).toBe("network"));
    expect(asked).toHaveBeenLastCalledWith("Bearer host-session");
    expect(codes()).toEqual(["MINE22", "THEIRS"]);
    expect(storage.getString("cache:joined")).toContain("THEIRS");

    answer = () => new Response(JSON.stringify({ events: [joinedEvent("THEIRS")] }));
    useJoined().reload();
    await vi.waitFor(() => expect(codes()).toEqual(["THEIRS"]));
});

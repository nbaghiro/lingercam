import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./api";
import {
    forgetGallery,
    loadMoreGallery,
    patchPhoto,
    refreshGallery,
    removePhoto,
    saveAllLine,
    saveWholeGallery,
    useSaveAll,
    useGallery,
} from "./gallery";

vi.mock("react", async (original) => ({
    ...(await original<object>()),
    useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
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
            set: (key: string, value: string) => kept.set(key, value),
            remove: (key: string) => kept.delete(key),
        };
    },
}));
vi.mock("expo-application", () => ({ getAndroidId: vi.fn() }));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("expo-file-system", () => ({}));
vi.mock("expo-localization", () => ({ getCalendars: () => [{ uses24hourClock: true }] }));
vi.mock("expo-notifications", () => ({}));
vi.mock("expo-router", () => ({}));
vi.mock("expo-secure-store", () => ({
    AFTER_FIRST_UNLOCK: 0,
    setItemAsync: vi.fn(),
    deleteItemAsync: vi.fn(),
}));
const save = vi.hoisted(() => ({ add: vi.fn(), finish: vi.fn() }));
vi.mock("@/save", () => ({ canSaveAll: () => true, photoSaver: async () => save }));

const host = {
    id: "alex",
    email: "alex@example.com",
    name: "Alex",
    createdAt: "2026-12-01T10:00:00Z",
};
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const taken = (id: string, hidden = false) => ({
    id,
    url: `https://photos.example/${id}`,
    thumbUrl: `https://photos.example/${id}-thumb`,
    width: 4,
    height: 3,
    placeholder: null,
    takenAt: "2026-12-01T20:00:00Z",
    photographer: { id: "ana", name: "Ana" },
    likes: 0,
    likedByMe: false,
    hidden,
    reports: 0,
});
let photos: ReturnType<typeof taken>[] = [];
/** Runs once an answer is on its way, before the app has it. */
let onAnswer: (cursor: string | null) => unknown = () => undefined;

/** Two photos to a page, with the next page's first photo as the cursor. */
function pageFrom(cursor: string | null) {
    const from = cursor ? photos.findIndex((photo) => photo.id === cursor) : 0;
    return {
        kind: "photos",
        items: photos.slice(from, from + 2),
        nextCursor: photos[from + 2]?.id ?? null,
        total: photos.length,
        mine: 0,
        photographers: 1,
    };
}

beforeEach(() => {
    photos = [];
    onAnswer = () => undefined;
    vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname === "/v1/auth/demo") return answer({ session: "host-session", host });
        if (pathname === "/v1/auth/sign-out") return answer({ ok: true });
        if (!init.headers.Authorization)
            return answer({ code: "not-joined", message: "Join first." }, 403);
        const page = answer(pageFrom(searchParams.get("cursor")));
        await onAnswer(searchParams.get("cursor"));
        return page;
    });
});

afterEach(() => forgetGallery("EMMADN"));

test("a gallery loaded before signing in, or out, isn't kept for the next account", async () => {
    await refreshGallery("EMMADN");
    expect(useGallery("EMMADN").error?.code).toBe("not-joined");

    await api.auth.demo();
    expect(useGallery("EMMADN").error).toBeNull();
    await refreshGallery("EMMADN");
    expect(useGallery("EMMADN").first).toMatchObject({ kind: "photos" });

    await api.auth.signOut();
    expect(useGallery("EMMADN").first).toBeUndefined();
});

const useShown = () => useGallery("EMMADN").items.map((item) => (item.hidden ? "-" : "") + item.id);

test("a refresh keeps the photos already loaded, then brings them up to date", async () => {
    await api.auth.demo();
    photos = ["a", "b", "c", "d", "e", "f"].map((id) => taken(id));
    await refreshGallery("EMMADN");
    await loadMoreGallery("EMMADN");
    expect(useShown()).toEqual(["a", "b", "c", "d"]);

    photos = [taken("new"), taken("a"), taken("b"), taken("d", true), taken("e"), taken("f")];
    await refreshGallery("EMMADN");
    expect(useShown()).toEqual(["new", "a", "b", "c", "d"]);
    await vi.waitFor(() => expect(useShown()).toEqual(["new", "a", "b", "-d", "e", "f"]));
});

test("photos loaded while the grid is being checked aren't dropped", async () => {
    await api.auth.demo();
    photos = ["a", "b", "c", "d", "e", "f", "g"].map((id) => taken(id));
    await refreshGallery("EMMADN");
    await loadMoreGallery("EMMADN");
    const { loads } = useGallery("EMMADN");
    await refreshGallery("EMMADN");
    await loadMoreGallery("EMMADN");
    expect(useShown()).toHaveLength(6);
    await vi.waitFor(() => expect(useGallery("EMMADN").loads).toBe(loads + 2));
    expect(useShown()).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(useGallery("EMMADN").cursor).toBe("g");
});

test("a like or a removal made while the grid is being checked isn't undone", async () => {
    await api.auth.demo();
    photos = ["a", "b", "c", "d", "e"].map((id) => taken(id));
    await refreshGallery("EMMADN");
    await loadMoreGallery("EMMADN");
    const { loads } = useGallery("EMMADN");
    await refreshGallery("EMMADN");
    onAnswer = (cursor) => {
        if (cursor !== "c") return;
        patchPhoto("EMMADN", "a", { likedByMe: true, likes: 1 });
        removePhoto("EMMADN", "d");
    };
    await vi.waitFor(() => expect(useGallery("EMMADN").loads).toBe(loads + 2));
    expect(useShown()).toEqual(["a", "b", "c"]);
    expect(useGallery("EMMADN").items[0]).toMatchObject({ likedByMe: true, likes: 1 });
    expect(useGallery("EMMADN").first?.total).toBe(4);
});

const late = () => {
    photos.splice(3, 0, taken("late"));
};

test("late photos don't leave a gap before the ones loaded while the grid is checked", async () => {
    await api.auth.demo();
    photos = ["a", "b", "c", "d", "e", "f", "g"].map((id) => taken(id));
    await refreshGallery("EMMADN");
    await loadMoreGallery("EMMADN");
    const { loads } = useGallery("EMMADN");
    late();
    await refreshGallery("EMMADN");
    await loadMoreGallery("EMMADN");
    await vi.waitFor(() => expect(useGallery("EMMADN").loads).toBe(loads + 2));
    expect(useShown()).toEqual(["a", "b", "c", "late", "d", "e", "f"]);
});

test("a next page that arrives after the grid was checked leaves no gap either", async () => {
    await api.auth.demo();
    photos = ["a", "b", "c", "d", "e", "f", "g"].map((id) => taken(id));
    await refreshGallery("EMMADN");
    await loadMoreGallery("EMMADN");
    const { loads } = useGallery("EMMADN");
    late();
    await refreshGallery("EMMADN");
    onAnswer = async (cursor) => {
        if (cursor === "e")
            await vi.waitFor(() => expect(useGallery("EMMADN").loads).toBe(loads + 2));
    };
    await loadMoreGallery("EMMADN");
    expect(useShown()).toEqual(["a", "b", "c", "late", "d", "e"]);
});

test("the note about size is a sentence of its own after the count of saved photos", () => {
    const line = (saved: number) =>
        saveAllLine({ state: "done", saved, total: 24, sizeNote: true });
    expect(line(24)).toBe(
        "24 photos saved to Photos. Photos are saved at 2048 px on the longest side.",
    );
    expect(line(23)).toBe(
        "23 of 24 saved. 1 couldn't be saved. Photos are saved at 2048 px on the longest side.",
    );
});

test("losing access to one roll clears the whole event and cached rolls", async () => {
    await api.auth.demo();
    photos = [taken("a"), taken("b")];
    await refreshGallery("EMMADN");
    await refreshGallery("EMMADN", "guest");
    expect(useShown()).toEqual(["a", "b"]);
    vi.stubGlobal("fetch", async () => answer({ code: "removed", message: "Removed." }, 403));
    await refreshGallery("EMMADN", "guest");
    expect(useShown()).toEqual([]);
    expect(useGallery("EMMADN", "guest").items).toEqual([]);
    expect(useGallery("EMMADN").error?.code).toBe("removed");
});

test("an edit through a roll also applies to the gallery page still arriving", async () => {
    await api.auth.demo();
    photos = ["a", "b", "c", "d"].map((id) => taken(id));
    await refreshGallery("EMMADN");
    onAnswer = () => {
        patchPhoto("EMMADN", "c", { hidden: true });
        removePhoto("EMMADN", "d");
    };
    await loadMoreGallery("EMMADN");
    expect(useShown()).toEqual(["a", "b", "-c"]);
});

test("signing out during a bulk save discards the old album and stops fetching photos", async () => {
    await api.auth.demo();
    photos = [taken("a"), taken("b")];
    await refreshGallery("EMMADN");
    save.add.mockImplementationOnce(() => api.auth.signOut());
    await saveWholeGallery("EMMADN", "Event");
    expect(save.add).toHaveBeenCalledTimes(1);
    expect(save.finish).not.toHaveBeenCalled();
    expect(useSaveAll("EMMADN").state).toBe("idle");
    expect(useShown()).toEqual([]);
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { photoSaver, PhotosDenied, sharePhoto } from "./save";

const phone = vi.hoisted(() => ({
    os: "ios",
    full: true,
    addOnly: true,
    asked: [] as string[],
    albums: new Map<string, number>(),
    loose: 0,
    folders: new Set<string>(),
    shared: [] as string[],
}));

vi.mock("react-native", () => ({
    Linking: {},
    Platform: {
        get OS() {
            return phone.os;
        },
    },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("expo-sharing", () => ({
    shareAsync: async (uri: string) => {
        phone.shared.push(uri);
    },
}));
vi.mock("expo-file-system", () => {
    class Entry {
        readonly uri: string;
        constructor(...parts: (string | { uri: string })[]) {
            this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
        }
        get name() {
            return this.uri.split("/").at(-1);
        }
    }
    class Directory extends Entry {
        create() {
            phone.folders.add(this.uri);
        }
        list() {
            return [...phone.folders]
                .filter((uri) => uri.startsWith(`${this.uri}/`))
                .map((uri) => new Directory(uri));
        }
        delete() {
            phone.folders.delete(this.uri);
        }
    }
    class File extends Entry {
        static async downloadFileAsync(_url: string, to: File) {
            return { uri: to.uri, exists: true, delete: () => undefined };
        }
    }
    return { Directory, File, Paths: { cache: "cache" } };
});
vi.mock("expo-media-library", () => {
    // The check expo-media-library makes on Android, in RelativePath.kt.
    const refuse = (name: string) => {
        if (phone.os === "android" && !/^[\p{L}\p{M}\p{Nd}_ -]+$/u.test(name))
            throw new Error(`Invalid relative path: Pictures/${name}/`);
    };
    return {
        requestPermissionsAsync: async (writeOnly: boolean) => {
            phone.asked.push(writeOnly ? "add" : "full");
            return { granted: writeOnly ? phone.addOnly : phone.full };
        },
        Asset: {
            create: async (_uri: string, album?: { name: string }) => {
                if (album) phone.albums.set(album.name, (phone.albums.get(album.name) ?? 0) + 1);
                else phone.loose += 1;
            },
        },
        Album: {
            get: async (name: string) => (phone.albums.has(name) ? { name } : null),
            create: async (name: string) => {
                refuse(name);
                phone.albums.set(name, 1);
                phone.loose -= 1;
                return { name };
            },
        },
    };
});

beforeEach(() => {
    Object.assign(phone, { os: "ios", full: true, addOnly: true, asked: [], loose: 0, shared: [] });
    phone.albums.clear();
    phone.folders.clear();
});

async function saveThree(title: string) {
    const saver = await photoSaver(title);
    for (let i = 0; i < 3; i++) await saver.add("https://photos/1.jpg");
}

describe("Save all's album", () => {
    test("on iOS is named exactly after the event", async () => {
        await saveThree("Emma & Daniel's Wedding day");
        expect([...phone.albums]).toEqual([["Emma & Daniel's Wedding day", 3]]);
        expect(phone.asked).toEqual(["full"]);
    });

    test("on iOS is left out with add-only access, and the photos are still saved", async () => {
        phone.full = false;
        await saveThree("Book club");
        expect(phone.albums.size).toBe(0);
        expect(phone.loose).toBe(3);
    });

    test.each([
        ["Emma & Daniel's Wedding day", "Emma and Daniels Wedding day"],
        ["Zoë’s 30th!", "Zoës 30th"],
        ["Свадьба: Аня и Пётр", "Свадьба Аня и Пётр"],
        ["🎉🎉", "LingerCam"],
        ["❤️", "LingerCam"],
        ["Emma ❤️ Dan", "Emma Dan"],
        ["Party 1️⃣", "Party 1"],
    ])("on Android names the album for %s %s, and asks only to add", async (title, album) => {
        phone.os = "android";
        phone.full = false;
        await saveThree(title);
        expect([...phone.albums]).toEqual([[album, 3]]);
        expect(phone.loose).toBe(0);
        expect(phone.asked).toEqual(["add"]);
    });

    test.each(["ios", "android"])("stops on %s when adding is refused", async (os) => {
        Object.assign(phone, { os, full: false, addOnly: false });
        await expect(photoSaver("Book club")).rejects.toBeInstanceOf(PhotosDenied);
    });
});

describe("a shared photo's file", () => {
    beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-26T12:00:00Z") }));
    afterEach(() => vi.useRealTimers());

    const kept = (uri: string | undefined) =>
        phone.folders.has(String(uri).replace("/LingerCam.jpg", ""));

    test("keeps overlapping shares separate even in the same millisecond", async () => {
        await Promise.all([sharePhoto("https://photos/a.jpg"), sharePhoto("https://photos/b.jpg")]);
        expect(new Set(phone.shared).size).toBe(2);
        expect(phone.shared.every(kept)).toBe(true);
    });

    test("is still there while another photo is shared, and goes a day later", async () => {
        await sharePhoto("https://photos/1.jpg");
        vi.advanceTimersByTime(60_000);
        await sharePhoto("https://photos/2.jpg");
        const [first, second] = phone.shared;
        expect(first).toMatch(/\/LingerCam\.jpg$/);
        expect(second).toMatch(/\/LingerCam\.jpg$/);
        expect(second).not.toBe(first);
        expect(kept(first)).toBe(true);

        vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 30_000);
        await sharePhoto("https://photos/3.jpg");
        expect(kept(first)).toBe(false);
        expect(kept(second)).toBe(true);
    });
});

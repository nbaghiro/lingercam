import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { Linking, Platform } from "react-native";
import { Album, Asset, requestPermissionsAsync } from "expo-media-library";
import * as Sharing from "expo-sharing";

export class PhotosDenied extends Error {}

async function download(url: string): Promise<File> {
    return File.downloadFileAsync(url, new File(Paths.cache, `linger-${randomUUID()}.jpg`));
}

async function addToLibrary(url: string): Promise<void> {
    const file = await download(url);
    try {
        await Asset.create(file.uri);
    } finally {
        if (file.exists) file.delete();
    }
}

async function askToAdd(): Promise<void> {
    const permission = await requestPermissionsAsync(true);
    if (!permission.granted) throw new PhotosDenied("Photo library access was not granted.");
}

export async function savePhoto(url: string): Promise<void> {
    await askToAdd();
    await addToLibrary(url);
}

const SHARED_FILE_MS = 24 * 60 * 60 * 1000;

// The app that takes a shared photo can read it long after the sheet closes, so each share has a
// file of its own and clears those from a day ago.
export async function sharePhoto(url: string): Promise<void> {
    const shared = new Directory(Paths.cache, "share");
    shared.create({ idempotent: true, intermediates: true });
    for (const old of shared.list()) {
        const created = Number(old.name.split("-")[0]);
        if (Number.isFinite(created) && created <= Date.now() - SHARED_FILE_MS) old.delete();
    }
    const folder = new Directory(shared, `${Date.now()}-${randomUUID()}`);
    folder.create();
    try {
        const file = await File.downloadFileAsync(url, new File(folder, "LingerCam.jpg"));
        await Sharing.shareAsync(file.uri, { mimeType: "image/jpeg", UTI: "public.jpeg" });
    } catch (error) {
        folder.delete();
        throw error;
    }
}

export function sharesToSave(): boolean {
    return false;
}

export function useShareReady(_url: string | undefined): boolean {
    return true;
}

export function canSaveAll(): boolean {
    return true;
}

export async function photoSaver(
    album: string,
): Promise<{ add: (url: string) => Promise<void>; finish?: () => void }> {
    return { add: await albumWriter(album) };
}

// An Android album is a folder, and expo-media-library refuses a name with punctuation in it.
function albumName(title: string): string {
    if (Platform.OS !== "android") return title;
    const name = title
        .replace(/['’]/g, "")
        .replace(/&/g, " and ")
        // What an emoji leaves behind: it shows as nothing.
        .replace(/[\uFE00-\uFE0F]/g, "")
        .replace(/[^\p{L}\p{Mn}\p{Mc}\p{Nd}_ -]+/gu, " ")
        .replace(/ +/g, " ")
        .trim();
    return /[\p{L}\p{Nd}]/u.test(name) ? name : "LingerCam";
}

async function albumWriter(title: string): Promise<(url: string) => Promise<void>> {
    // iOS needs full access to make an album. Android lets an app add photos and albums of its own
    // without seeing the rest of the library.
    if (Platform.OS === "android") {
        await askToAdd();
    } else {
        const full = await requestPermissionsAsync(false).catch(() => null);
        if (!full?.granted) {
            await askToAdd();
            return addToLibrary;
        }
    }
    const name = albumName(title);
    let into: Album | null = await Album.get(name).catch(() => null);
    let albumFailed = false;
    return async (url) => {
        const file = await download(url);
        try {
            const asset = await Asset.create(file.uri, into ?? undefined);
            if (!into && !albumFailed) {
                into = await Album.create(name, [asset]).catch(() => null);
                albumFailed = into === null;
            }
        } finally {
            if (file.exists) file.delete();
        }
    };
}

export async function keepInPhotos(uri: string): Promise<void> {
    await askToAdd();
    await Asset.create(uri);
}

export function openPhotoSettings(): void {
    Linking.openSettings().catch(() => null);
}

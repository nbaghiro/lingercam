import { randomUUID } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { Linking } from "react-native";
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

export async function savePhoto(url: string): Promise<void> {
    const permission = await requestPermissionsAsync(true);
    if (!permission.granted) throw new PhotosDenied("Photo library access was not granted.");
    await addToLibrary(url);
}

export async function sharePhoto(url: string): Promise<void> {
    const file = await download(url);
    await Sharing.shareAsync(file.uri, { mimeType: "image/jpeg", UTI: "public.jpeg" });
}

export function canSaveAll(): boolean {
    return true;
}

export async function photoSaver(
    album: string,
): Promise<{ add: (url: string) => Promise<void>; finish?: () => void }> {
    return { add: await albumWriter(album) };
}

async function albumWriter(album: string): Promise<(url: string) => Promise<void>> {
    const full = await requestPermissionsAsync(false).catch(() => null);
    if (!full?.granted) {
        const addOnly = await requestPermissionsAsync(true);
        if (!addOnly.granted) throw new PhotosDenied("Photo library access was not granted.");
        return (url) => addToLibrary(url);
    }
    let into: Album | null = await Album.get(album).catch(() => null);
    let albumFailed = false;
    return async (url) => {
        const file = await download(url);
        try {
            const asset = await Asset.create(file.uri, into ?? undefined);
            if (!into && !albumFailed) {
                into = await Album.create(album, [asset]).catch(() => null);
                albumFailed = into === null;
            }
        } finally {
            if (file.exists) file.delete();
        }
    };
}

export async function keepInPhotos(uri: string): Promise<void> {
    const permission = await requestPermissionsAsync(true);
    if (!permission.granted) throw new PhotosDenied("Photo library access was not granted.");
    await Asset.create(uri);
}

export function openPhotoSettings(): void {
    Linking.openSettings().catch(() => null);
}

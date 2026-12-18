import { Zip, ZipPassThrough } from "fflate";

export class PhotosDenied extends Error {}

async function blobOf(url: string): Promise<Blob> {
    // An <img> already cached this URL without CORS headers, which a cors fetch can't reuse.
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`Download failed with ${response.status}`);
    return response.blob();
}

function downloadBlob(blob: Blob, name = `linger-${Date.now()}.jpg`): void {
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

export async function savePhoto(url: string): Promise<void> {
    downloadBlob(await blobOf(url));
}

export async function sharePhoto(url: string): Promise<void> {
    const blob = await blobOf(url);
    const file = new File([blob], "linger.jpg", { type: "image/jpeg" });
    if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
    }
    downloadBlob(blob);
}

export function canSaveAll(): boolean {
    if (typeof navigator === "undefined") return true;
    const phone = /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent);
    const touchMac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
    return !phone && !touchMac;
}

// Browsers can silently drop consecutive downloads. Group JPEGs into bounded, uncompressed archives.
export async function photoSaver(
    album: string,
    limit = 256 * 1024 * 1024,
    download = downloadBlob,
) {
    const prefix = album.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 64) || "linger";
    let parts: Blob[] = [];
    let size = 0;
    let part = 0;
    let index = 0;
    let archive: Zip | undefined;
    const finish = () => {
        if (!archive) return;
        archive.end();
        download(new Blob(parts, { type: "application/zip" }), `${prefix}-${++part}.zip`);
        archive = undefined;
        parts = [];
        size = 0;
    };
    return {
        async add(url: string) {
            const bytes = new Uint8Array(await (await blobOf(url)).arrayBuffer());
            if (size + bytes.length > limit) finish();
            archive ??= new Zip((error, chunk) => {
                if (error) throw error;
                parts.push(new Blob([new Uint8Array(chunk)]));
            });
            const entry = new ZipPassThrough(`linger-${String(++index).padStart(5, "0")}.jpg`);
            archive.add(entry);
            entry.push(bytes, true);
            size += bytes.length;
        },
        finish,
    };
}

export async function keepInPhotos(uri: string): Promise<void> {
    await savePhoto(uri);
}

export function openPhotoSettings(): void {}

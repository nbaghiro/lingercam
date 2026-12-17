export class PhotosDenied extends Error {}

async function blobOf(url: string): Promise<Blob> {
    // An <img> already cached this URL without CORS headers, which a cors fetch can't reuse.
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`Download failed with ${response.status}`);
    return response.blob();
}

function downloadBlob(blob: Blob): void {
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = `linger-${Date.now()}.jpg`;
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

export async function photoSaver(_album: string): Promise<(url: string) => Promise<void>> {
    return savePhoto;
}

export async function keepInPhotos(uri: string): Promise<void> {
    await savePhoto(uri);
}

export function openPhotoSettings(): void {}

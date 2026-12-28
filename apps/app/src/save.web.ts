import { Zip, ZipPassThrough } from "fflate";
import { useEffect, useState } from "react";

export class PhotosDenied extends Error {}

async function blobOf(url: string, signal?: AbortSignal): Promise<Blob> {
    // An <img> already cached this URL without CORS headers, which a cors fetch can't reuse.
    const response = await fetch(url, { cache: "no-store", ...(signal ? { signal } : {}) });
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

async function shareFile(url: string, signal?: AbortSignal): Promise<File> {
    return new File([await blobOf(url, signal)], "linger.jpg", { type: "image/jpeg" });
}

function canShare(file: File): boolean {
    return typeof navigator !== "undefined" && Boolean(navigator.canShare?.({ files: [file] }));
}

/** On an iPhone a download lands in Files, while the share sheet's Save Image adds to Photos. */
export function sharesToSave(): boolean {
    return isApplePhone() && canShare(new File([], "linger.jpg", { type: "image/jpeg" }));
}

// Long enough that a photo swiped past isn't downloaded at all.
const SETTLE_MS = 250;

let ready: { url: string; file: Promise<File>; stop: () => void; loaded?: File } | null = null;

function prepare(url: string): Promise<File> {
    if (ready?.url === url) return ready.file;
    const abort = new AbortController();
    const next: NonNullable<typeof ready> = {
        url,
        file: shareFile(url, abort.signal),
        stop: () => abort.abort(),
    };
    ready = next;
    next.file.then(
        (file) => {
            next.loaded = file;
        },
        () => {
            if (ready === next) ready = null;
        },
    );
    return next.file;
}

/** Safari only opens the share sheet straight from a tap, so the photo has to be here by then. */
export function useShareReady(url: string | undefined): boolean {
    const [settled, setSettled] = useState<string | null>(null);
    const early = sharesToSave();
    useEffect(() => {
        if (!url || !early) return;
        let live = true;
        const done = () => {
            if (live) setSettled(url);
        };
        const timer = setTimeout(() => {
            prepare(url).then(done, done);
        }, SETTLE_MS);
        return () => {
            live = false;
            clearTimeout(timer);
            // The next photo takes this one's place in `ready`, so coming back waits again.
            setSettled(null);
            if (ready?.url === url && !ready.loaded) {
                ready.stop();
                ready = null;
            }
        };
    }, [url, early]);
    return !early || settled === url;
}

export async function sharePhoto(url: string): Promise<void> {
    try {
        const file = ready?.url === url && ready.loaded ? ready.loaded : await prepare(url);
        if (!canShare(file)) {
            downloadBlob(file);
            return;
        }
        await navigator.share({ files: [file] });
    } catch (error) {
        // The sheet was closed, or the photo was swiped away before it arrived.
        const dropped = error instanceof DOMException && error.name === "AbortError";
        if (!dropped) throw error;
    }
}

function isApplePhone(): boolean {
    if (typeof navigator === "undefined") return false;
    const touchMac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
    return touchMac || /iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export function canSaveAll(): boolean {
    if (typeof navigator === "undefined") return true;
    return !isApplePhone() && !/Android|Mobile/i.test(navigator.userAgent);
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

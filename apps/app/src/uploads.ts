import { randomUUID } from "expo-crypto";
import { File } from "expo-file-system";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { z } from "zod";

import {
    api,
    ApiError,
    asApiError,
    currentHostId,
    onAccountChange,
    onForgetEvents,
    storage,
    uploadFile,
} from "@/api";
import { onReconnect } from "@/network";
import { keepInPhotos } from "@/save";
import { shrinkPhoto } from "@/shrink";

const Upload = z.object({
    id: z.string(),
    code: z.string(),
    uri: z.string(),
    takenAt: z.string(),
    host: z.string().nullable().optional(),
    shotId: z.string().optional(),
    uploadUrl: z.string().optional(),
    uploaded: z.boolean().optional(),
    resized: z.boolean().optional(),
    refused: z.boolean().optional(),
    asked: z.boolean().optional(),
    attempts: z.number().int(),
    nextAt: z.number(),
});
type Upload = z.infer<typeof Upload>;

const QUEUE_KEY = "uploads";
const leftKey = (code: string) => `shotsLeft:${code}`;
const leftAtKey = (code: string) => `shotsLeftAt:${code}`;
const failedKey = (code: string) => `uploadsFailed:${code}`;
const keptKey = (code: string) => `uploadsKept:${code}`;
const unreadableKey = (code: string) => `uploadsUnreadable:${code}`;

const FINAL = new Set([
    "no-shots-left",
    "not-shooting",
    "not-joined",
    "removed",
    "not-found",
    "not-open",
]);

const JPEG = "image/jpeg";
const WEB = Platform.OS === "web";
const STORED = "stored:";

function read(): Upload[] {
    try {
        const raw = storage.getString(QUEUE_KEY);
        const parsed = raw ? z.array(Upload).safeParse(JSON.parse(raw)) : null;
        return parsed?.success ? parsed.data : [];
    } catch {
        return [];
    }
}

// A fresh start tries at once: the last try may only have failed because the page or app closed.
let queue: Upload[] = read().map((u) => ({ ...u, nextAt: 0 }));
let version = 0;
const listeners = new Set<() => void>();
let inFlight: Upload | undefined;
const drainedAt = new Map<string, number>();

function notify(): void {
    version += 1;
    for (const listener of listeners) listener();
}

function changed(): void {
    try {
        storage.set(QUEUE_KEY, JSON.stringify(queue));
    } catch {
        // Browser storage can be full. The queue still works for this visit.
    }
    notify();
}

function update(id: string, patch: Partial<Upload>): void {
    queue = queue.map((u) => (u.id === id ? { ...u, ...patch } : u));
    changed();
}

const held = new Map<string, Blob>();
let database: Promise<IDBDatabase> | undefined;

function photos(): Promise<IDBDatabase> {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("linger-uploads", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("photos");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB didn't open."));
    }).catch((error: unknown) => {
        database = undefined;
        throw error;
    });
    return database;
}

async function inPhotos<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
    const db = await photos();
    return new Promise<T>((resolve, reject) => {
        const transaction = db.transaction("photos", mode);
        const request = run(transaction.objectStore("photos"));
        transaction.oncomplete = () => resolve(request.result as T);
        transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB failed."));
        transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB aborted."));
    });
}

const StoredPhoto = z.object({ type: z.string(), bytes: z.instanceof(ArrayBuffer) });

async function storeBlob(id: string, blob: Blob): Promise<void> {
    held.set(id, blob);
    try {
        // Bytes rather than the Blob itself: Safari's private browsing refuses Blobs here.
        const photo = { type: blob.type, bytes: await blob.arrayBuffer() };
        await inPhotos("readwrite", (store) => store.put(photo, id));
        held.delete(id);
    } catch {
        // Kept in memory instead, so the photo still sends during this visit.
    }
}

async function storedBlob(id: string): Promise<Blob | undefined> {
    const kept = held.get(id);
    if (kept) return kept;
    try {
        const value = await inPhotos<unknown>("readonly", (store) => store.get(id));
        if (value instanceof Blob) return value;
        const photo = StoredPhoto.safeParse(value);
        return photo.success ? new Blob([photo.data.bytes], { type: photo.data.type }) : undefined;
    } catch {
        return undefined;
    }
}

interface Local {
    uri: string;
    release(): void;
}

async function open(upload: Upload): Promise<Local | null> {
    if (upload.uri.startsWith(STORED)) {
        const blob = await storedBlob(upload.id);
        if (!blob) return null;
        const uri = URL.createObjectURL(blob);
        return { uri, release: () => URL.revokeObjectURL(uri) };
    }
    if (upload.uri.startsWith("file:")) {
        try {
            if (!new File(upload.uri).exists) return null;
        } catch {
            return null;
        }
    }
    return { uri: upload.uri, release: () => undefined };
}

function discard(upload: Upload): void {
    if (upload.uri.startsWith(STORED)) {
        held.delete(upload.id);
        inPhotos("readwrite", (store) => store.delete(upload.id)).catch(() => null);
    } else if (upload.uri.startsWith("file:")) {
        try {
            const file = new File(upload.uri);
            if (file.exists) file.delete();
        } catch {
            // A leftover file in the app's documents is harmless.
        }
    }
}

const belongs = (u: Upload) => !u.host || u.host === currentHostId();
const sending = (u: Upload) => !u.refused && belongs(u);

function settle(code: string): void {
    if (!queue.some((u) => u.code === code && sending(u))) drainedAt.set(code, Date.now());
}

function remove(upload: Upload): void {
    queue = queue.filter((u) => u.id !== upload.id);
    settle(upload.code);
    changed();
    discard(upload);
}

export function setShotsLeft(code: string, left: number | null): void {
    storage.set(leftKey(code), left === null ? "unlimited" : String(left));
    storage.set(leftAtKey(code), Date.now());
    notify();
}

// When this device last learned its shots left; a count from the server fetched before then is
// older than the one it has.
export function shotsLeftAt(code: string): number {
    return storage.getNumber(leftAtKey(code)) ?? 0;
}

function count(key: string): void {
    storage.set(key, (storage.getNumber(key) ?? 0) + 1);
}

type UploadLine = "failed" | "kept" | "unreadable";

const LINE_KEYS: Record<UploadLine, (code: string) => string> = {
    failed: failedKey,
    kept: keptKey,
    unreadable: unreadableKey,
};

// Each line clears only its own count, so a line still waiting behind it is seen next.
function dismissLine(code: string, line: UploadLine): void {
    storage.remove(LINE_KEYS[line](code));
    notify();
}

// A photo whose reservation went unanswered may already count on the server, so a count from
// the server can't say whether to take it off again until the retry answers.
export function reservationUnanswered(code: string): boolean {
    return queue.some((u) => u.code === code && sending(u) && u.asked && !u.shotId);
}

function knownLeft(code: string): number | null | undefined {
    const raw = storage.getString(leftKey(code));
    if (raw === undefined) return undefined;
    return raw === "unlimited" ? null : Number(raw);
}

export async function enqueue(
    code: string,
    uri: string,
    takenAt: Date,
    host: string | null,
): Promise<void> {
    const id = randomUUID();
    let kept = uri;
    if (WEB && !uri.startsWith("file:")) {
        kept = STORED;
        const response = await fetch(uri);
        if (!response.ok) throw new Error("Unreadable capture");
        await storeBlob(id, await response.blob());
    }
    queue = [
        ...queue,
        { id, code, host, uri: kept, takenAt: takenAt.toISOString(), attempts: 0, nextAt: 0 },
    ];
    changed();
    resumeUploads();
}

function backoff(upload: Upload, patch: Partial<Upload> = {}): void {
    const attempts = upload.attempts + 1;
    const delay = Math.min(60_000, 2000 * 2 ** Math.min(attempts - 1, 5));
    update(upload.id, { ...patch, attempts, nextAt: Date.now() + delay });
}

async function put(uploadUrl: string, local: Local): Promise<void> {
    if (WEB || !local.uri.startsWith("file:")) {
        await uploadFile(uploadUrl, local.uri, JPEG);
        return;
    }
    const result = await new File(local.uri)
        .upload(uploadUrl, {
            httpMethod: "PUT",
            headers: { "Content-Type": JPEG },
            mimeType: JPEG,
            sessionType: "background",
        })
        .catch(() => null);
    if (result === null) {
        await uploadFile(uploadUrl, local.uri, JPEG);
        return;
    }
    if (result.status < 200 || result.status >= 300) {
        throw new ApiError(result.status, "upload-failed", "The photo didn't upload.");
    }
}

async function shrink(upload: Upload, local: Local): Promise<string> {
    const smaller = await shrinkPhoto(local.uri);
    if (WEB) {
        try {
            await storeBlob(upload.id, await (await fetch(smaller)).blob());
        } finally {
            URL.revokeObjectURL(smaller);
        }
        return STORED;
    }
    discard(upload);
    return smaller;
}

async function refuse(upload: Upload, code: string): Promise<void> {
    if (code === "no-shots-left") setShotsLeft(upload.code, 0);
    const local = await open(upload);
    if (!local) {
        count(failedKey(upload.code));
        remove(upload);
        return;
    }
    let kept = false;
    if (!WEB) {
        try {
            await keepInPhotos(local.uri);
            kept = true;
        } catch {
            // No permission, no prompt in the background or no space: kept for a Save tap.
        }
    }
    local.release();
    if (kept) {
        count(keptKey(upload.code));
        remove(upload);
        return;
    }
    queue = queue.map((u) => (u.id === upload.id ? { ...u, refused: true } : u));
    settle(upload.code);
    changed();
}

export async function saveRefused(code: string): Promise<number> {
    const waiting = queue.filter((u) => u.code === code && belongs(u) && u.refused);
    for (const upload of WEB ? waiting.slice(0, 1) : waiting) {
        const local = await open(upload);
        if (!local) {
            count(failedKey(code));
            remove(upload);
            continue;
        }
        try {
            await keepInPhotos(local.uri);
            count(keptKey(code));
            remove(upload);
        } catch {
            // Still waiting; the line stays so the guest can try again.
        } finally {
            local.release();
        }
    }
    return queue.filter((u) => u.code === code && belongs(u) && u.refused).length;
}

function unreadable(upload: Upload): void {
    count(unreadableKey(upload.code));
    remove(upload);
}

async function send(upload: Upload): Promise<void> {
    const needsFile = !upload.uploaded || !upload.shotId;
    let local = needsFile ? await open(upload) : null;
    if (needsFile && !local) {
        unreadable(upload);
        return;
    }
    let { shotId, uploadUrl } = upload;
    try {
        if (!belongs(upload)) return;
        if (!shotId || !uploadUrl) {
            if (!upload.asked) update(upload.id, { asked: true });
            // The queue id goes along, so a retry after a lost reply gets the same reservation.
            const reserved = await api.guest.reserveShot(upload.code, upload.takenAt, upload.id);
            shotId = reserved.shotId;
            uploadUrl = reserved.uploadUrl;
            update(upload.id, { shotId, uploadUrl, uploaded: false });
            setShotsLeft(upload.code, reserved.shotsLeft);
        }
        if (!upload.uploaded && local) {
            await put(uploadUrl, local);
            update(upload.id, { uploaded: true });
        }
        if (!belongs(upload)) return;
        await api.shots.confirm(shotId);
        remove(upload);
    } catch (error) {
        if (!belongs(upload)) return;
        const { code, status } = asApiError(error);
        const current = queue.find((u) => u.id === upload.id) ?? upload;
        if (!current.shotId && FINAL.has(code)) {
            await refuse(current, code);
        } else if (code === "too-large") {
            if (current.resized) {
                await refuse(current, code);
                return;
            }
            local ??= await open(current);
            if (!local) {
                unreadable(current);
                return;
            }
            const uri = await shrink(current, local).catch(() => null);
            if (uri === null) backoff(current, { uploaded: false, resized: true });
            else update(current.id, { uri, uploaded: false, resized: true, nextAt: 0 });
        } else if (code === "not-uploaded") {
            backoff(current, { uploaded: false });
        } else if (
            code === "reservation-expired" ||
            (code === "not-found" && current.shotId) ||
            (code === "upload-failed" && status === 403)
        ) {
            const fresh: Upload = {
                id: current.id,
                host: current.host,
                code: current.code,
                uri: current.uri,
                takenAt: current.takenAt,
                resized: current.resized,
                attempts: current.attempts,
                nextAt: current.nextAt,
            };
            queue = queue.map((u) => (u.id === upload.id ? fresh : u));
            backoff(fresh);
        } else {
            backoff(current);
        }
    } finally {
        local?.release();
    }
}

let running = false;
let kicked = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function startOver(): void {
    queue = queue.map((u) => (sending(u) ? { ...u, attempts: 0, nextAt: 0 } : u));
    changed();
}

async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
        for (;;) {
            const now = Date.now();
            const next = queue.find((u) => sending(u) && u.nextAt <= now);
            if (!next) break;
            inFlight = next;
            notify();
            try {
                await send(next);
            } finally {
                inFlight = undefined;
                notify();
            }
            if (kicked) {
                kicked = false;
                startOver();
            }
        }
    } finally {
        running = false;
        const soonest = Math.min(...queue.filter(sending).map((u) => u.nextAt));
        if (Number.isFinite(soonest)) {
            timer = setTimeout(resumeUploads, Math.max(250, soonest - Date.now()));
        }
    }
}

export function resumeUploads(): void {
    if (timer) clearTimeout(timer);
    timer = undefined;
    pump().catch(() => null);
}

// The first try after a reconnect often fails while the network settles, so the backoff
// starts again from its shortest wait rather than the minute it had grown to.
function retryNow(): void {
    if (!queue.some(sending)) return;
    startOver();
    if (running) kicked = true;
    resumeUploads();
}

onForgetEvents((codes, keepPhotos) => {
    if (keepPhotos) {
        for (const code of codes) {
            storage.remove(leftKey(code));
            storage.remove(leftAtKey(code));
        }
        notify();
        return;
    }
    for (const upload of queue.filter((u) => codes.includes(u.code))) remove(upload);
    for (const code of codes) {
        drainedAt.delete(code);
        storage.remove(leftKey(code));
        storage.remove(leftAtKey(code));
        storage.remove(failedKey(code));
        storage.remove(keptKey(code));
        storage.remove(unreadableKey(code));
    }
    notify();
});

AppState.addEventListener("change", (state) => {
    if (state === "active") retryNow();
});

onReconnect(retryNow);
onAccountChange(() => {
    notify();
    retryNow();
});

export interface ShotsState {
    left: number | null | undefined;
    pending: number;
    retrying: boolean;
    retry: () => void;
    dismiss: (line: UploadLine) => void;
    failed: number;
    keptInPhotos: number;
    refused: number;
    unreadable: number;
    sending: boolean;
    drained: number;
}

function measure(code: string): ShotsState {
    const all = queue.filter((u) => u.code === code && belongs(u));
    const mine = all.filter(sending);
    const known = knownLeft(code);
    const unreserved = mine.filter((u) => !u.shotId).length;
    return {
        left: known === undefined || known === null ? known : Math.max(0, known - unreserved),
        pending: mine.length,
        retry: retryNow,
        dismiss: (line) => dismissLine(code, line),
        retrying: mine.some((u) => u.attempts > 0),
        failed: storage.getNumber(failedKey(code)) ?? 0,
        keptInPhotos: storage.getNumber(keptKey(code)) ?? 0,
        refused: all.length - mine.length,
        unreadable: storage.getNumber(unreadableKey(code)) ?? 0,
        sending: inFlight?.code === code && belongs(inFlight),
        drained: drainedAt.get(code) ?? 0,
    };
}

const snapshots = new Map<string, { version: number; state: ShotsState }>();

function snapshot(code: string): ShotsState {
    const cached = snapshots.get(code);
    if (cached?.version === version) return cached.state;
    const state = measure(code);
    snapshots.set(code, { version, state });
    return state;
}

export function useShots(code: string): ShotsState {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => snapshot(code),
        () => snapshot(code),
    );
}

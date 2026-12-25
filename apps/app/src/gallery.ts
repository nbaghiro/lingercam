import type { GalleryItem } from "@linger/core/shots";
import { Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import {
    api,
    asApiError,
    signedUrlExpiry,
    serverNow,
    onForgetEvents,
    storage,
    useOnForeground,
    type ApiError,
    type GalleryPage,
} from "@/api";
import { t } from "@/copy";
import { canSaveAll, photoSaver, PhotosDenied } from "@/save";

export interface GalleryState {
    first: GalleryPage | undefined;
    items: GalleryItem[];
    cursor: string | null;
    loading: boolean;
    error: ApiError | null;
    expiresAt: number | null;
}

const EMPTY: GalleryState = {
    first: undefined,
    items: [],
    cursor: null,
    loading: false,
    error: null,
    expiresAt: null,
};
const galleries = new Map<string, GalleryState>();
const listeners = new Set<() => void>();

function emit(): void {
    for (const listener of listeners) listener();
}

function keyOf(code: string, guest?: string): string {
    return guest ? `${code}~${guest}` : code;
}

function codeOf(key: string): string {
    return key.split("~")[0] ?? key;
}

function read(key: string): GalleryState {
    return galleries.get(key) ?? EMPTY;
}

function setGallery(key: string, patch: Partial<GalleryState>): void {
    const code = codeOf(key);
    const hidden = new Set(hiddenPeople(code));
    const items = patch.items?.filter((item) => !hidden.has(item.photographer.id));
    galleries.set(key, { ...read(key), ...patch, ...(items ? { items } : {}) });
    emit();
}

const hiddenKey = (code: string) => `hiddenPeople:${code}`;

function hiddenPeople(code: string): string[] {
    try {
        const raw = storage.getString(hiddenKey(code));
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
    } catch {
        return [];
    }
}

export function isHiddenPerson(code: string, guestId: string): boolean {
    return hiddenPeople(code).includes(guestId);
}

export function hidePerson(code: string, guestId: string): void {
    storage.set(hiddenKey(code), JSON.stringify([...new Set([...hiddenPeople(code), guestId])]));
    eachGallery(code, (state) => {
        const items = state.items.filter((item) => item.photographer.id !== guestId);
        const gone = state.items.length - items.length;
        const first =
            state.first?.kind === "photos"
                ? {
                      ...state.first,
                      total: Math.max(0, state.first.total - gone),
                      photographers: state.cursor
                          ? state.first.photographers
                          : new Set(items.map((item) => item.photographer.id)).size,
                  }
                : state.first;
        return { first, items };
    });
    for (const [key, state] of galleries) {
        if (codeOf(key) === code && (state.cursor || state.loading))
            refreshGallery(code, key.split("~")[1]).catch(() => null);
    }
}

export function forgetGallery(code: string): void {
    for (const key of galleries.keys())
        if (codeOf(key) === code) {
            nextGeneration(key);
            renewals.delete(key);
            galleries.delete(key);
        }
    rolls.delete(code);
    emit();
}

export function earliestExpiry(items: readonly GalleryItem[]): number | null {
    let earliest: number | null = null;
    for (const item of items) {
        for (const url of [item.url, item.thumbUrl]) {
            const at = signedUrlExpiry(url);
            if (at !== null && (earliest === null || at < earliest)) earliest = at;
        }
    }
    return earliest;
}

function photosOf(page: GalleryPage) {
    return page.kind === "photos"
        ? { items: page.items, cursor: page.nextCursor }
        : { items: [], cursor: null };
}

const generations = new Map<string, number>();

function nextGeneration(key: string): number {
    const generation = (generations.get(key) ?? 0) + 1;
    generations.set(key, generation);
    return generation;
}

export async function refreshGallery(code: string, guest?: string): Promise<void> {
    const key = keyOf(code, guest);
    const generation = nextGeneration(key);
    setGallery(key, { loading: true });
    try {
        const { first: page, items, cursor } = await fetchPages(code, guest, 1);
        if (generations.get(key) !== generation) return;

        setGallery(key, {
            first: page,
            items,
            cursor,
            loading: false,
            error: null,
            expiresAt: earliestExpiry(items),
        });
    } catch (error) {
        if (generations.get(key) !== generation) return;
        setGallery(key, { loading: false, error: asApiError(error) });
    }
}

export async function loadMoreGallery(code: string, guest?: string): Promise<void> {
    const key = keyOf(code, guest);
    const start = read(key);
    if (start.loading || !start.cursor) return;
    const generation = generations.get(key) ?? 0;
    setGallery(key, { loading: true });
    try {
        const page = await api.guest.gallery(code, start.cursor, guest);
        if (generations.get(key) !== generation) return;
        if (page.kind !== "photos") {
            setGallery(key, { first: page, items: [], cursor: null, loading: false });
            return;
        }
        const current = read(key);
        const seen = new Set(current.items.map((item) => item.id));
        const added = page.items.filter((item) => !seen.has(item.id));
        const pageExpiry = earliestExpiry(added);
        setGallery(key, {
            items: [...current.items, ...added],
            cursor: page.nextCursor,
            loading: false,
            error: null,
            expiresAt:
                current.expiresAt === null
                    ? pageExpiry
                    : Math.min(current.expiresAt, pageExpiry ?? current.expiresAt),
        });
    } catch (error) {
        if (generations.get(key) !== generation) return;
        setGallery(key, { loading: false, error: asApiError(error) });
    }
}

async function fetchPages(
    code: string,
    guest: string | undefined,
    count: number,
    cancelled?: () => boolean,
): Promise<{ first: GalleryPage; items: GalleryItem[]; cursor: string | null }> {
    const first = await api.guest.gallery(code, undefined, guest);
    const items: GalleryItem[] = [];
    const ids = new Set<string>();
    const cursors = new Set<string>();
    const hidden = new Set(hiddenPeople(code));
    let page = first;
    let cursor: string | null;
    for (;;) {
        const next = photosOf(page);
        for (const item of next.items) {
            if (!ids.has(item.id) && !hidden.has(item.photographer.id)) items.push(item);
            ids.add(item.id);
        }
        cursor = next.cursor;
        if (!cursor || (!hidden.size && items.length >= count) || cancelled?.()) break;
        if (cursors.has(cursor)) throw new Error("Repeated gallery cursor");
        cursors.add(cursor);
        page = await api.guest.gallery(code, cursor, guest);
        if (page.kind !== "photos") return { first: page, items: [], cursor: null };
    }
    if (hidden.size && first.kind === "photos")
        return {
            first: {
                ...first,
                items,
                total: items.length,
                photographers: new Set(items.map((item) => item.photographer.id)).size,
                nextCursor: cursor,
            },
            items,
            cursor,
        };
    return { first, items, cursor };
}

/** Loads the gallery again without losing the pages already scrolled through. */
export async function renewGallery(code: string, guest?: string): Promise<void> {
    const key = keyOf(code, guest);
    const before = read(key);
    if (!before.first) return refreshGallery(code, guest);
    const generation = nextGeneration(key);
    try {
        const fresh = await fetchPages(code, guest, before.items.length);
        if (generations.get(key) !== generation) return;
        setGallery(key, {
            first: fresh.first,
            items: fresh.items,
            cursor: fresh.cursor,
            loading: false,
            error: null,
            expiresAt: earliestExpiry(fresh.items),
        });
    } catch (error) {
        if (generations.get(key) !== generation) return;
        setGallery(key, { loading: false, error: asApiError(error) });
    }
}

export const RENEW_BEFORE_MS = 10 * 60_000;

const renewals = new Map<string, Promise<void>>();

export function useFreshGallery(code: string, guest?: string | null): void {
    const key = keyOf(code, guest ?? undefined);
    const state = useGallery(code, guest ?? undefined);
    const expiresAt = guest === null ? null : state.expiresAt;
    const renewIfDue = useCallback(() => {
        const current = read(key);
        if (
            guest === null ||
            current.loading ||
            current.expiresAt === null ||
            current.expiresAt - serverNow().getTime() > RENEW_BEFORE_MS ||
            renewals.has(key)
        )
            return;
        const run = renewGallery(code, guest).finally(() => {
            if (renewals.get(key) === run) renewals.delete(key);
        });
        renewals.set(key, run);
    }, [code, guest, key]);
    useFocusEffect(renewIfDue);
    useOnForeground(renewIfDue);
    useEffect(() => {
        if (expiresAt === null || state.loading) return;
        const id = setTimeout(
            renewIfDue,
            Math.max(
                state.error ? 30000 : 1000,
                expiresAt - RENEW_BEFORE_MS - serverNow().getTime(),
            ),
        );
        return () => clearTimeout(id);
    }, [expiresAt, state.error, state.loading, renewIfDue]);
}

function eachGallery(code: string, change: (state: GalleryState) => Partial<GalleryState>): void {
    for (const [key, state] of galleries) {
        if (codeOf(key) === code) galleries.set(key, { ...state, ...change(state) });
    }
    emit();
}

export function patchPhoto(code: string, id: string, patch: Partial<GalleryItem>): void {
    eachGallery(code, (state) => ({
        items: state.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
}

export function removePhoto(code: string, id: string): void {
    eachGallery(code, (state) => {
        if (!state.items.some((item) => item.id === id)) return {};
        const first =
            state.first?.kind === "photos"
                ? { ...state.first, total: Math.max(0, state.first.total - 1) }
                : state.first;
        return { first, items: state.items.filter((item) => item.id !== id) };
    });
}

export function useGallery(code: string, guest?: string): GalleryState {
    const key = keyOf(code, guest);
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => read(key),
        () => read(key),
    );
}

export interface RollOwner {
    id: string;
    name: string;
}

const rolls = new Map<string, RollOwner | null>();
onForgetEvents((codes) => {
    for (const code of codes) {
        stopSaving(code);
        saveRuns.delete(code);
        storage.remove(hiddenKey(code));
        forgetGallery(code);
    }
});

export function showRoll(code: string, owner: RollOwner | null): void {
    rolls.set(code, owner);
    emit();
}

export function useRoll(code: string): RollOwner | null {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => rolls.get(code) ?? null,
        () => rolls.get(code) ?? null,
    );
}

export type SaveAllStatus =
    | { state: "idle" }
    | { state: "saving"; done: number; total: number }
    | { state: "done"; saved: number; total: number; sizeNote: boolean }
    | { state: "stopped"; saved: number; total: number }
    | { state: "denied" }
    | { state: "unavailable" }
    | { state: "failed"; code: string };

const IDLE: SaveAllStatus = { state: "idle" };
const saveRuns = new Map<string, SaveAllStatus>();
const stopping = new Set<string>();
const SIZE_NOTED = "save-size-noted";

function setSaveRun(code: string, status: SaveAllStatus): void {
    saveRuns.set(code, status);
    emit();
}

export async function saveWholeGallery(code: string, album: string): Promise<void> {
    const running = saveRuns.get(code);
    if (running?.state === "saving") return;
    if (!canSaveAll()) {
        setSaveRun(code, { state: "unavailable" });
        return;
    }
    stopping.delete(code);
    setSaveRun(code, { state: "saving", done: 0, total: read(code).first?.total ?? 0 });

    let saver: Awaited<ReturnType<typeof photoSaver>>;
    try {
        saver = await photoSaver(album);
    } catch (error) {
        setSaveRun(
            code,
            error instanceof PhotosDenied ? { state: "denied" } : { state: "failed", code: "" },
        );
        return;
    }

    let items: (GalleryItem | undefined)[];
    let total: number;
    try {
        const snapshot = await fetchPages(code, undefined, Infinity, () => stopping.has(code));
        if (stopping.delete(code)) {
            if (saveRuns.has(code))
                setSaveRun(code, { state: "stopped", saved: 0, total: snapshot.first.total });
            return;
        }
        if (snapshot.first.kind !== "photos") throw new Error("Photos unavailable");
        items = snapshot.items;
        total = hiddenPeople(code).length
            ? items.length
            : Math.max(items.length, snapshot.first.total);
    } catch (error) {
        setSaveRun(code, { state: "failed", code: asApiError(error).code });
        return;
    }

    const finish = () => {
        try {
            saver.finish?.();
            return true;
        } catch {
            setSaveRun(code, { state: "failed", code: "" });
            return false;
        }
    };
    let saved = 0;
    for (let i = 0; i < items.length; i++) {
        if (stopping.has(code)) {
            stopping.delete(code);
            if (saveRuns.has(code) && finish())
                setSaveRun(code, { state: "stopped", saved, total });
            return;
        }
        let item = items[i];
        if (!item) continue;
        const expiry = signedUrlExpiry(item.url);
        if (expiry !== null && expiry - serverNow().getTime() < 2 * 60_000) {
            try {
                const fresh = (
                    await fetchPages(code, undefined, Infinity, () => stopping.has(code))
                ).items;
                const byId = new Map(fresh.map((photo) => [photo.id, photo]));
                items = items.map((photo) => photo && byId.get(photo.id));
                item = items[i];
                if (!item) continue;
            } catch {
                // Try the old URL; if it has lapsed, the photo counts as not saved.
            }
        }
        try {
            if (stopping.has(code)) {
                if (saveRuns.has(code) && finish())
                    setSaveRun(code, { state: "stopped", saved, total });
                return;
            }
            if (item && !isHiddenPerson(code, item.photographer.id)) await saver.add(item.url);
            else continue;
            saved += 1;
        } catch {
            // Counted in the summary as a photo that couldn't be saved.
        }
        if (!saveRuns.has(code)) return;
        setSaveRun(code, { state: "saving", done: i + 1, total });
    }

    if (!finish()) return;
    const sizeNote = !(storage.getBoolean(SIZE_NOTED) ?? false);
    if (sizeNote && saved > 0) storage.set(SIZE_NOTED, true);
    setSaveRun(code, { state: "done", saved, total, sizeNote: sizeNote && saved > 0 });
}

export function stopSaving(code: string): void {
    if (saveRuns.get(code)?.state === "saving") stopping.add(code);
}

export function useSaveAll(code: string): SaveAllStatus {
    return useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => saveRuns.get(code) ?? IDLE,
        () => saveRuns.get(code) ?? IDLE,
    );
}

export function saveAllLine(status: SaveAllStatus): string | null {
    switch (status.state) {
        case "idle":
            return null;
        case "saving":
            return t("event.downloading", { done: status.done, total: status.total });
        case "done": {
            const result =
                status.saved === status.total
                    ? t(Platform.OS === "web" ? "event.zipped" : "event.downloaded", {
                          count: status.saved,
                      })
                    : t("save.partial", {
                          saved: status.saved,
                          total: status.total,
                          failed: status.total - status.saved,
                      });
            return status.sizeNote ? `${result} ${t("save.size")}` : result;
        }
        case "stopped":
            return t(Platform.OS === "web" ? "event.zipped" : "event.downloaded", {
                count: status.saved,
            });
        case "denied":
            return t("save.denied");
        case "unavailable":
            return t("save.webPhone");
        case "failed":
            return status.code ? t("event.loadFailed") : t("photo.saveFailed");
    }
}

export function sizeNoteOnce(): string | null {
    if (storage.getBoolean(SIZE_NOTED) ?? false) return null;
    storage.set(SIZE_NOTED, true);
    return t("save.size");
}

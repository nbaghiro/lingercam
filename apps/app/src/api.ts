import {
    Event,
    EventSummary,
    normalizeJoinCode,
    Guest,
    Person,
    type EventSettings,
    type EventSettingsPatch,
} from "@linger/core/events";
import type { TierId } from "@linger/core/pricing";
import { GalleryPage, Highlights, Shot, type HighlightsFor } from "@linger/core/shots";
import { getAndroidId } from "expo-application";
import { randomUUID } from "expo-crypto";
import { File } from "expo-file-system";
import * as Notifications from "expo-notifications";
import { useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { createMMKV } from "react-native-mmkv";
import { z } from "zod";

const LOCAL_API = Platform.OS === "android" ? "http://10.0.2.2:8171" : "http://localhost:8171";

export const API_URL = process.env.EXPO_PUBLIC_API_URL || LOCAL_API;
export const JOIN_URL = process.env.EXPO_PUBLIC_JOIN_URL || "http://localhost:8173";
export const SITE_URL = process.env.EXPO_PUBLIC_SITE_URL || "http://localhost:8170";

export function joinLink(code: string): string {
    return __DEV__ ? `${JOIN_URL}/j/${code}` : `${JOIN_URL}/${code}`;
}

export function calendarLink(code: string): string {
    return `${API_URL}/v1/e/${code}/calendar.ics`;
}

export function siteLink(path: "privacy" | "terms" | "support" | "delete-account"): string {
    return `${SITE_URL}/${path}/`;
}

export const Host = z.object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    createdAt: z.string(),
});
export type Host = z.infer<typeof Host>;

const SessionResponse = z.object({ session: z.string(), host: Host });
export type Session = z.infer<typeof SessionResponse>;

/** `sends` is false while the server has no way to send pushes to this phone. */
const PushStored = z.object({ sends: z.boolean().default(false) });

const HostEnvelope = z.object({ host: Host }).transform((r) => r.host);

const GuestResponse = z.object({
    guest: Guest,
    shotsLeft: z.number().int().nullable(),
    returned: z.number().int().optional(),
});
export type GuestResponse = z.infer<typeof GuestResponse>;

const PeopleResponse = z.object({
    people: z.array(Person),
    /** The counts and faces cover only the viewer's photos: the rest are for the host. */
    ownOnly: z.boolean().default(false),
    guestLimit: z.number().int().nullable(),
});
export type People = z.infer<typeof PeopleResponse>;

const Reservation = z.object({
    shotId: z.string(),
    uploadUrl: z.string(),
    shotsLeft: z.number().int().nullable(),
});
export type Reservation = z.infer<typeof Reservation>;

const LikeResponse = z.object({ liked: z.boolean(), likes: z.number().int() });

const CoverUpload = z.object({
    version: z.int().nonnegative(),
    uploadUrl: z.string(),
    coverUrl: z.string().nullable(),
});

const Checkout = z.object({ url: z.string() });

const ShotEnvelope = z.object({ shot: Shot }).transform((r) => r.shot);
const ReportResponse = z.object({ reported: z.boolean(), hidden: z.boolean().optional() });

const Ok = z.unknown();
const EmailResponse = z.object({ email: z.string().nullable() });

export class ApiError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

/** The device has no place in the event: it never joined, or the host removed it. */
export function notInEvent(code: string | undefined): boolean {
    return code === "not-joined" || code === "removed";
}

export function asApiError(error: unknown): ApiError {
    if (error instanceof ApiError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new ApiError(0, "network", message);
}

export const storage = createMMKV({ id: "linger" });

const DEVICE_KEY = "device";
export const PUSH_KEY = "push";

const KEYCHAIN_DEVICE = "linger.device";
const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions = {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

let device: string | undefined;

function readKeychainDevice(): string | null {
    try {
        return SecureStore.getItem(KEYCHAIN_DEVICE, KEYCHAIN_OPTIONS);
    } catch {
        return null;
    }
}

/**
 * Android clears the keystore on uninstall, so a fresh install starts from ANDROID_ID: the same
 * across reinstalls of this app, and different for every app signed with another key.
 */
function androidDevice(): string | null {
    if (Platform.OS !== "android") return null;
    try {
        const id = getAndroidId();
        return /^[0-9a-f]{1,16}$/i.test(id)
            ? `android-${id.toLowerCase().padStart(16, "0")}`
            : null;
    } catch {
        return null;
    }
}

export function deviceId(): string {
    if (device) return device;
    const local = storage.getString(DEVICE_KEY);
    const kept = Platform.OS === "web" ? null : readKeychainDevice();
    device = kept ?? local ?? androidDevice() ?? randomUUID();
    if (Platform.OS !== "web" && kept !== device) {
        try {
            SecureStore.setItem(KEYCHAIN_DEVICE, device, KEYCHAIN_OPTIONS);
        } catch {
            // The MMKV copy still works until the next reinstall.
        }
    }
    if (local !== device) storage.set(DEVICE_KEY, device);
    return device;
}

const SESSION_KEY = "linger.session";

const secret = {
    async get(): Promise<string | null> {
        if (Platform.OS === "web") return globalThis.localStorage?.getItem(SESSION_KEY) ?? null;
        return SecureStore.getItemAsync(SESSION_KEY);
    },
    async set(value: string): Promise<void> {
        if (Platform.OS === "web") return globalThis.localStorage?.setItem(SESSION_KEY, value);
        return SecureStore.setItemAsync(SESSION_KEY, value);
    },
    async remove(): Promise<void> {
        if (Platform.OS === "web") return globalThis.localStorage?.removeItem(SESSION_KEY);
        return SecureStore.deleteItemAsync(SESSION_KEY);
    },
};

let current: Session | null | undefined;
let loading: Promise<void> | null = null;
let signedOut = false;
const listeners = new Set<() => void>();
const accountListeners = new Set<() => void>();

/** Calls `listener` when a different host, or no one, is signed in on this device. */
export function onAccountChange(listener: () => void): () => void {
    accountListeners.add(listener);
    return () => accountListeners.delete(listener);
}

function publish(next: Session | null): void {
    current = next;
    for (const listener of listeners) listener();
}

function subscribeSession(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function loadSession(): Promise<void> {
    loading ??= secret
        .get()
        .then((raw) => {
            const parsed = raw ? SessionResponse.safeParse(JSON.parse(raw)) : null;
            publish(parsed?.success ? parsed.data : null);
            // The splash can give up waiting, and the list was then asked for as no one.
            if (current) invalidate("joined");
        })
        .catch(() => publish(null));
    return loading;
}

async function saveSession(next: Session | null): Promise<void> {
    const changed = current?.host.id !== next?.host.id;
    if (current && changed) forgetCached(`events:${current.host.id}`);
    publish(next);
    if (changed) {
        // What an event shows depends on who is looking.
        for (const listener of accountListeners) listener();
        for (const prefix of ["summary:", "me:", "people:", "highlights:", "joined"])
            invalidate(prefix);
    }
    if (next) await secret.set(JSON.stringify(next));
    else await secret.remove();
}

export function currentHostId(): string | null {
    return current?.host.id ?? null;
}

export function useSession(): Session | null | undefined {
    return useSyncExternalStore(
        subscribeSession,
        () => current,
        () => current,
    );
}

export function useSignedOutNotice(): boolean {
    return useSyncExternalStore(
        subscribeSession,
        () => signedOut,
        () => signedOut,
    );
}

export function dismissSignedOutNotice(): void {
    if (!signedOut) return;
    signedOut = false;
    for (const listener of listeners) listener();
}

const CLOCK_KEY = "clockOffset";

function storedOffset(): number {
    try {
        const kept = storage.getNumber(CLOCK_KEY);
        return kept !== undefined && Number.isFinite(kept) ? kept : 0;
    } catch {
        return 0;
    }
}

let clockOffset = storedOffset();

function noteServerTime(response: Response, sentAt: number): void {
    const header = response.headers.get("date");
    const server = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(server)) return;
    const receivedAt = Date.now();
    const offset = server + 500 - (sentAt + receivedAt) / 2;
    const moved = Math.abs(offset - clockOffset) > 1000;
    clockOffset = offset;
    if (!moved) return;
    try {
        storage.set(CLOCK_KEY, Math.round(offset));
    } catch {
        // Browser storage can be full; the offset still holds for this visit.
    }
}

export function serverNow(): Date {
    return new Date(Date.now() + clockOffset);
}

const API_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 90_000;

interface RequestOptions<T extends z.ZodType> {
    body?: unknown;
    query?: Record<string, string | undefined>;
    schema: T;
}

async function fetchWithin(url: string, init: RequestInit, ms: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
        if (controller.signal.aborted) {
            throw new ApiError(0, "timeout", `No response within ${ms / 1000} s.`);
        }
        throw asApiError(error);
    } finally {
        clearTimeout(timer);
    }
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
    if (!text) return { ok: true, value: null };
    try {
        return { ok: true, value: JSON.parse(text) };
    } catch {
        return { ok: false };
    }
}

const ProblemBody = z.object({ code: z.string(), message: z.string() });

async function request<T extends z.ZodType>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    { body, query, schema }: RequestOptions<T>,
): Promise<z.infer<T>> {
    const headers: Record<string, string> = { Accept: "application/json", "X-Device": deviceId() };
    const run = __DEV__ && storage.getString("maestroRun");
    if (run) headers["X-Maestro"] = run;
    if (current) headers.Authorization = `Bearer ${current.session}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
        if (value !== undefined) search.set(key, value);
    }
    const qs = search.size > 0 ? `?${search.toString()}` : "";

    const sentAt = Date.now();
    const response = await fetchWithin(
        `${API_URL}${path}${qs}`,
        { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
        API_TIMEOUT_MS,
    );
    noteServerTime(response, sentAt);

    let text: string;
    try {
        text = await response.text();
    } catch (error) {
        throw asApiError(error);
    }
    const json = parseJson(text);
    if (!response.ok) {
        const problem = json.ok ? ProblemBody.safeParse(json.value) : null;
        const code = problem?.success ? problem.data.code : "http";
        if (
            response.status === 401 &&
            current &&
            !path.startsWith("/v1/auth/demo") &&
            code !== "no-device"
        ) {
            signedOut = path !== "/v1/auth/sign-out";
            await saveSession(null);
        }
        throw problem?.success
            ? new ApiError(response.status, code, problem.data.message)
            : new ApiError(response.status, "http", `Request failed with ${response.status}`);
    }
    if (!json.ok) {
        throw new ApiError(response.status, "bad-response", `${path} didn't return JSON.`);
    }
    const parsed = schema.safeParse(json.value);
    if (!parsed.success) {
        throw new ApiError(response.status, "bad-response", `${path}: ${parsed.error.message}`);
    }
    return parsed.data;
}

const EventEnvelope = z.object({ event: Event }).transform((r) => r.event);
const EventsEnvelope = z.object({ events: z.array(Event) }).transform((r) => r.events);
const SummaryEnvelope = z.object({ event: EventSummary }).transform((r) => r.event);
const SummariesEnvelope = z.object({ events: z.array(EventSummary) }).transform((r) => r.events);

export type { Event, EventSummary, Guest, GalleryPage, Person, Shot };

export const api = {
    auth: {
        start: (email: string) =>
            request("POST", "/v1/auth/email/start", { body: { email }, schema: Ok }),
        async verify(email: string, code: string): Promise<Session> {
            const { isNew, ...session } = await request("POST", "/v1/auth/email/verify", {
                body: { email, code },
                schema: SessionResponse.extend({ isNew: z.boolean().optional() }),
            });
            if (isNew) storage.set("nameNewHost", session.host.id);
            else storage.remove("nameNewHost");
            await saveSession(session);
            return session;
        },
        async demo(as?: "new" | "half"): Promise<Session> {
            const path = as ? `/v1/auth/demo?as=${as}` : "/v1/auth/demo";
            const session = await request("POST", path, { schema: SessionResponse });
            await saveSession(session);
            return session;
        },
        demoGuest: (leave = false) =>
            request("POST", leave ? "/v1/auth/demo-guest?leave=1" : "/v1/auth/demo-guest", {
                schema: z.object({ codes: z.array(z.string()) }),
            }),
        endSession: () => request("POST", "/v1/auth/sign-out", { schema: Ok }),
        async signOut(): Promise<void> {
            await api.auth.endSession().catch(() => null);
            storage.remove(PUSH_KEY);
            await saveSession(null);
        },
    },

    me: {
        get: () => request("GET", "/v1/me", { schema: HostEnvelope }),
        async rename(name: string): Promise<Host> {
            const host = await request("PATCH", "/v1/me", { body: { name }, schema: HostEnvelope });
            if (current) await saveSession({ ...current, host });
            return host;
        },
        async delete(): Promise<true> {
            const { codes } = await request("DELETE", "/v1/me?include=codes", {
                schema: z.object({ codes: z.array(z.string()) }),
            });
            await forgetEvents(codes);
            await saveSession(null);
            return true;
        },
    },

    events: {
        list: () => request("GET", "/v1/events", { schema: EventsEnvelope }),
        get: (id: string) => request("GET", `/v1/events/${id}`, { schema: EventEnvelope }),
        create: (settings: EventSettings) =>
            request("POST", "/v1/events", { body: settings, schema: EventEnvelope }),
        update: (id: string, patch: EventSettingsPatch) =>
            request("PATCH", `/v1/events/${id}`, { body: patch, schema: EventEnvelope }),
        cover: (id: string, uploadId: string) =>
            request("POST", `/v1/events/${id}/cover`, {
                body: { contentType: "image/jpeg", uploadId },
                schema: CoverUpload,
            }),
        coverDone: (id: string, uploadId: string, version: number) =>
            request("POST", `/v1/events/${id}/cover/done`, {
                body: { uploadId, version },
                schema: EventEnvelope,
            }),
        removeCover: (id: string) =>
            request("DELETE", `/v1/events/${id}/cover`, { schema: EventEnvelope }),
        live: (id: string) => request("POST", `/v1/events/${id}/live`, { schema: EventEnvelope }),
        removeGuest: (id: string, guestId: string) =>
            request("DELETE", `/v1/events/${id}/guests/${guestId}`, { schema: Ok }),
        end: (id: string) => request("POST", `/v1/events/${id}/end`, { schema: EventEnvelope }),
        async delete(id: string, code: string): Promise<void> {
            await request("DELETE", `/v1/events/${id}`, { schema: Ok });
            await forgetEvents([code]);
        },
    },

    guest: {
        summary: (code: string) => request("GET", `/v1/e/${code}`, { schema: SummaryEnvelope }),
        joined: () => request("GET", "/v1/joined", { schema: SummariesEnvelope }),
        join: (code: string, name: string) =>
            request("POST", `/v1/e/${code}/join`, {
                body: { name, device: deviceId() },
                schema: GuestResponse.extend({ event: EventSummary.optional() }),
            }),
        me: (code: string) => request("GET", `/v1/e/${code}/me`, { schema: GuestResponse }),
        gallery: (code: string, cursor?: string, guest?: string) =>
            request("GET", `/v1/e/${code}/gallery`, {
                query: { cursor, guest },
                schema: GalleryPage,
            }),
        highlights: (code: string, purpose: HighlightsFor, ids?: string[]) =>
            request("GET", `/v1/e/${code}/highlights`, {
                query: { for: purpose, ids: ids?.join(",") },
                schema: Highlights,
            }),
        people: (code: string) =>
            request("GET", `/v1/e/${code}/people`, { schema: PeopleResponse }),
        reserveShot: (code: string, takenAt: string, clientId: string) =>
            request("POST", `/v1/e/${code}/shots`, {
                body: { takenAt, clientId },
                schema: Reservation,
            }),
        email: (code: string, email: string | null) =>
            request("POST", `/v1/e/${code}/email`, { body: { email }, schema: EmailResponse }),
        sendRestore: (code: string, email: string) =>
            request("POST", `/v1/e/${code}/restore/send`, { body: { email }, schema: Ok }),
        restore: (code: string, token: string) =>
            request("POST", `/v1/e/${code}/restore`, {
                body: { token, device: deviceId() },
                schema: GuestResponse,
            }),
    },

    shots: {
        confirm: (id: string) =>
            request("POST", `/v1/shots/${id}/confirm`, { schema: ShotEnvelope }),
        like: (id: string) => request("POST", `/v1/shots/${id}/like`, { schema: LikeResponse }),
        report: (id: string) =>
            request("POST", `/v1/shots/${id}/report`, { schema: ReportResponse }),
        hide: (id: string, hidden: boolean) =>
            request("POST", `/v1/shots/${id}/hide`, { body: { hidden }, schema: ShotEnvelope }),
        remove: (id: string) => request("DELETE", `/v1/shots/${id}`, { schema: Ok }),
    },

    push: (token: string) => request("POST", "/v1/push", { body: { token }, schema: PushStored }),

    billing: {
        claim: (eventId: string, productId: string, transactionId: string) =>
            request("POST", "/v1/billing/claim", {
                body: { eventId, productId, transactionId },
                schema: EventEnvelope,
            }),
        checkout: (eventId: string, tier: TierId, unlimitedShots: boolean) =>
            request("POST", "/v1/billing/checkout", {
                body: { eventId, tier, unlimitedShots },
                schema: Checkout,
            }),
        devClaim: (eventId: string, productId: string) =>
            request("POST", "/v1/billing/dev-claim", {
                body: { eventId, productId },
                schema: EventEnvelope,
            }),
    },
};

export async function uploadFile(
    uploadUrl: string,
    uri: string,
    contentType: string,
): Promise<void> {
    const fromDisk =
        Platform.OS !== "web" && uri.startsWith("file:")
            ? await uploadFromDisk(uploadUrl, uri, contentType).catch((error: unknown) => {
                  if (asApiError(error).code === "timeout") throw error;
                  return null;
              })
            : null;
    let status = fromDisk;
    if (status === null) {
        const blob = await (await fetch(uri)).blob();
        const response = await fetchWithin(
            uploadUrl,
            { method: "PUT", headers: { "Content-Type": contentType }, body: blob },
            UPLOAD_TIMEOUT_MS,
        );
        status = response.status;
    }
    if (status < 200 || status >= 300) {
        throw new ApiError(status, "upload-failed", "The photo didn't upload.");
    }
}

// Streams the file natively: fetch().blob() copies it through base64 first, so it's only the
// fallback when the native upload itself fails.
async function uploadFromDisk(uploadUrl: string, uri: string, contentType: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
    try {
        const result = await new File(uri).upload(uploadUrl, {
            httpMethod: "PUT",
            headers: { "Content-Type": contentType },
            mimeType: contentType,
            // iOS's default background session waits for a connection instead of failing.
            sessionType: "foreground",
            signal: controller.signal,
        });
        return result.status;
    } catch (error) {
        if (controller.signal.aborted) {
            throw new ApiError(0, "timeout", `No response within ${UPLOAD_TIMEOUT_MS / 1000} s.`);
        }
        throw asApiError(error);
    } finally {
        clearTimeout(timer);
    }
}

export function signedUrlExpiry(url: string): number | null {
    const query = url.split("?")[1];
    if (!query) return null;
    const params = new URLSearchParams(query);
    const date = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(
        params.get("X-Amz-Date") ?? "",
    );
    const seconds = Number(params.get("X-Amz-Expires"));
    if (!date || !Number.isFinite(seconds)) return null;
    const [, y, mo, d, h, mi, s] = date.map(Number);
    return Date.UTC(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, mi ?? 0, s ?? 0) + seconds * 1000;
}

type Forget = (codes: readonly string[], keepPhotos: boolean) => void;

const forgetters = new Set<Forget>();

export function onForgetEvents(forget: Forget): () => void {
    forgetters.add(forget);
    return () => forgetters.delete(forget);
}

export async function forgetGoneEvent(code: string): Promise<void> {
    await forgetEvents([code], true);
}

async function forgetEvents(codes: readonly string[], gone = false): Promise<void> {
    for (const code of codes) {
        storage.remove(`moment:${code}`);
        storage.remove(`reminder:${code}`);
        if (!gone) forgetCached(`summary:${code}`);
        forgetCached(`me:${code}`);
        forgetCached(`people:${code}`);
        forgetCached(`highlights:moment:${code}`);
        if (Platform.OS !== "web") {
            await Notifications.cancelScheduledNotificationAsync(`reveal-${code}`).catch(
                () => null,
            );
        }
    }
    forgetJoined(codes);
    for (const forget of forgetters) forget(codes, gone);
}

function forgetJoined(codes: readonly string[]): void {
    const events = cached<EventSummary[]>("joined");
    if (events) {
        const remaining = events.filter((event) => !codes.includes(event.code));
        if (remaining.length === events.length) return;
        setCached("joined", remaining);
    }
    invalidate("joined");
}

const FRESH_MS = 30_000;
const PERSISTED = /^(summary:|me:|joined$)/;
const persistKey = (key: string) => `cache:${key}`;

interface Entry {
    data: unknown;
    loadedAt: number;
    error: ApiError | null;
    loading: boolean;
}

const EMPTY_ENTRY: Entry = { data: undefined, loadedAt: 0, error: null, loading: false };
const entries = new Map<string, Entry>();
const keyListeners = new Map<string, Set<() => void>>();
const loaders = new Map<string, () => Promise<unknown>>();
const inFlight = new Map<string, Promise<void>>();
const users = new Map<string, number>();

function entryOf(key: string): Entry {
    const known = entries.get(key);
    if (known) return known;
    let entry = EMPTY_ENTRY;
    if (PERSISTED.test(key)) {
        try {
            const raw = storage.getString(persistKey(key));
            if (raw) {
                const value: unknown = JSON.parse(raw);
                const data = key === "joined" ? SummariesEnvelope.parse({ events: value }) : value;
                entry = { ...EMPTY_ENTRY, data, loadedAt: 1 };
            }
        } catch {
            entry = EMPTY_ENTRY;
        }
    }
    entries.set(key, entry);
    return entry;
}

function setEntry(key: string, patch: Partial<Entry>): void {
    entries.set(key, { ...entryOf(key), ...patch });
    if (patch.data !== undefined && PERSISTED.test(key)) {
        try {
            storage.set(persistKey(key), JSON.stringify(patch.data));
        } catch {
            // Browser storage can be full; the copy in memory still works for this visit.
        }
    }
    for (const listener of keyListeners.get(key) ?? []) listener();
}

function fetchKey(key: string): Promise<void> {
    const running = inFlight.get(key);
    if (running) return running;
    const load = loaders.get(key);
    if (!load) return Promise.resolve();
    const previous = entryOf(key);
    const deleted =
        key.startsWith("summary:") &&
        previous.data !== undefined &&
        (previous.error?.code === "gone" || previous.error?.code === "not-found")
            ? previous.error
            : null;
    setEntry(key, { loading: true, error: deleted });
    // The data is as old as the request: the server may have read it before a later change.
    const asked = Date.now();
    const run: Promise<void> = load()
        .then(
            (data) => {
                if (inFlight.get(key) !== run) return;
                setEntry(key, { data, loadedAt: asked, error: null, loading: false });
                if (key.startsWith("summary:")) {
                    const event = cached<EventSummary>(key);
                    if (event?.viewer.role === "none") forgetJoined([event.code]);
                }
            },
            (error: unknown) => {
                if (inFlight.get(key) === run)
                    setEntry(key, { error: deleted ?? asApiError(error), loading: false });
            },
        )
        .finally(() => {
            if (inFlight.get(key) === run) inFlight.delete(key);
        });
    inFlight.set(key, run);
    return run;
}

function refreshIfOld(key: string): void {
    if (Date.now() - entryOf(key).loadedAt >= FRESH_MS) fetchKey(key).catch(() => null);
}

export function cached<T>(key: string): T | undefined {
    return entryOf(key).data as T | undefined;
}

export function setCached<T>(key: string, data: T): void {
    inFlight.delete(key);
    setEntry(key, { data, loadedAt: Date.now(), error: null, loading: false });
}

export async function refreshSummary(code: string): Promise<EventSummary | undefined> {
    const key = `summary:${code}`;
    inFlight.delete(key);
    await fetchKey(key);
    const entry = entryOf(key);
    return entry.error || entry.loading ? undefined : cached<EventSummary>(key);
}

export function invalidate(prefix: string): void {
    for (const key of entries.keys()) {
        if (!key.startsWith(prefix)) continue;
        inFlight.delete(key);
        if ((users.get(key) ?? 0) > 0) fetchKey(key).catch(() => null);
        else setEntry(key, { loadedAt: Math.min(entryOf(key).loadedAt, 1) });
    }
}

export function resetDevice(): void {
    for (const key of [...entries.keys()]) forgetCached(key);
    for (const key of storage.getAllKeys()) {
        if (key !== "device" && key !== CLOCK_KEY && key !== SCREENSHOTS_KEY) storage.remove(key);
    }
}

export const SCREENSHOTS_KEY = "screenshots";
export function devChrome(): boolean {
    return __DEV__ && storage.getString(SCREENSHOTS_KEY) !== "1";
}

export function forgetCached(key: string): void {
    inFlight.delete(key);
    entries.delete(key);
    storage.remove(persistKey(key));
    for (const listener of keyListeners.get(key) ?? []) listener();
}

AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    for (const [key, count] of users) if (count > 0) fetchKey(key).catch(() => null);
});

export function useOnForeground(callback: () => void): void {
    const run = useEffectEvent(callback);
    useEffect(() => {
        const subscription = AppState.addEventListener("change", (state) => {
            if (state === "active") run();
        });
        return () => subscription.remove();
    }, []);
}

export interface Loaded<T> {
    data: T | undefined;
    error: ApiError | null;
    loading: boolean;
    // When the request for the data went out; a copy restored from an earlier visit counts as
    // older than anything since.
    loadedAt: number;
    reload: () => void;
}

export interface LoadOptions {
    intervalMs?: number | null;
}

export function useLoad<T>(
    key: string | null,
    load: () => Promise<T>,
    { intervalMs = null }: LoadOptions = {},
): Loaded<T> {
    const run = useEffectEvent(load);
    const subscribe = useCallback(
        (listener: () => void) => {
            if (key === null) return () => undefined;
            const set = keyListeners.get(key) ?? new Set<() => void>();
            keyListeners.set(key, set);
            set.add(listener);
            return () => {
                set.delete(listener);
            };
        },
        [key],
    );
    const entry = useSyncExternalStore(
        subscribe,
        () => (key === null ? EMPTY_ENTRY : entryOf(key)),
        () => (key === null ? EMPTY_ENTRY : entryOf(key)),
    );

    useEffect(() => {
        if (key === null) return;
        loaders.set(key, () => run());
        users.set(key, (users.get(key) ?? 0) + 1);
        refreshIfOld(key);
        return () => {
            users.set(key, Math.max(0, (users.get(key) ?? 1) - 1));
        };
    }, [key]);

    const focused = useIsFocused();
    useFocusEffect(
        useCallback(() => {
            if (key !== null) refreshIfOld(key);
        }, [key]),
    );

    useEffect(() => {
        if (key === null || !intervalMs || !focused) return;
        const id = setInterval(() => {
            if (AppState.currentState === "active") fetchKey(key).catch(() => null);
        }, intervalMs);
        return () => clearInterval(id);
    }, [key, intervalMs, focused]);

    return {
        data: entry.data as T | undefined,
        error: entry.error,
        loading: key !== null && (entry.loading || (entry.loadedAt === 0 && !entry.error)),
        loadedAt: entry.loadedAt,
        reload: () => {
            if (key !== null) fetchKey(key).catch(() => null);
        },
    };
}

export function useCode(): string {
    const { code = "" } = useLocalSearchParams<{ code: string }>();
    return normalizeJoinCode(code) ?? code;
}

export function useHostEvents(enabled = true) {
    const session = useSession();
    return useLoad(enabled && session ? `events:${session.host.id}` : null, api.events.list);
}

export function useHostEvent(summary: EventSummary | undefined): Event | undefined {
    const code = summary?.viewer.role === "host" ? summary.code : null;
    const list = useHostEvents(code !== null);
    const event = list.data?.find((row) => row.code === code);
    const missing = !!list.data && !event;
    const reload = useEffectEvent(list.reload);
    useEffect(() => {
        // A link can arrive before an event created on another device is in the cached list.
        if (missing) reload();
    }, [code, missing]);
    return event;
}

export function invalidateHostEvents(): void {
    invalidate("events:");
}

export interface Action<A extends unknown[], R> {
    run: (...args: A) => Promise<R | undefined>;
    busy: boolean;
    error: ApiError | null;
    reset: () => void;
}

export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>): Action<A, R> {
    const [state, setState] = useState<{ busy: boolean; error: ApiError | null }>({
        busy: false,
        error: null,
    });
    return {
        ...state,
        async run(...args) {
            setState({ busy: true, error: null });
            try {
                const result = await fn(...args);
                setState({ busy: false, error: null });
                return result;
            } catch (error) {
                setState({ busy: false, error: asApiError(error) });
                return undefined;
            }
        },
        reset: () => setState({ busy: false, error: null }),
    };
}

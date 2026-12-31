import { z } from "zod";
import { LOOK_IDS } from "./film.ts";
import { TIER_IDS } from "./pricing.ts";
import { revealTime } from "./reveal.ts";

export const OCCASIONS = ["wedding", "birthday", "trip", "party", "everyday"] as const;
export const Occasion = z.enum(OCCASIONS);
export type Occasion = z.infer<typeof Occasion>;

export const EVENT_STATES = ["draft", "live", "ended", "revealed", "archived"] as const;
export const EventState = z.enum(EVENT_STATES);
export type EventState = z.infer<typeof EventState>;

export const REVEAL_MODES = ["right-away", "at-end", "next-morning", "custom"] as const;
export const RevealMode = z.enum(REVEAL_MODES);
export type RevealMode = z.infer<typeof RevealMode>;

export const Visibility = z.enum(["everyone", "host-only"]);
export type Visibility = z.infer<typeof Visibility>;

export const MIN_SHOTS = 5;
export const MAX_SHOTS = 36;
export const DEFAULT_SHOTS = 24;
export const TITLE_MAX = 60;
export const NAME_MAX = 40;
export const ARCHIVE_AFTER_DAYS = 90;

const TRANSITIONS: Record<EventState, readonly EventState[]> = {
    draft: ["live"],
    live: ["ended", "revealed"],
    ended: ["revealed"],
    revealed: ["archived"],
    archived: [],
};

export function canTransition(from: EventState, to: EventState): boolean {
    return TRANSITIONS[from].includes(to);
}

const DAY_MS = 86_400_000;

export function dueState(
    state: EventState,
    settings: Parameters<typeof revealTime>[0],
    revealedAt: Date | null,
    now: Date,
): EventState {
    const t = now.getTime();
    const ends = Date.parse(settings.endsAt);
    const reveals = revealTime(settings).getTime();
    switch (state) {
        case "live":
            if (t < ends) return "live";
            return t >= reveals ? "revealed" : "ended";
        case "ended":
            return t >= reveals ? "revealed" : "ended";
        case "revealed": {
            const since = revealedAt?.getTime() ?? t;
            return t - since >= ARCHIVE_AFTER_DAYS * DAY_MS ? "archived" : "revealed";
        }
        default:
            return state;
    }
}

export const LATE_JOIN_MS = 60 * 60_000;

type JoinWindow = Pick<EventSummary, "state" | "endsAt" | "revealsAt">;

export function joinDeadline(event: JoinWindow): number {
    const ends = Date.parse(event.endsAt);
    const late = Math.min(Date.parse(event.revealsAt), ends + LATE_JOIN_MS);
    return event.state === "live" ? Math.max(ends, late) : late;
}

export function takesNewGuests(event: JoinWindow, now: Date): boolean {
    return (
        (event.state === "live" || event.state === "ended") && now.getTime() < joinDeadline(event)
    );
}

export function joinsOpen(
    state: EventState,
    settings: Parameters<typeof revealTime>[0],
    revealedAt: Date | null,
    now: Date,
): boolean {
    return takesNewGuests(
        {
            state: dueState(state, settings, revealedAt, now),
            endsAt: settings.endsAt,
            revealsAt: revealTime(settings).toISOString(),
        },
        now,
    );
}

export function isTimeZone(value: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

const Instant = z.iso.datetime({ offset: true });

const SettingsShape = z.object({
    occasion: Occasion,
    title: z.string().trim().min(1).max(TITLE_MAX),
    startsAt: Instant,
    endsAt: Instant,
    timeZone: z.string().refine(isTimeZone, "Unknown time zone"),
    revealMode: RevealMode,
    revealAt: Instant.optional(),
    shotsPerGuest: z.number().int().min(MIN_SHOTS).max(MAX_SHOTS).nullable(),
    visibility: Visibility,
    look: z.enum(LOOK_IDS),
});

type SettingsInput = z.infer<typeof SettingsShape>;

export function settingsProblems(s: SettingsInput): { path: string; message: string }[] {
    const problems: { path: string; message: string }[] = [];
    const starts = Date.parse(s.startsAt);
    const ends = Date.parse(s.endsAt);
    if (ends <= starts)
        problems.push({
            path: "endsAt",
            message: "The end must be after the start",
        });
    if (s.revealMode === "custom") {
        if (s.revealAt === undefined) {
            problems.push({
                path: "revealAt",
                message: "Choose when the photos appear",
            });
        } else if (Date.parse(s.revealAt) < ends) {
            problems.push({
                path: "revealAt",
                message: "The reveal can't be before the end",
            });
        }
    } else if (s.revealAt !== undefined) {
        problems.push({
            path: "revealAt",
            message: "A reveal time is only used with custom",
        });
    }
    return problems;
}

export const EventSettings = SettingsShape.superRefine((s, ctx) => {
    for (const p of settingsProblems(s)) {
        ctx.addIssue({ code: "custom", path: [p.path], message: p.message });
    }
});
export type EventSettings = z.infer<typeof EventSettings>;

export const EventSettingsPatch = SettingsShape.partial();
export type EventSettingsPatch = z.infer<typeof EventSettingsPatch>;

type SettingKey = keyof EventSettings;

const EDITABLE: Record<EventState, readonly SettingKey[]> = {
    draft: Object.keys(SettingsShape.shape) as SettingKey[],
    live: ["title", "endsAt", "revealMode", "revealAt", "visibility"],
    ended: ["title", "revealMode", "revealAt", "visibility"],
    revealed: ["title", "visibility"],
    archived: [],
};

const MINUTE_MS = 60_000;

/**
 * Where a live event's end can move: five minutes from now at the earliest (End now is for sooner),
 * never under 15 minutes after the start, and no later than a custom reveal.
 */
export function endLimits(
    settings: Pick<EventSettings, "startsAt" | "revealMode" | "revealAt">,
    now: Date,
): { earliest: Date; latest: Date | null } {
    const soonest = Math.max(
        now.getTime() + 5 * MINUTE_MS,
        Date.parse(settings.startsAt) + 15 * MINUTE_MS,
    );
    return {
        earliest: new Date(Math.ceil(soonest / MINUTE_MS) * MINUTE_MS),
        latest:
            settings.revealMode === "custom" && settings.revealAt
                ? new Date(settings.revealAt)
                : null,
    };
}

export function lockedSettings(
    event: { state: EventState; settings: EventSettings },
    patch: EventSettingsPatch,
): SettingKey[] {
    const allowed = EDITABLE[event.state];
    const keys = (Object.keys(patch) as SettingKey[]).filter((key) => patch[key] !== undefined);
    const locked = keys.filter((key) => !allowed.includes(key));
    if (event.state === "draft") return locked;
    const current = event.settings;
    const lock = (key: SettingKey) => {
        if (keys.includes(key) && !locked.includes(key)) locked.push(key);
    };
    if (patch.visibility === "everyone" && current.visibility === "host-only") lock("visibility");
    if (patch.revealMode !== undefined || patch.revealAt !== undefined) {
        const changes = Object.entries(patch).filter(([, value]) => value !== undefined);
        const merged = { ...current, ...Object.fromEntries(changes) };
        const later =
            merged.revealMode === "right-away"
                ? current.revealMode === "right-away"
                : revealTime(merged).getTime() >= revealTime(current).getTime();
        if (!later) {
            lock("revealMode");
            lock("revealAt");
        }
    }
    return locked;
}

export const Event = z.object({
    id: z.string(),
    code: z.string(),
    hostId: z.string(),
    state: EventState,
    settings: EventSettings,
    tier: z.enum(TIER_IDS),
    unlimitedShots: z.boolean(),
    guestLimit: z.number().int(),
    coverUrl: z.string().nullable(),
    createdAt: Instant,
    revealsAt: Instant,
    revealedAt: Instant.nullable(),
    photoCount: z.number().int(),
    guestCount: z.number().int(),
});
export type Event = z.infer<typeof Event>;

export const SummaryViewer = z.object({
    role: z.enum(["host", "guest", "none"]),
    guestId: z.string().nullable(),
    shotsTaken: z.number().int(),
    shotsLeft: z.number().int().nullable(),
    /** This device was in the event until the host removed it. */
    removed: z.boolean().default(false),
    /** A guest who left an address, so the web app doesn't ask for it again. */
    hasEmail: z.boolean().optional(),
});
export type SummaryViewer = z.infer<typeof SummaryViewer>;

export const EventSummary = z.object({
    code: z.string(),
    title: z.string(),
    occasion: Occasion,
    state: EventState,
    hostName: z.string(),
    coverUrl: z.string().nullable(),
    startsAt: Instant,
    endsAt: Instant,
    timeZone: z.string(),
    revealMode: RevealMode,
    revealsAt: Instant,
    shotsPerGuest: z.number().int().nullable(),
    look: z.enum(LOOK_IDS),
    // The web app can go live before an API that sends this, and in "Only me" events the photos
    // it lists are already the viewer's own.
    visibility: Visibility.default("everyone"),
    guestCount: z.number().int(),
    full: z.boolean(),
    guestLimit: z.number().int().nullable(),
    photoCount: z.number().int(),
    photographerCount: z.number().int(),
    viewer: SummaryViewer,
    now: Instant,
});
export type EventSummary = z.infer<typeof EventSummary>;

/** One of a person's photos, to show beside their name once the photos are out. */
export const Face = z.object({
    id: z.string(),
    thumbUrl: z.string(),
    placeholder: z.string().nullable(),
});
export type Face = z.infer<typeof Face>;

export const Person = z.object({
    id: z.string(),
    name: z.string(),
    shots: z.number().int(),
    joinedAt: Instant,
    host: z.boolean(),
    face: Face.nullable().default(null),
});
export type Person = z.infer<typeof Person>;

export function firstName(name: string): string {
    return name.trim().split(/\s+/)[0] ?? "";
}

export const Guest = z.object({
    id: z.string(),
    eventId: z.string(),
    name: z.string(),
    shotsTaken: z.number().int(),
    joinedAt: Instant,
});
export type Guest = z.infer<typeof Guest>;

export const DeviceId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

export const JoinRequest = z.object({
    name: z.string().trim().min(1).max(NAME_MAX),
    device: DeviceId,
});
export type JoinRequest = z.infer<typeof JoinRequest>;

export const EMAIL_MAX = 254;
const Email = z.string().trim().toLowerCase().max(EMAIL_MAX).pipe(z.email());

export const GuestEmailRequest = z.object({ email: Email.nullable() });
export type GuestEmailRequest = z.infer<typeof GuestEmailRequest>;

export const RestoreSendRequest = z.object({ email: Email });
export type RestoreSendRequest = z.infer<typeof RestoreSendRequest>;

export const RestoreRequest = z.object({
    token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/),
    device: DeviceId,
});
export type RestoreRequest = z.infer<typeof RestoreRequest>;

export function shotsLeft(
    event: Pick<Event, "settings" | "unlimitedShots">,
    guest: Pick<Guest, "shotsTaken">,
): number | null {
    const allowance = event.unlimitedShots ? null : event.settings.shotsPerGuest;
    if (allowance === null) return null;
    return Math.max(0, allowance - guest.shotsTaken);
}

export const JOIN_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const JOIN_CODE_LENGTH = 6;

function randomBytes(count: number): Uint8Array {
    return globalThis.crypto.getRandomValues(new Uint8Array(count));
}

export function joinCode(random: (count: number) => Uint8Array = randomBytes): string {
    const n = JOIN_ALPHABET.length;
    const limit = 256 - (256 % n);
    let code = "";
    while (code.length < JOIN_CODE_LENGTH) {
        for (const byte of random(JOIN_CODE_LENGTH)) {
            if (byte < limit && code.length < JOIN_CODE_LENGTH) code += JOIN_ALPHABET[byte % n];
        }
    }
    return code;
}

export function normalizeJoinCode(input: string): string | null {
    const code = input.trim().toUpperCase();
    if (code.length !== JOIN_CODE_LENGTH) return null;
    for (const ch of code) if (!JOIN_ALPHABET.includes(ch)) return null;
    return code;
}

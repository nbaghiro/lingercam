import type { EventSettings } from "./events.ts";

export const MORNING_HOUR = 10;
export const SMALL_HOURS_END = 4;

type RevealSettings = Pick<EventSettings, "startsAt" | "endsAt" | "timeZone" | "revealMode"> & {
    revealAt?: string | undefined;
};

interface WallTime {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    weekday: string;
}

// Older device zone databases still roll Vancouver back in November 2026.
const oldPacificRules =
    new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Vancouver",
        hour: "2-digit",
        hourCycle: "h23",
    }).format(new Date("2026-11-01T17:00:00Z")) === "09";

export function zoneAt(at: Date, zone: string): string {
    if (
        oldPacificRules &&
        zone === "America/Vancouver" &&
        at.getTime() >= Date.UTC(2026, 2, 8, 10)
    ) {
        return "Etc/GMT+7";
    }
    return zone;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
    let f = formatters.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat("en-GB", {
            timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
            weekday: "long",
        });
        formatters.set(timeZone, f);
    }
    return f;
}

export function wallTime(at: Date, timeZone: string): WallTime {
    const parts: Record<string, string> = {};
    for (const p of formatter(zoneAt(at, timeZone)).formatToParts(at)) parts[p.type] = p.value;
    return {
        year: Number(parts.year),
        month: Number(parts.month),
        day: Number(parts.day),
        hour: Number(parts.hour),
        minute: Number(parts.minute),
        weekday: parts.weekday ?? "",
    };
}

export function zonedInstant(
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    timeZone: string,
): Date {
    const target = Date.UTC(year, month - 1, day, hour, minute);
    let guess = target;
    for (let i = 0; i < 2; i++) {
        const w = wallTime(new Date(guess), timeZone);
        const seen = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
        guess += target - seen;
    }
    return new Date(guess);
}

export function revealTime(settings: RevealSettings): Date {
    switch (settings.revealMode) {
        case "right-away":
            return new Date(settings.startsAt);
        case "at-end":
            return new Date(settings.endsAt);
        case "custom":
            return new Date(settings.revealAt ?? settings.endsAt);
        case "next-morning": {
            const end = wallTime(new Date(settings.endsAt), settings.timeZone);
            const addDays = end.hour < SMALL_HOURS_END ? 0 : 1;
            const day = new Date(Date.UTC(end.year, end.month - 1, end.day + addDays));
            return zonedInstant(
                day.getUTCFullYear(),
                day.getUTCMonth() + 1,
                day.getUTCDate(),
                MORNING_HOUR,
                0,
                settings.timeZone,
            );
        }
    }
}

function clock(w: WallTime): string {
    return `${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
}

function dayNumber(w: WallTime): number {
    return Date.UTC(w.year, w.month - 1, w.day) / 86_400_000;
}

export const COUNTDOWN_HOURS = 12;

export type RevealCountdown =
    | { kind: "past" }
    | { kind: "in"; hours: number; minutes: number }
    | { kind: "today" | "tomorrow" | "weekday"; time: string }
    | { kind: "date"; time: string; sameYear: boolean };

export function revealCountdown(now: Date, at: Date, timeZone?: string): RevealCountdown {
    const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const ms = at.getTime() - now.getTime();
    if (ms <= 0) return { kind: "past" };
    const minutes = Math.ceil(ms / 60_000);
    if (minutes < COUNTDOWN_HOURS * 60) {
        return { kind: "in", hours: Math.floor(minutes / 60), minutes: minutes % 60 };
    }
    const today = wallTime(now, zone);
    const then = wallTime(at, zone);
    const days = dayNumber(then) - dayNumber(today);
    const time = clock(then);
    if (days === 0) return { kind: "today", time };
    if (days === 1) return { kind: "tomorrow", time };
    if (days < 7) return { kind: "weekday", time };
    return { kind: "date", time, sameYear: then.year === today.year };
}

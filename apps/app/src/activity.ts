import { revealCountdown } from "@linger/core/reveal";
import { shootingPhase } from "@linger/core/shots";
import { useEffect } from "react";
import { requireOptionalNativeModule } from "expo";

import type { EventSummary, Loaded } from "@/api";
import { deviceZone, formatClosed, formatTime, revealLabel, t } from "./copy";

interface ActivityState {
    left: string;
    progress: number | null;
    moments: string;
    reveal: string;
    closed: string;
    endsAt: number;
    revealsAt: number;
}

interface LiveActivity {
    show(code: string, title: string, state: ActivityState): Promise<void>;
    codes(): Promise<string[]>;
    update(code: string, state: ActivityState): Promise<void>;
    close(code: string, state: ActivityState): Promise<void>;
    end(code: string): Promise<void>;
    expire(code: string): Promise<void>;
}

const native = requireOptionalNativeModule<LiveActivity>("LiveActivity");
const moments = new Map<string, number>();

function revealPhrase(summary: EventSummary, now: Date): string {
    const at = new Date(summary.revealsAt);
    if (revealCountdown(now, at, deviceZone()).kind === "in") {
        return t("activity.revealsAt", { time: formatTime(at, deviceZone()) });
    }
    return revealLabel(now, at);
}

function stateFor(summary: EventSummary, left: number | null, count: number): ActivityState {
    const total = summary.shotsPerGuest;
    const limited = total !== null && left !== null;
    const shotsLeft = limited ? Math.min(left, total) : null;
    return {
        left:
            shotsLeft === 0
                ? t("activity.rollDone")
                : shotsLeft !== null && total !== null
                  ? t("activity.shotsLeft", { left: shotsLeft, total })
                  : t("camera.unlimited"),
        progress:
            shotsLeft !== null && total !== null && total > 0 ? (total - shotsLeft) / total : null,
        moments: t("activity.moments", { count }),
        reveal: revealPhrase(summary, new Date()),
        closed: formatClosed(new Date(summary.endsAt), new Date(summary.revealsAt), deviceZone()),
        endsAt: Date.parse(summary.endsAt),
        revealsAt: Date.parse(summary.revealsAt),
    };
}

export async function trackShot(summary: EventSummary, left: number | null): Promise<void> {
    if (!native) return;
    const count = Math.max((moments.get(summary.code) ?? 0) + 1, summary.photoCount + 1);
    moments.set(summary.code, count);
    const state = stateFor(summary, left, count);
    await native.show(summary.code, summary.title, state);
}

function activityPhase(summary: EventSummary, now: Date): "end" | "open" | "closed" {
    if (summary.viewer.role === "none") return "end";
    const phase = shootingPhase(summary, now);
    if (phase === "open") return "open";
    if (
        phase === "before" ||
        summary.state === "revealed" ||
        summary.state === "archived" ||
        Date.parse(summary.revealsAt) <= now.getTime()
    )
        return "end";
    return "closed";
}

export async function syncActivity(
    summary: EventSummary,
    phase = activityPhase(summary, new Date(summary.now)),
): Promise<void> {
    if (!native) return;
    const { code, viewer, photoCount } = summary;
    if (phase === "end") {
        await native.end(code);
        moments.delete(code);
        return;
    }
    if (phase === "closed") {
        await native.close(code, stateFor(summary, viewer.shotsLeft, photoCount));
        moments.delete(code);
        return;
    }
    await native.update(
        code,
        stateFor(summary, viewer.shotsLeft, Math.max(moments.get(code) ?? 0, photoCount)),
    );
}

export function useLiveActivity(summary: Loaded<EventSummary>, now: Date, focused: boolean) {
    const current =
        focused && !summary.loading && !summary.error && summary.loadedAt > 1
            ? summary.data
            : undefined;
    const phase = current && activityPhase(current, now);
    const removed =
        summary.error?.code === "gone" || summary.error?.code === "not-found"
            ? summary.data?.code
            : undefined;
    useEffect(() => {
        if (current && phase) syncActivity(current, phase).catch(() => null);
        if (removed) native?.end(removed).catch(() => null);
    }, [current, phase, removed]);
}

export async function resumeActivities(
    load: (code: string) => Promise<EventSummary>,
): Promise<void> {
    if (!native) return;
    const activities = native;
    const codes = await activities.codes();
    await Promise.all(
        codes.map(async (code) => {
            const summary = await load(code).catch(async (error: unknown) => {
                if (
                    error instanceof Error &&
                    "code" in error &&
                    (error.code === "gone" || error.code === "not-found")
                ) {
                    await activities.end(code);
                } else {
                    await activities.expire(code);
                }
            });
            if (summary) await syncActivity(summary);
        }),
    );
}

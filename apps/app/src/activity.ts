import { revealCountdown } from "@linger/core/reveal";
import { requireOptionalNativeModule } from "expo";

import type { EventSummary } from "@/api";
import { deviceZone, formatClosed, formatTime, revealLabel, t } from "@/copy";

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
    close(code: string, state: ActivityState): Promise<void>;
    end(code: string): Promise<void>;
    endPast(): Promise<void>;
}

const native = requireOptionalNativeModule<LiveActivity>("LiveActivity");
const moments = new Map<string, number>();
const lastState = new Map<string, ActivityState>();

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
    lastState.set(summary.code, state);
    await native.show(summary.code, summary.title, state);
}

export async function closeActivity(summary: EventSummary): Promise<void> {
    const last = lastState.get(summary.code);
    if (!native || !last) return;
    lastState.delete(summary.code);
    const { left, progress, moments } = last;
    await native.close(summary.code, { ...stateFor(summary, null, 0), left, progress, moments });
}

export async function endActivity(code: string): Promise<void> {
    await native?.end(code);
}

export async function endPastActivities(): Promise<void> {
    await native?.endPast();
}

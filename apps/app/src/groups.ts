import type { EventState } from "@linger/core/events";
import { shootingPhase } from "@linger/core/shots";

/** The groups a list of events is shown in, in this order: what needs someone now comes first. */
export const GROUPS = ["live", "upcoming", "waiting", "drafts", "revealed", "past"] as const;
export type Group = (typeof GROUPS)[number];

export interface Listed {
    state: EventState;
    startsAt: string;
    endsAt: string;
    revealsAt: string;
    /** When the photos came out, where it's known; otherwise the planned time stands in. */
    revealedAt?: string | null;
    createdAt?: string;
}

export function groupOf(event: Listed, now: Date): Group {
    if (event.state === "draft") return "drafts";
    if (event.state === "archived") return "past";
    const phase = shootingPhase(event, now);
    if (phase === "before") return "upcoming";
    if (phase === "open") return "live";
    return event.state === "revealed" || now.getTime() >= Date.parse(event.revealsAt)
        ? "revealed"
        : "waiting";
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

function sortKey(group: Group, event: Listed): number {
    switch (group) {
        case "live":
            return time(event.endsAt);
        case "upcoming":
            return time(event.startsAt);
        case "waiting":
            return time(event.revealsAt);
        case "drafts":
            return -time(event.createdAt);
        case "revealed":
        case "past":
            return -time(event.revealedAt ?? event.revealsAt);
    }
}

export function grouped<T>(
    list: readonly T[],
    listed: (item: T) => Listed,
    now: Date,
): { group: Group; events: T[] }[] {
    const rows = list.map((item) => {
        const event = listed(item);
        const group = groupOf(event, now);
        return { item, group, key: sortKey(group, event) };
    });
    return GROUPS.flatMap((group) => {
        const events = rows.filter((row) => row.group === group).sort((a, b) => a.key - b.key);
        return events.length > 0 ? [{ group, events: events.map((row) => row.item) }] : [];
    });
}

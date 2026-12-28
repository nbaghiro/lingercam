import type { EventState } from "@linger/core/events";
import { expect, test } from "vitest";
import { grouped, type Listed } from "./groups";

const NOW = new Date("2026-06-13T20:00:00Z");
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

function event(
    name: string,
    state: EventState,
    [starts, ends, reveals]: [number, number, number],
    more: Partial<Listed> = {},
): Listed & { name: string } {
    return { name, state, startsAt: at(starts), endsAt: at(ends), revealsAt: at(reveals), ...more };
}

const names = (list: (Listed & { name: string })[]) =>
    grouped(list, (item) => item, NOW).map(({ group, events }) => [
        group,
        ...events.map((item) => item.name),
    ]);

test("events fall into the host list's six groups, in its order", () => {
    expect(
        names([
            event("archived", "archived", [-2400, -2390, -2380]),
            event("revealed", "revealed", [-30, -20, -10]),
            event("draft", "draft", [5, 9, 20]),
            event("ended", "ended", [-5, -1, 12]),
            event("later", "live", [48, 52, 60]),
            event("open", "live", [-1, 3, 12]),
        ]),
    ).toEqual([
        ["live", "open"],
        ["upcoming", "later"],
        ["waiting", "ended"],
        ["drafts", "draft"],
        ["revealed", "revealed"],
        ["past", "archived"],
    ]);
});

test("an event moves on as its end and its reveal pass, before the list is loaded again", () => {
    expect(names([event("just ended", "live", [-5, -0.1, 12])])).toEqual([
        ["waiting", "just ended"],
    ]);
    expect(names([event("just revealed", "live", [-5, -1, -0.1])])).toEqual([
        ["revealed", "just revealed"],
    ]);
});

test("a right-away event is live while its camera is open, though its photos show", () => {
    expect(names([event("brunch", "live", [-1, 3, -1])])).toEqual([["live", "brunch"]]);
});

test("within a group: the soonest to end, start or reveal first, and the latest reveal first", () => {
    expect(
        names([
            event("ends late", "live", [-1, 5, 12]),
            event("ends soon", "live", [-3, 1, 12]),
            event("old reveal", "revealed", [-90, -80, -70]),
            event("planned earlier, ended by hand later", "revealed", [-99, -98, -97], {
                revealedAt: at(-2),
            }),
        ]),
    ).toEqual([
        ["live", "ends soon", "ends late"],
        ["revealed", "planned earlier, ended by hand later", "old reveal"],
    ]);
});

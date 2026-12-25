import type { EventSummary } from "@linger/core/events";
import { beforeEach, expect, test, vi } from "vitest";
import { resumeActivities, syncActivity, trackShot } from "./activity";
import { formatClosed } from "./copy";

const native = vi.hoisted(() => ({
    show: vi.fn(),
    codes: vi.fn(async () => ["MAYA3X"]),
    update: vi.fn(),
    close: vi.fn(),
    end: vi.fn(),
    expire: vi.fn(),
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => native }));
vi.mock("expo-localization", () => ({ getCalendars: () => [{ uses24hourClock: true }] }));

const live: EventSummary = {
    code: "MAYA3X",
    title: "Birthday",
    hostName: "Alex",
    occasion: "birthday",
    state: "live",
    coverUrl: null,
    guestCount: 3,
    full: false,
    guestLimit: 10,
    look: "warm-98@1",
    visibility: "everyone",
    now: "2026-12-24T19:00:00Z",
    startsAt: "2026-12-24T18:00:00Z",
    endsAt: "2026-12-24T22:00:00Z",
    timeZone: "America/Toronto",
    revealMode: "custom",
    revealsAt: "2026-12-25T20:00:00Z",
    photoCount: 5,
    photographerCount: 2,
    shotsPerGuest: 5,
    viewer: { role: "guest", guestId: "guest", shotsLeft: 4, shotsTaken: 1, removed: false },
};
const closed: EventSummary = {
    ...live,
    state: "ended",
    endsAt: live.now,
    revealsAt: "2026-12-24T20:00:00Z",
    photoCount: 18,
};
beforeEach(() => {
    vi.clearAllMocks();
});

test("an existing activity closes on launch without any local shot history", async () => {
    await resumeActivities(async (code) => {
        expect(code).toBe(live.code);
        return closed;
    });
    expect(native.close).toHaveBeenCalledWith(
        live.code,
        expect.objectContaining({
            endsAt: Date.parse(closed.endsAt),
            revealsAt: Date.parse(closed.revealsAt),
            moments: "18 moments so far",
        }),
    );
    expect(native.show).not.toHaveBeenCalled();
});

test("an event refresh follows a changed schedule and early closure after a shot", async () => {
    await trackShot(live, 4);
    expect(native.show).toHaveBeenCalledWith(
        live.code,
        live.title,
        expect.objectContaining({ left: "4 of 5 shots left", moments: "6 moments so far" }),
    );
    const changed = { ...live, endsAt: "2026-12-24T21:00:00Z" };
    await syncActivity(changed);
    expect(native.update).toHaveBeenCalledWith(
        live.code,
        expect.objectContaining({ endsAt: Date.parse(changed.endsAt) }),
    );
    await syncActivity(closed);
    expect(native.close).toHaveBeenCalledWith(
        live.code,
        expect.objectContaining({
            moments: "18 moments so far",
            endsAt: Date.parse(closed.endsAt),
        }),
    );
    expect(native.show).toHaveBeenCalledTimes(1);
});

test("a failed close can retry and a revealed or revoked activity disappears", async () => {
    native.close.mockRejectedValueOnce(new Error("interrupted"));
    await expect(syncActivity(closed)).rejects.toThrow("interrupted");
    await syncActivity(closed);
    expect(native.close).toHaveBeenCalledTimes(2);
    await syncActivity({ ...closed, now: closed.revealsAt });
    await syncActivity({ ...live, viewer: { ...live.viewer, role: "none", guestId: null } });
    expect(native.end).toHaveBeenCalledTimes(2);
    expect(native.show).not.toHaveBeenCalled();
});

test("right-away photos do not end an open shooting window", async () => {
    await syncActivity({ ...live, revealMode: "right-away", revealsAt: live.startsAt });
    expect(native.update).toHaveBeenCalledOnce();
    expect(native.end).not.toHaveBeenCalled();
});

test("an overnight closed card keeps the weekday and the leading zero", () => {
    expect(
        formatClosed(new Date("2026-12-24T23:00:00Z"), new Date("2026-12-25T03:05:00Z"), "UTC"),
    ).toBe("The camera has closed. Photos Friday at 03:05.");
});

test("offline recovery uses the saved deadlines and deleted events are dismissed", async () => {
    await resumeActivities(async () => {
        throw new Error("offline");
    });
    expect(native.expire).toHaveBeenCalledWith(live.code);
    await resumeActivities(async () => {
        throw Object.assign(new Error("deleted"), { code: "gone" });
    });
    expect(native.end).toHaveBeenCalledWith(live.code);
});

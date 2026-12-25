import { z } from "zod";
import type { Event } from "./events.ts";
import { revealTime } from "./reveal.ts";

export const ShotState = z.enum(["reserved", "uploaded", "developed", "failed"]);
export type ShotState = z.infer<typeof ShotState>;

export const REPORTS_TO_HIDE = 3;
export const RESERVATION_MINUTES = 10;

export const Shot = z.object({
    id: z.string(),
    eventId: z.string(),
    guestId: z.string(),
    state: ShotState,
    takenAt: z.iso.datetime({ offset: true }),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    hidden: z.boolean(),
    reports: z.number().int(),
    likes: z.number().int(),
});
export type Shot = z.infer<typeof Shot>;

export const GalleryItem = z.object({
    id: z.string(),
    url: z.string(),
    thumbUrl: z.string(),
    width: z.number().int(),
    height: z.number().int(),
    placeholder: z.string().nullable(),
    takenAt: z.iso.datetime({ offset: true }),
    photographer: z.object({ id: z.string(), name: z.string() }),
    likes: z.number().int(),
    likedByMe: z.boolean(),
    hidden: z.boolean(),
    reports: z.number().int(),
});
export type GalleryItem = z.infer<typeof GalleryItem>;

export const PENDING_NAMES = 40;

export const GalleryPage = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("developing"),
        total: z.number().int(),
        mine: z.number().int(),
        photographers: z.number().int(),
        revealsAt: z.iso.datetime({ offset: true }),
        names: z.array(z.string()).max(PENDING_NAMES),
    }),
    z.object({
        kind: z.literal("photos"),
        pending: z.number().int().nonnegative().optional(),
        total: z.number().int(),
        mine: z.number().int(),
        photographers: z.number().int(),
        items: z.array(GalleryItem),
        nextCursor: z.string().nullable(),
    }),
]);
export type GalleryPage = z.infer<typeof GalleryPage>;

export const HIGHLIGHT_COUNTS = { moment: 3, recap: 12 } as const;
export type HighlightsFor = keyof typeof HIGHLIGHT_COUNTS;

export const Highlights = z.object({ items: z.array(GalleryItem) });
export type Highlights = z.infer<typeof Highlights>;

export type Viewer =
    { kind: "host"; hostId: string } | { kind: "guest"; guestId: string } | { kind: "anonymous" };

type VisibleEvent = Pick<Event, "state" | "hostId"> & {
    settings: Pick<
        Event["settings"],
        "startsAt" | "endsAt" | "timeZone" | "revealMode" | "revealAt" | "visibility"
    >;
};

export function photoAccess(
    event: VisibleEvent,
    viewer: Viewer,
    now: Date,
): "none" | "own" | "all" {
    if (viewer.kind === "anonymous") return "none";
    if (viewer.kind === "host" && viewer.hostId !== event.hostId) return "none";
    if (!isRevealed(event, now)) return "none";
    if (viewer.kind === "host" || event.settings.visibility === "everyone") return "all";
    return "own";
}

function isRevealed(event: VisibleEvent, now: Date): boolean {
    switch (event.state) {
        case "draft":
            return false;
        case "revealed":
        case "archived":
            return true;
        case "live":
        case "ended":
            return (
                event.settings.revealMode === "right-away" &&
                now.getTime() >= revealTime(event.settings).getTime()
            );
    }
}

export function canSeePhotos(event: VisibleEvent, viewer: Viewer, now: Date): boolean {
    return photoAccess(event, viewer, now) !== "none";
}

export function canSeeShot(
    event: VisibleEvent,
    viewer: Viewer,
    shot: Pick<Shot, "guestId" | "state" | "hidden">,
    now: Date,
): boolean {
    if (shot.state !== "developed") return false;
    const access = photoAccess(event, viewer, now);
    if (access === "none") return false;
    if (shot.hidden && viewer.kind !== "host") return false;
    if (access === "own") return viewer.kind === "guest" && viewer.guestId === shot.guestId;
    return true;
}

export interface ShootingWindow {
    state: Event["state"];
    startsAt: string;
    endsAt: string;
}

export type ShootingPhase = "before" | "open" | "closed";

export function shootingPhase(event: ShootingWindow, now: Date): ShootingPhase {
    const t = now.getTime();
    if (event.state === "draft") return "before";
    if (event.state !== "live" || t >= Date.parse(event.endsAt)) return "closed";
    return t < Date.parse(event.startsAt) ? "before" : "open";
}

export function canShoot(event: ShootingWindow, now: Date): boolean {
    return shootingPhase(event, now) === "open";
}

export const LATE_UPLOAD_DAYS = 7;

export function lateUploadsUntil(event: { endsAt: string; revealsAt: string }): Date {
    const from = Math.max(Date.parse(event.endsAt), Date.parse(event.revealsAt));
    return new Date(from + LATE_UPLOAD_DAYS * 86_400_000);
}

// The app learns the server's time from the Date header, which counts whole seconds, and a
// phone's clock drifts after that. A minute covers both and still refuses a photo from before.
export const JOIN_CLOCK_SLACK_MS = 60_000;

export function canReserve(
    event: ShootingWindow & { revealsAt: string },
    takenAt: Date,
    now: Date,
    joinedAt: Date,
): boolean {
    if (canShoot(event, now)) return true;
    const taken = takenAt.getTime();
    return (
        (event.state === "live" || event.state === "ended" || event.state === "revealed") &&
        taken >= Date.parse(event.startsAt) &&
        joinedAt.getTime() < Date.parse(event.endsAt) &&
        taken >= joinedAt.getTime() - JOIN_CLOCK_SLACK_MS &&
        taken <= Date.parse(event.endsAt) &&
        now.getTime() <= lateUploadsUntil(event).getTime()
    );
}

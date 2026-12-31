import { LATE_JOIN_MS, takesNewGuests } from "@linger/core/events";
import { HIGHLIGHT_COUNTS, shootingPhase, type GalleryItem } from "@linger/core/shots";
import { useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import {
    ActivityIndicator,
    AppState,
    FlatList,
    Platform,
    Pressable,
    RefreshControl,
    StyleSheet,
    View,
} from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useLiveActivity } from "@/activity";
import {
    api,
    joinLink,
    notInEvent,
    serverNow,
    storage,
    useLoad,
    useOnForeground,
    useCode,
    useHostEvent,
    useSession,
    type GalleryPage,
} from "@/api";
import {
    dayLabel,
    formatCount,
    formatCountdown,
    formatWhen,
    momentsFromPeople,
    problem,
    revealLabel,
    revealModeLabel,
    t,
} from "@/copy";
import {
    loadMoreGallery,
    refreshGallery,
    renewGallery,
    saveAllLine,
    saveWholeGallery,
    showRoll,
    isHiddenPerson,
    stopSaving,
    useFreshGallery,
    useGallery,
    useRoll,
    useSaveAll,
    useSaveAllState,
} from "@/gallery";
import { InviteSheet, shareEvent } from "@/invite";
import { HostRow, ManageButton } from "@/manage";
import { Moment, type TileTarget } from "@/moment";
import { useOffline, useOnReconnect } from "@/network";
import {
    EmailCard,
    NotifyCard,
    cancelReminder,
    farReveal,
    remindAtReveal,
    useEventOnScreen,
} from "@/notify";
import { PeopleSheet } from "@/people";
import { openPhotoSettings } from "@/save";
import {
    Button,
    CHROME_SCALE,
    Cover,
    Icon,
    IconButton,
    Notice,
    Screen,
    Stats,
    Text,
    Tile,
    color,
    grid,
    gutter,
    icons,
    photoSource,
    radius,
    space,
    useReduceMotion,
    useTileWidth,
    type Stat,
} from "@/ui";
import { RecoverPhotos, useForgetGone } from "@/shutter";
import { saveRefused, useShots } from "@/uploads";

const WEB = Platform.OS === "web";
const POLL_MS = 30_000;
const CATCH_UP_POLL_MS = 4_000;
const CATCH_UP_MS = 30_000;
const REVEAL_POLL_MS = 5_000;
const REVEAL_GRACE_MS = 3_000;
const STILL_DEVELOPING_MS = 60_000;
const ALL_IN_MS = 3_000;
const MAX_DEVELOPING = 40;
const STATUS_HEIGHT = 40;

function useNow(boundaries: readonly number[]): Date {
    const [now, setNow] = useState(() => serverNow());
    const key = boundaries.join(",");
    useEffect(() => {
        const ms = now.getTime();
        const next = key
            .split(",")
            .map(Number)
            .filter((b) => Number.isFinite(b) && b > ms)
            .sort((a, b) => a - b)[0];
        let delay = 60_000 - (ms % 60_000);
        if (next !== undefined) {
            const left = next - ms;
            delay = left <= 61_000 ? 1000 - (ms % 1000) : left % 60_000 || 60_000;
        }
        const id = setTimeout(() => setNow(serverNow()), Math.max(delay, 50));
        return () => clearTimeout(id);
    }, [now, key]);
    return now;
}

interface Spell {
    last: number;
    peak: number;
    offline: boolean;
    allIn: number | null;
}

type Cell =
    | { kind: "developing"; key: string; index: number; name: string | undefined }
    | { kind: "photo"; item: GalleryItem };

interface Status {
    text: string;
    onPress?: () => void;
    action?: { label: string; run: () => void };
}

function StatusLine({ text, onPress, action }: Status) {
    return (
        <>
            <Pressable
                onPress={onPress}
                disabled={!onPress}
                accessibilityRole={onPress ? "button" : "text"}
            >
                <Text variant="caption" tone="ash" align="center" accessibilityLiveRegion="polite">
                    {text}
                </Text>
            </Pressable>
            {action ? (
                <Pressable onPress={action.run} accessibilityRole="button" hitSlop={8}>
                    <Text variant="caption" weight="medium" align="center">
                        {action.label}
                    </Text>
                </Pressable>
            ) : null}
        </>
    );
}

function SaveLine({ code }: { code: string }) {
    const run = useSaveAll(code);
    const action =
        run.state === "saving"
            ? { label: t("common.stop"), run: () => stopSaving(code) }
            : run.state === "denied"
              ? { label: t("common.openSettings"), run: openPhotoSettings }
              : null;
    return <StatusLine text={saveAllLine(run) ?? ""} {...(action ? { action } : {})} />;
}

export function EventScreen() {
    const code = useCode();
    const { manage: manageParam } = useLocalSearchParams<{ manage?: string }>();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const reduceMotion = useReduceMotion();
    const [shownTiles] = useState(() => new Set<string>());
    const offline = useOffline();
    const tileWidth = useTileWidth();
    const summary = useLoad(`summary:${code}`, () => api.guest.summary(code));
    const gallery = useGallery(code);
    const people = useLoad(`people:${code}`, () => api.guest.people(code));
    const hostEvent = useHostEvent(summary.data);
    const shots = useShots(code);
    const [inviting, setInviting] = useState(false);
    const [showPeople, setShowPeople] = useState(false);
    const roll = useRoll(code);
    const rollGallery = useGallery(code, roll?.id);
    const showing = roll ? rollGallery : gallery;
    const broken = useRef(new Set<string>());
    const [photosFailed, setPhotosFailed] = useState(false);
    const hostId = useSession()?.host.id;
    const saveState = useSaveAllState(code);
    const [refreshing, setRefreshing] = useState(false);
    const [headerHeight, setHeaderHeight] = useState(0);
    const list = useRef<FlatList<Cell[]>>(null);
    const coverHeight = useRef(0);
    const scrollY = useRef(0);
    const [underStatusBar, setUnderStatusBar] = useState(false);
    const placeShade = () =>
        setUnderStatusBar(
            coverHeight.current > 0 && scrollY.current > coverHeight.current - insets.top,
        );
    const [momentSeen, setMomentSeen] = useState(
        () => storage.getBoolean(`moment:${code}`) ?? false,
    );
    const [returnedSeen, setReturnedSeen] = useState(
        () => storage.getNumber(`returnedSeen:${code}`) ?? 0,
    );
    const [refusedDenied, setRefusedDenied] = useState(false);
    const catchUpUntil = shots.drained > 0 ? shots.drained + CATCH_UP_MS : 0;

    const event = summary.data;
    const role = event?.viewer.role ?? "none";
    const me = useLoad(role === "none" ? null : `me:${code}`, () => api.guest.me(code));

    const endsAt = event ? Date.parse(event.endsAt) : NaN;
    const startsAt = event ? Date.parse(event.startsAt) : NaN;
    const revealsAt = event ? Date.parse(event.revealsAt) : NaN;
    const now = useNow([startsAt, endsAt, endsAt + LATE_JOIN_MS, revealsAt, catchUpUntil]);

    const first = gallery.first;
    const developing = first?.kind === "developing";
    const photos = first?.kind === "photos";
    const phase = event ? shootingPhase(event, now) : "closed";
    const shooting = phase === "open";
    const rightAway = event?.revealMode === "right-away";
    const revealed =
        photos && !shooting
            ? true
            : first === undefined && (event?.state === "revealed" || event?.state === "archived");

    // The line about failed photos moves the grid, so it comes and goes only near the top.
    const placeFailed = useCallback(() => {
        if (scrollY.current <= coverHeight.current) setPhotosFailed(broken.current.size > 0);
    }, []);
    const noteBroken = useCallback(
        (id: string, isBroken: boolean) => {
            if (isBroken) broken.current.add(id);
            else broken.current.delete(id);
            placeFailed();
        },
        [placeFailed],
    );

    const focused = useIsFocused();
    const [waitedLong, setWaitedLong] = useState(false);
    const pending = photos ? (first.pending ?? 0) : 0;
    const awaiting = pending > 0 && !waitedLong && !shooting;
    useEffect(() => {
        if (!awaiting) return;
        const id = setTimeout(() => setWaitedLong(true), STILL_DEVELOPING_MS);
        return () => clearTimeout(id);
    }, [awaiting]);

    const polling = useRef(false);
    const reloadAll = () => {
        if (awaiting && polling.current) return;
        polling.current = true;
        (awaiting ? renewGallery(code) : refreshGallery(code))
            .finally(() => {
                polling.current = false;
            })
            .catch(() => null);
        if (roll) refreshGallery(code, roll.id).catch(() => null);
        summary.reload();
    };
    const tick = useEffectEvent(() => {
        if (AppState.currentState !== "active") return;
        reloadAll();
    });

    const [canGoBack, setCanGoBack] = useState(false);
    useFocusEffect(
        useCallback(() => {
            refreshGallery(code).catch(() => null);
            setCanGoBack(router.canGoBack());
        }, [code, router]),
    );
    // Signing in or out empties the gallery, since what it shows depends on who is looking.
    const shownTo = useRef(hostId);
    const reloadForAccount = useEffectEvent(() => {
        if (shownTo.current === hostId) return;
        shownTo.current = hostId;
        reloadAll();
    });
    useEffect(() => {
        reloadForAccount();
    }, [hostId]);
    useOnForeground(() => {
        reloadAll();
        setRefusedDenied(false);
    });
    useFreshGallery(code);
    useFreshGallery(code, roll?.id ?? null);
    useEffect(() => {
        if (roll) refreshGallery(code, roll.id).catch(() => null);
    }, [code, roll]);
    useEventOnScreen(code, reloadAll);

    const nearReveal = revealsAt - now.getTime() <= 60_000;
    const lateMine =
        photos && first?.kind === "photos" && event
            ? Math.max(0, event.viewer.shotsTaken - first.mine)
            : 0;
    const catchingUp = lateMine > 0 && shots.pending === 0 && now.getTime() < catchUpUntil;
    const pollMs = developing
        ? nearReveal
            ? REVEAL_POLL_MS
            : POLL_MS
        : catchingUp || awaiting
          ? CATCH_UP_POLL_MS
          : photos && shooting
            ? POLL_MS
            : null;
    useEffect(() => {
        if (pollMs === null || !focused) return;
        const id = setInterval(tick, pollMs);
        return () => clearInterval(id);
    }, [pollMs, focused]);

    useEffect(() => {
        if (!Number.isFinite(revealsAt) || photos) return;
        const wait = revealsAt + REVEAL_GRACE_MS - serverNow().getTime();
        if (wait < 0) return;
        const id = setTimeout(tick, wait);
        return () => clearTimeout(id);
    }, [revealsAt, photos]);

    const reloadPeople = useEffectEvent(() => people.reload());
    const lastKind = useRef(first?.kind);
    useEffect(() => {
        if (lastKind.current === "developing" && first?.kind === "photos") {
            tick();
            reloadPeople();
        }
        lastKind.current = first?.kind;
    }, [first?.kind]);

    const lastPending = useRef(shots.pending);
    useEffect(() => {
        if (shots.pending < lastPending.current) tick();
        lastPending.current = shots.pending;
    }, [shots.pending]);
    useEffect(() => {
        if (shots.drained > 0) tick();
    }, [shots.drained]);

    const [spell, setSpell] = useState<Spell>({
        last: shots.pending,
        peak: 0,
        offline: false,
        allIn: null,
    });
    if (shots.pending !== spell.last || (shots.retrying && !spell.offline && shots.pending > 0)) {
        if (shots.pending > 0) {
            setSpell({
                last: shots.pending,
                peak: Math.max(spell.peak, shots.pending),
                offline: spell.offline || shots.retrying,
                allIn: null,
            });
        } else {
            setSpell({
                last: 0,
                peak: 0,
                offline: false,
                allIn: spell.offline && spell.peak > 0 ? spell.peak : null,
            });
        }
    }

    useEffect(() => {
        if (spell.allIn === null) return;
        const id = setTimeout(() => setSpell((s) => ({ ...s, allIn: null })), ALL_IN_MS);
        return () => clearTimeout(id);
    }, [spell.allIn]);

    // Only the screen on top moves on: one further down the stack would replace the join
    // screen each time it polls, and close the name step under the guest's fingers.
    useEffect(() => {
        if (focused && notInEvent(gallery.error?.code))
            router.replace({ pathname: "/j/[code]", params: { code } });
    }, [code, gallery.error, focused, router]);
    // A reveal-later event doesn't poll while nothing develops, so without this the offline line
    // would stay after the connection is back. A screen further down reloads when it's shown.
    useOnReconnect(() => {
        if (focused) reloadAll();
    });

    useLiveActivity(summary, now, focused);
    const remind = useEffectEvent(() => {
        if (photos) cancelReminder(code).catch(() => null);
        else if (event && developing) remindAtReveal(event).catch(() => null);
    });
    useEffect(() => {
        remind();
    }, [event?.revealsAt, event?.title, developing, photos]);

    const unreachable = showing.error?.code === "network" || showing.error?.code === "timeout";
    const gone =
        event !== undefined &&
        (summary.error?.code === "not-found" || gallery.error?.code === "not-found");
    useEffect(() => {
        if (gone) cancelReminder(code).catch(() => null);
    }, [gone, code]);

    useForgetGone(code, gone);
    const goHome = () => {
        if (router.canGoBack()) router.back();
        else router.replace("/");
    };

    if (!event || gone) {
        return (
            <Screen>
                {gone ? (
                    <View style={styles.center}>
                        <Notice>{t("event.gone")}</Notice>
                        <RecoverPhotos code={code} />
                        <Button
                            label={t("event.backToEvents")}
                            variant="dark"
                            onPress={() => router.replace("/")}
                        />
                    </View>
                ) : summary.error ? (
                    <View style={styles.center}>
                        <Notice>
                            {summary.error.code === "not-found"
                                ? problem("not-found")
                                : t("event.loadFailed")}
                        </Notice>
                        <RecoverPhotos code={code} />
                        <Button label={t("common.retry")} variant="dark" onPress={reloadAll} />
                    </View>
                ) : (
                    <ActivityIndicator color={color.ash} style={{ marginTop: 120 }} />
                )}
            </Screen>
        );
    }

    const items = first?.kind === "photos" ? gallery.items : [];
    const host = role === "host";
    const member = role !== "none";
    const viewer = event.viewer;

    const momentCandidate = photos && revealed && !rightAway && !momentSeen && items.length > 0;

    const time: Stat =
        rightAway && shooting
            ? { value: t("event.live"), label: revealModeLabel("right-away") }
            : revealed
              ? { value: t("event.revealed"), label: dayLabel(new Date(revealsAt), now) }
              : shooting
                ? { value: formatCountdown(endsAt - now.getTime()), label: t("event.left") }
                : { value: formatCountdown(revealsAt - now.getTime()), label: t("event.toReveal") };
    const peopleCount = event.guestCount + 1;
    const momentCount = first?.total ?? event.photoCount;

    const shown = roll ? rollGallery.items : items;
    const ownOnly = role === "guest" && event.visibility === "host-only";
    const waitingOnRoll =
        roll !== null && (!rollGallery.first || rollGallery.loading || rollGallery.error !== null);
    let trouble: string | null = null;
    if (showing.error && !notInEvent(showing.error.code) && !showing.moreFailed) {
        if (unreachable && showing.first?.kind === "photos")
            trouble = t(offline ? "event.staleOffline" : "event.staleUnreachable");
        else if (unreachable && !roll)
            trouble = t(offline ? "event.readyOffline" : "event.readyUnreachable");
        else if (shown.length > 0) trouble = t("home.refreshFailed");
        else trouble = showing.first ? problem(showing.error.code) : t("event.loadFailed");
    } else if (photosFailed) trouble = t("event.photosFailed");
    const developingCount = first?.kind === "developing" ? first.total : 0;
    const names = first?.kind === "developing" ? first.names : [];
    const cells: Cell[] = photos
        ? shown.map((item) => ({ kind: "photo", item }))
        : Array.from({ length: Math.min(developingCount, MAX_DEVELOPING) }, (_, index) => ({
              kind: "developing",
              key: `d${index}`,
              index,
              name: names[index],
          }));
    // FlatList's numColumns keys a row by the photos in it, so a row would mount again, images and
    // all, whenever a second photo joined it. Rows keyed by position keep the first one in place.
    const rows: Cell[][] = [];
    for (let i = 0; i < cells.length; i += 2) rows.push(cells.slice(i, i + 2));

    const saving = saveState === "saving";

    const serverLeft = viewer.shotsLeft;
    const left = shots.left === undefined ? serverLeft : shots.left;
    const taken =
        serverLeft === null || left === null
            ? viewer.shotsTaken + shots.pending
            : viewer.shotsTaken + serverLeft - left;
    const showRollLine = !revealed && (role === "guest" || (host && taken > 0));
    const hasPhoto = taken > 0 || shots.pending > 0;

    const returned = me.data?.returned ?? 0;
    const dismissReturned = () => {
        storage.set(`returnedSeen:${code}`, returned);
        setReturnedSeen(returned);
    };

    let status: Status | null = null;
    if (shots.refused > 0 && refusedDenied) {
        status = {
            text: t("save.denied"),
            action: { label: t("common.openSettings"), run: openPhotoSettings },
        };
    } else if (shots.refused > 0) {
        status = {
            text: t(WEB ? "uploads.refusedWeb" : "uploads.refused", { count: shots.refused }),
            action: {
                label: t(WEB ? "uploads.download" : "uploads.save"),
                run: () => {
                    saveRefused(code)
                        .then((left) => setRefusedDenied(!WEB && left > 0))
                        .catch(() => null);
                },
            },
        };
    } else if (shots.keptInPhotos > 0) {
        status = {
            text: t(WEB ? "uploads.keptWeb" : "uploads.kept", { count: shots.keptInPhotos }),
            onPress: () => shots.dismiss("kept"),
        };
    } else if (shots.failed > 0) {
        status = {
            text: t("uploads.failed", { count: shots.failed }),
            onPress: () => shots.dismiss("failed"),
        };
    } else if (shots.unreadable > 0) {
        status = {
            text: t("uploads.unreadable", { count: shots.unreadable }),
            onPress: () => shots.dismiss("unreadable"),
        };
    } else if (returned > returnedSeen) {
        status = {
            text: t("uploads.returned", { count: returned - returnedSeen }),
            onPress: dismissReturned,
        };
    } else if (shots.pending > 0) {
        status = {
            text: revealed
                ? t("uploads.stillSending", { count: shots.pending })
                : t("uploads.pending", { count: shots.pending }),
            ...(shots.retrying ? { action: { label: t("common.retry"), run: shots.retry } } : {}),
        };
    } else if (revealed && catchingUp) {
        status = { text: t("uploads.stillSending", { count: lateMine }) };
    } else if (spell.allIn !== null) {
        status = { text: t("uploads.allIn", { count: spell.allIn }) };
    }
    const statusSlot = member || saveState !== "idle";

    const primary: {
        icon: typeof icons.camera;
        label: string;
        run: () => void;
        show: boolean;
    } | null = shooting
        ? {
              icon: icons.camera,
              label: t("event.openCamera"),
              run: () => router.push({ pathname: "/e/[code]/camera", params: { code } }),
              show: false,
          }
        : photos && items.length > 0
          ? {
                icon: icons.play,
                label: t("event.recap"),
                run: () => router.push({ pathname: "/e/[code]/recap", params: { code } }),
                show: true,
            }
          : null;
    const closedLine =
        primary !== null
            ? null
            : phase === "before"
              ? t("join.opensWhen", { when: formatWhen(now, new Date(startsAt)) })
              : revealed
                ? t("event.revealed")
                : revealsAt - now.getTime() >= 60_000
                  ? revealLabel(now, new Date(revealsAt))
                  : t("revealLabel.future", {
                        when:
                            revealsAt > now.getTime()
                                ? t("revealWhen.seconds", {
                                      seconds: Math.ceil((revealsAt - now.getTime()) / 1000),
                                  })
                                : t("revealWhen.past"),
                    });

    const header = (
        <View onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}>
            <View
                onLayout={(e) => {
                    coverHeight.current = e.nativeEvent.layout.height;
                    placeShade();
                }}
            >
                <Cover source={event.coverUrl} loads={gallery.loads} title={event.title}>
                    <Stats
                        items={[
                            {
                                value: formatCount(momentCount),
                                label: t("event.moments", { count: momentCount }),
                            },
                            time,
                            {
                                value: formatCount(peopleCount),
                                label: t("event.people"),
                                onPress: () => {
                                    people.reload();
                                    setShowPeople(true);
                                },
                            },
                        ]}
                    />
                </Cover>
            </View>
            <IconButton
                icon={icons.back}
                variant="glass"
                onPress={goHome}
                accessibilityLabel={canGoBack ? t("common.back") : t("event.backToEvents")}
                style={[styles.back, { top: insets.top + 8 }]}
            />
            {rightAway && photos && !shooting && items.length > 0 ? (
                <Text variant="name" align="center" style={styles.night}>
                    {t("event.nightOver", {
                        counts: momentsFromPeople(first.total, first.photographers),
                    })}
                </Text>
            ) : null}
            <View style={styles.actions}>
                {primary ? (
                    <Button
                        icon={primary.icon}
                        {...(primary.show ? { label: primary.label } : {})}
                        accessibilityLabel={primary.label}
                        size="compact"
                        style={{ flex: 1 }}
                        onPress={primary.run}
                    />
                ) : (
                    <View style={styles.closed} accessibilityRole="text">
                        <Text variant="small" tone="ash" align="center" numberOfLines={2}>
                            {closedLine ?? ""}
                        </Text>
                    </View>
                )}
                {!takesNewGuests(event, now) ? (
                    <IconButton
                        icon={icons.share}
                        onPress={() =>
                            shareEvent(
                                event.title,
                                joinLink(code),
                                revealed ? "revealed" : "waiting",
                            )
                        }
                        accessibilityLabel={t("recap.share")}
                    />
                ) : (
                    <IconButton
                        icon={icons.qr}
                        onPress={() => setInviting(true)}
                        accessibilityLabel={t("event.showCode")}
                    />
                )}
                {photos && items.length > 0 ? (
                    <IconButton
                        icon={icons.download}
                        onPress={() => {
                            saveWholeGallery(code, event.title).catch(() => null);
                        }}
                        disabled={saving}
                        accessibilityLabel={t("event.download")}
                    />
                ) : null}
                <ManageButton
                    summary={event}
                    onChanged={summary.reload}
                    openAtStart={manageParam === "1"}
                />
            </View>
            <HostRow summary={event} onChanged={summary.reload} />
            {showRollLine ? (
                <Text variant="caption" tone="ash" align="center" style={styles.rollLine}>
                    {left === null || phase === "closed"
                        ? t("event.yourRollTaken", { taken })
                        : t("event.yourRoll", { taken, left: left ?? 0 })}
                </Text>
            ) : null}
            {statusSlot ? (
                <View style={styles.status}>
                    {saveState !== "idle" ? (
                        <SaveLine code={code} />
                    ) : status ? (
                        <StatusLine {...status} />
                    ) : null}
                </View>
            ) : null}
            {!revealed && (host || (role === "guest" && hasPhoto)) ? (
                <NotifyCard event={event} audience={host ? "host" : "guest"} />
            ) : null}
            {!revealed && role === "guest" && (hasPhoto || farReveal(event, now)) ? (
                <EmailCard event={event} far={farReveal(event, now)} />
            ) : null}
            {roll ? (
                <View style={styles.roll}>
                    <Text variant="name">{t("event.roll", { name: roll.name })}</Text>
                    <Pressable
                        onPress={() => showRoll(code, null)}
                        accessibilityRole="button"
                        hitSlop={8}
                    >
                        <Text variant="small" tone="ash">
                            {t("event.everyone")}
                        </Text>
                    </Pressable>
                </View>
            ) : null}
            {first && rows.length === 0 && !waitingOnRoll ? (
                <Text variant="small" tone="ash" align="center" style={styles.empty}>
                    {roll
                        ? t("event.emptyRoll", { name: roll.name })
                        : awaiting
                          ? t("event.developingAll", { count: pending })
                          : photos && !shooting
                            ? t(ownOnly ? "event.emptyOwn" : "event.emptyRevealed")
                            : shooting
                              ? t("event.empty")
                              : phase === "before"
                                ? t("event.emptyBefore")
                                : t("event.emptyClosed")}
                </Text>
            ) : null}
            {unreachable && !photos && revealsAt > now.getTime() ? (
                <View style={styles.error}>
                    <Notice>{t(offline ? "camera.offline" : "event.unreachable")}</Notice>
                </View>
            ) : trouble !== null ? (
                <View style={styles.error}>
                    <Notice>{trouble}</Notice>
                    <Button
                        label={t("common.retry")}
                        variant="dark"
                        size="compact"
                        loading={showing.loading}
                        onPress={reloadAll}
                    />
                </View>
            ) : null}
            {developingCount > 0 && !photos ? (
                <View
                    accessible
                    accessibilityRole="text"
                    accessibilityLabel={t("event.developingAll", { count: developingCount })}
                    style={styles.a11yLine}
                />
            ) : null}
        </View>
    );

    const extra = developingCount - MAX_DEVELOPING;
    const fadeNew = rightAway && shooting && !reduceMotion;
    const tileHeight = (tileWidth * 4) / 3;
    const targets: TileTarget[] = [
        { x: grid.side, y: headerHeight, width: tileWidth, item: items[0] },
        {
            x: grid.side + tileWidth + grid.gap,
            y: headerHeight,
            width: tileWidth,
            item: items[1],
        },
        {
            x: grid.side,
            y: headerHeight + tileHeight + grid.gap,
            width: tileWidth,
            item: items[2],
        },
    ];

    return (
        <View style={styles.screen}>
            <View
                style={{ flex: 1 }}
                accessibilityElementsHidden={momentCandidate}
                importantForAccessibility={momentCandidate ? "no-hide-descendants" : "auto"}
            >
                <FlatList
                    ref={list}
                    data={rows}
                    keyExtractor={(_, index) => `row${index}`}
                    ItemSeparatorComponent={Gap}
                    ListHeaderComponent={header}
                    ListFooterComponent={
                        <View style={{ paddingBottom: insets.bottom + 16, paddingTop: 12 }}>
                            {!photos && extra > 0 ? (
                                <Text variant="small" tone="ash" align="center" serif italic>
                                    {t("event.more", { count: extra })}
                                </Text>
                            ) : null}
                            {(showing.loading && showing.cursor) ||
                            (roll && rollGallery.loading) ? (
                                <ActivityIndicator color={color.ash} />
                            ) : showing.moreFailed ? (
                                <View style={styles.error}>
                                    <Notice>{t("event.moreFailed")}</Notice>
                                    <Button
                                        label={t("common.retry")}
                                        variant="dark"
                                        size="compact"
                                        onPress={() => {
                                            loadMoreGallery(code, roll?.id).catch(() => null);
                                        }}
                                    />
                                </View>
                            ) : null}
                        </View>
                    }
                    onEndReached={() => {
                        // The line about a failure changes the list's length, which would ask again.
                        if (showing.moreFailed) return;
                        loadMoreGallery(code, roll?.id).catch(() => null);
                    }}
                    onEndReachedThreshold={2}
                    refreshControl={
                        <RefreshControl
                            refreshing={refreshing}
                            onRefresh={() => {
                                setRefreshing(true);
                                summary.reload();
                                people.reload();
                                if (roll) refreshGallery(code).catch(() => null);
                                refreshGallery(code, roll?.id)
                                    .catch(() => null)
                                    .finally(() => setRefreshing(false));
                            }}
                            tintColor={color.ash}
                        />
                    }
                    renderItem={({ item: row }) => (
                        <View style={styles.columns}>
                            {row.map((cell) =>
                                cell.kind === "photo" ? (
                                    <PhotoTile
                                        key={cell.item.id}
                                        item={cell.item}
                                        host={host}
                                        fade={fadeNew}
                                        shown={shownTiles}
                                        loads={showing.loads}
                                        onBroken={noteBroken}
                                        onPress={() =>
                                            router.push(
                                                `/e/${code}/${cell.item.id}${roll ? `?guest=${roll.id}` : ""}`,
                                            )
                                        }
                                    />
                                ) : (
                                    <DevelopingTile
                                        key={cell.key}
                                        index={cell.index}
                                        name={cell.name}
                                    />
                                ),
                            )}
                        </View>
                    )}
                    showsVerticalScrollIndicator={false}
                    onScroll={(e) => {
                        const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
                        scrollY.current = contentOffset.y;
                        if (
                            WEB &&
                            showing.cursor &&
                            !showing.loading &&
                            !showing.moreFailed &&
                            contentOffset.y > 0 &&
                            contentSize.height - contentOffset.y <= 2 * layoutMeasurement.height
                        )
                            loadMoreGallery(code, roll?.id).catch(() => null);
                        placeShade();
                        placeFailed();
                    }}
                    scrollEventThrottle={32}
                />
                {underStatusBar ? (
                    <View
                        style={[styles.statusShade, { height: insets.top }]}
                        pointerEvents="none"
                    />
                ) : null}
            </View>
            {momentCandidate && first?.kind === "photos" ? (
                <MomentOver
                    code={code}
                    fallback={items}
                    page={first}
                    guestId={viewer.guestId}
                    targets={targets}
                    onShow={() => list.current?.scrollToOffset({ offset: 0, animated: false })}
                    onDone={() => {
                        storage.set(`moment:${code}`, true);
                        setMomentSeen(true);
                    }}
                />
            ) : null}
            <InviteSheet
                visible={inviting}
                onClose={() => setInviting(false)}
                code={code}
                title={event.title}
            />
            <PeopleSheet
                visible={showPeople}
                onClose={() => setShowPeople(false)}
                load={people}
                revealed={photos || revealed}
                removeFrom={host ? hostEvent?.id : undefined}
                onRemoved={() => {
                    people.reload();
                    reloadAll();
                }}
                onPick={(person) => {
                    showRoll(code, { id: person.id, name: person.name });
                    setShowPeople(false);
                }}
            />
        </View>
    );
}

function MomentOver({
    code,
    fallback,
    page,
    guestId,
    targets,
    onShow,
    onDone,
}: {
    code: string;
    fallback: GalleryItem[];
    page: Extract<GalleryPage, { kind: "photos" }>;
    guestId: string | null;
    targets: readonly TileTarget[];
    onShow: () => void;
    onDone: () => void;
}) {
    const highlights = useLoad(`highlights:moment:${code}`, () =>
        api.guest.highlights(code, "moment"),
    );
    // The cards land on the first tiles, so a grid scrolled during the wait goes back to the top.
    const show = useEffectEvent(onShow);
    useEffect(() => show(), []);
    // Cards picked while photos were still developing can be too few, or miss the guest's own.
    const pickAgain = useEffectEvent(() => {
        const picked = highlights.data?.items;
        if (!picked) return;
        const own = page.mine === 0 || picked.some((item) => item.photographer.id === guestId);
        if (!own || picked.length < Math.min(HIGHLIGHT_COUNTS.moment, page.total))
            highlights.reload();
    });
    useEffect(() => pickAgain(), [page.total, page.mine]);
    const cards = (highlights.data?.items ?? fallback.slice(0, 3)).filter(
        (item) => !isHiddenPerson(code, item.photographer.id),
    );
    return (
        <Moment
            items={cards}
            total={page.total}
            photographers={page.photographers}
            mine={page.mine}
            targets={targets}
            onDone={onDone}
        />
    );
}

function PhotoTile({
    item,
    loads,
    onBroken,
    host,
    fade,
    shown,
    onPress,
}: {
    item: GalleryItem;
    loads: number;
    onBroken: (id: string, broken: boolean) => void;
    host: boolean;
    fade: boolean;
    shown: Set<string>;
    onPress: () => void;
}) {
    const width = useTileWidth();
    // The list mounts a row again when it scrolls back into view; only a new photo fades in.
    const [fadeIn] = useState(() => fade && !shown.has(item.id));
    useEffect(() => {
        shown.add(item.id);
    }, [item.id, shown]);
    const badges = host
        ? [item.hidden ? "hidden" : null, item.reports > 0 ? "reported" : null]
        : [];
    const label = [
        t("event.photoBy", { name: item.photographer.name }),
        item.hidden && host ? t("event.hiddenBadge") : null,
        item.reports > 0 && host ? t("event.reportedBadge") : null,
    ]
        .filter(Boolean)
        .join(", ");
    return (
        <Animated.View {...(fadeIn ? { entering: FadeIn.duration(400) } : {})} style={{ width }}>
            <Tile
                source={photoSource(item.thumbUrl, item.id, "thumb")}
                placeholder={item.placeholder}
                loads={loads}
                onBroken={(broken) => onBroken(item.id, broken)}
                name={item.photographer.name}
                accessibilityLabel={label}
                onPress={onPress}
            />
            {badges.some(Boolean) ? (
                <View style={styles.badges} pointerEvents="none">
                    {item.hidden && host ? (
                        <View style={styles.badge}>
                            <Icon icon={icons.hide} size={15} color={color.paper} />
                        </View>
                    ) : null}
                    {item.reports > 0 && host ? (
                        <View style={styles.badge}>
                            <Icon icon={icons.report} size={14} color={color.paper} />
                            <Text variant="caption" style={{ fontSize: 12, lineHeight: 15 }}>
                                {formatCount(item.reports)}
                            </Text>
                        </View>
                    ) : null}
                </View>
            ) : null}
        </Animated.View>
    );
}

function DevelopingTile({ index, name }: { index: number; name: string | undefined }) {
    const width = useTileWidth();
    let seed = 0;
    for (const char of name ?? "") seed = (seed * 31 + char.charCodeAt(0)) % 360;
    const hue = (seed + index * 47) % 360;
    const light = 15 + ((index * 7 + seed) % 5) * 3;
    return (
        <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.devTile, { width, backgroundColor: `hsl(${hue}, 20%, ${light}%)` }]}
        >
            <Text serif italic style={styles.devText} maxScale={CHROME_SCALE}>
                {t("event.developing")}
            </Text>
            {name ? (
                <Text serif italic style={styles.devName} numberOfLines={1} maxScale={CHROME_SCALE}>
                    {name}
                </Text>
            ) : null}
        </View>
    );
}

function Gap() {
    return <View style={{ height: grid.gap }} />;
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: color.night },
    statusShade: { position: "absolute", top: 0, left: 0, right: 0, backgroundColor: color.night },
    center: { flex: 1, justifyContent: "center", gap: 12 },
    back: { position: "absolute", left: 16 },
    night: { paddingHorizontal: gutter, paddingTop: space.m, paddingBottom: space.xs },
    actions: {
        flexDirection: "row",
        gap: 10,
        paddingTop: 8,
        paddingHorizontal: 12,
        paddingBottom: 10,
    },
    closed: {
        flex: 1,
        minHeight: 48,
        borderRadius: radius.control,
        backgroundColor: color.surface,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: space.m,
        paddingVertical: space.xs,
    },
    rollLine: { paddingHorizontal: gutter, marginBottom: space.xs },
    status: {
        minHeight: STATUS_HEIGHT,
        justifyContent: "center",
        paddingHorizontal: gutter,
    },
    roll: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "baseline",
        paddingHorizontal: gutter,
        paddingTop: 4,
        paddingBottom: 12,
    },
    empty: { paddingHorizontal: 40, paddingVertical: 28 },
    error: { paddingHorizontal: gutter, paddingBottom: space.l, alignItems: "center" },
    a11yLine: { height: 1, marginHorizontal: grid.side },
    columns: {
        flexDirection: "row",
        justifyContent: "space-between",
        paddingHorizontal: grid.side,
    },
    badges: { position: "absolute", top: 8, right: 8, flexDirection: "row", gap: 4 },
    badge: {
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        paddingHorizontal: 7,
        height: 26,
        borderRadius: radius.round,
        backgroundColor: color.glass,
    },
    devTile: {
        aspectRatio: 3 / 4,
        borderRadius: radius.tile,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
    },
    devText: { fontSize: 20, lineHeight: 24, color: "rgba(255, 255, 255, 0.85)" },
    devName: {
        position: "absolute",
        left: 12,
        right: 12,
        bottom: 9,
        fontSize: 19,
        lineHeight: 23,
        color: color.white,
        textShadowColor: "rgba(0, 0, 0, 0.7)",
        textShadowRadius: 10,
    },
});

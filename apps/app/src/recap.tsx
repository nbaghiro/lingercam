import type { GalleryItem } from "@linger/core/shots";
import { Image } from "expo-image";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useRouter } from "expo-router";
import { PauseIcon } from "phosphor-react-native/src/icons/Pause";
import { useEffect, useEffectEvent, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
    cancelAnimation,
    Easing,
    ReduceMotion,
    useAnimatedReaction,
    useAnimatedStyle,
    useSharedValue,
    withDelay,
    withTiming,
    type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
    serverNow,
    useCode,
    api,
    asApiError,
    useLoad,
    useOnForeground,
    type ApiError,
} from "@/api";
import { momentsFromPeople, problem, t } from "@/copy";
import { earliestExpiry, RENEW_BEFORE_MS, isHiddenPerson, sizeNoteOnce } from "@/gallery";
import { openPhotoSettings, PhotosDenied, savePhoto, sharePhoto } from "@/save";
import {
    Button,
    Icon,
    Notice,
    Scrim,
    Text,
    color,
    haptic,
    icons,
    hashSource,
    photoSource,
    showToast,
    space,
    useReduceMotion,
} from "@/ui";

const SLIDE_MS = 5000;
const FADE_MS = 300;
const TITLE_MS = 3000;
const ZOOM = 0.12;
const SHADE = [
    [0, 0.45],
    [0.22, 0],
    [0.58, 0],
    [1, 0.8],
] as const;

let awakes = 0;

type Slides =
    | { state: "loading" }
    | { state: "ready"; items: GalleryItem[] }
    | { state: "error"; error: ApiError };

export function RecapScreen() {
    const code = useCode();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const { width } = useWindowDimensions();
    const summary = useLoad(`summary:${code}`, () => api.guest.summary(code));
    // Reanimated reads Reduce Motion only at launch, so the recap follows the live setting itself.
    const still = useReduceMotion();
    const [slides, setSlides] = useState<Slides>({ state: "loading" });
    const [attempt, setAttempt] = useState(0);
    const [index, setIndex] = useState(0);
    const [from, setFrom] = useState<number | null>(null);
    const [paused, setPaused] = useState(false);
    const [ended, setEnded] = useState(false);
    const [play, setPlay] = useState(0);
    const [saving, setSaving] = useState(false);
    const [sharing, setSharing] = useState(false);
    const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
    // The link that failed for the slide on screen; moving on or a renewed link tries again.
    const [failed, setFailed] = useState<string | null>(null);
    const progress = useSharedValue(0);
    const playing = useSharedValue("");
    const titleOpacity = useSharedValue(1);

    useEffect(() => {
        let live = true;
        api.guest
            .highlights(code, "recap")
            .then((result) => {
                if (live) {
                    const items = result.items.filter(
                        (item) => !isHiddenPerson(code, item.photographer.id),
                    );
                    setSlides({ state: "ready", items });
                }
            })
            .catch((error: unknown) => {
                if (live) setSlides({ state: "error", error: asApiError(error) });
            });
        return () => {
            live = false;
        };
    }, [code, attempt]);

    const items = slides.state === "ready" ? slides.items : [];
    const count = items.length;
    const slide = items[Math.min(index, count - 1)];
    const waiting = !slide || !(loaded.has(slide.id) || failed === slide.url);
    const watching = count > 0 && !ended && !paused && !still;
    const running = watching && !waiting;

    const renew = useEffectEvent(async (current: GalleryItem[]) => {
        const { items: fresh } = await api.guest.highlights(
            code,
            "recap",
            current.map((item) => item.id),
        );
        const byId = new Map(fresh.map((item) => [item.id, item]));
        return current.flatMap((item) => {
            const photo = byId.get(item.id);
            return photo && !isHiddenPerson(code, photo.photographer.id) ? [photo] : [];
        });
    });
    const replace = useEffectEvent((next: GalleryItem[]) => {
        const kept = new Set(next.map((item) => item.id));
        const before = items.slice(0, index).filter((item) => kept.has(item.id));
        const to = Math.max(0, Math.min(before.length, next.length - 1));
        if (slide && !kept.has(slide.id)) {
            playing.set(next[to]?.id ?? "");
            progress.set(0);
        }
        setIndex(to);
        setFrom(null);
        setSlides({ state: "ready", items: next });
    });
    const [foreground, setForeground] = useState(0);
    useOnForeground(() => setForeground((n) => n + 1));
    useEffect(() => {
        if (slides.state !== "ready") return;
        const active = slides.items;
        const expiry = earliestExpiry(active);
        if (expiry === null) return;
        let live = true;
        const refresh = () => {
            renew(active)
                .then((next) => {
                    if (live) replace(next);
                })
                .catch(() => {
                    if (live) timer = setTimeout(refresh, 30000);
                });
        };
        const timerDelay = expiry - RENEW_BEFORE_MS - serverNow().getTime();
        let timer = setTimeout(refresh, Math.max(1000, timerDelay));
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [slides, code, foreground]);

    const go = (to: number) => {
        if (to >= count) {
            setEnded(true);
            return;
        }
        const next = Math.max(0, to);
        if (next === index) return;
        // The slide on its way out stays where it got to, so it lets go before the clock restarts.
        playing.set(items[next]?.id ?? "");
        progress.set(0);
        setFrom(index);
        setIndex(next);
        setFailed(null);
        setPaused(false);
    };

    const advance = useEffectEvent(() => go(index + 1));

    const current = slide?.id ?? "";
    useEffect(() => {
        playing.set(current);
    }, [current, playing]);

    useEffect(() => {
        if (!running) return;
        const remaining = SLIDE_MS * (1 - progress.get());
        progress.set(
            withTiming(1, {
                duration: remaining,
                easing: Easing.linear,
                reduceMotion: ReduceMotion.Never,
            }),
        );
        const id = setTimeout(advance, remaining);
        return () => {
            clearTimeout(id);
            cancelAnimation(progress);
        };
    }, [running, current, play, progress]);

    useEffect(() => {
        if (!watching) return;
        // A browser can grant this after the recap has closed, so it's let go only once granted.
        const tag = `recap-${(awakes += 1)}`;
        const held = activateKeepAwakeAsync(tag);
        held.catch(() => null);
        return () => {
            held.then(() => deactivateKeepAwake(tag)).catch(() => null);
        };
    }, [watching, foreground]);

    const opened = count > 0;
    useEffect(() => {
        if (!opened) return;
        titleOpacity.set(1);
        // Reduce Motion would skip the wait too, and the title would never be seen.
        titleOpacity.set(withDelay(TITLE_MS, withTiming(0, { duration: 600 }), ReduceMotion.Never));
    }, [opened, play, titleOpacity]);

    const leave = () => router.dismissTo({ pathname: "/e/[code]", params: { code } });

    const watchAgain = () => {
        progress.set(0);
        setFrom(null);
        setIndex(0);
        setFailed(null);
        setEnded(false);
        setPaused(false);
        setPlay((n) => n + 1);
    };

    const title = summary.data?.title ?? "";
    const titleStyle = useAnimatedStyle(() => ({ opacity: titleOpacity.get() }));

    const close = (
        <Pressable
            onPress={leave}
            accessibilityRole="button"
            accessibilityLabel={t("common.close")}
            hitSlop={14}
            style={[styles.close, { top: insets.top + 22 }]}
        >
            <Icon icon={icons.close} size={22} color={color.white} />
        </Pressable>
    );

    if (slides.state !== "ready" || !slide) {
        return (
            <View style={[styles.screen, styles.center]}>
                {slides.state === "loading" ? (
                    <ActivityIndicator color={color.ash} />
                ) : slides.state === "error" ? (
                    <View style={{ gap: space.m }}>
                        <Notice>
                            {slides.error.code === "not-revealed"
                                ? t("recap.empty")
                                : problem(slides.error.code)}
                        </Notice>
                        <Button
                            label={t("common.retry")}
                            variant="dark"
                            onPress={() => {
                                setSlides({ state: "loading" });
                                setAttempt((n) => n + 1);
                            }}
                        />
                    </View>
                ) : (
                    <Notice>{t("recap.empty")}</Notice>
                )}
                {close}
            </View>
        );
    }

    if (ended) {
        const counts = summary.data
            ? momentsFromPeople(summary.data.photoCount, summary.data.photographerCount)
            : null;
        return (
            <View style={[styles.screen, styles.end, { paddingBottom: insets.bottom + 28 }]}>
                <View style={styles.endText}>
                    <Text serif align="center" style={styles.titleText} accessibilityRole="header">
                        {title}
                    </Text>
                    {counts ? (
                        <Text variant="small" align="center" style={styles.subtitle}>
                            {counts}
                        </Text>
                    ) : null}
                </View>
                <View style={styles.endActs}>
                    <Button label={t("recap.watchAgain")} variant="dark" onPress={watchAgain} />
                    <Button label={t("moment.cta")} onPress={leave} />
                </View>
                {close}
            </View>
        );
    }

    const save = async () => {
        setSaving(true);
        try {
            await savePhoto(slide.url);
            haptic("success");
            const note = sizeNoteOnce();
            showToast(note ? `${t("photo.saved")}. ${note}` : t("photo.saved"));
        } catch (error) {
            if (error instanceof PhotosDenied) {
                showToast(t("save.denied"), {
                    label: t("common.openSettings"),
                    run: openPhotoSettings,
                });
            } else {
                showToast(t("photo.saveFailed"));
            }
        } finally {
            setSaving(false);
        }
    };

    const share = async () => {
        setSharing(true);
        try {
            await sharePhoto(slide.url);
        } catch {
            // Closing the share sheet rejects on the web; nothing to tell.
        } finally {
            setSharing(false);
        }
    };

    const behind = from !== null && from !== index ? items[from] : undefined;
    // After going back, the photo behind is also the one that comes next.
    const next = from === index + 1 ? undefined : items[index + 1];
    const shown = [
        ...(next ? [{ photo: next, role: "next" as const }] : []),
        ...(behind ? [{ photo: behind, role: "behind" as const }] : []),
        { photo: slide, role: "current" as const },
    ];

    return (
        <View style={styles.screen}>
            {shown.map(({ photo, role }) => (
                <Slide
                    key={photo.id}
                    photo={photo}
                    role={role}
                    progress={progress}
                    playing={playing}
                    still={still}
                    onLoaded={() => setLoaded((ids) => new Set(ids).add(photo.id))}
                    onFailed={() => setFailed(photo.url)}
                />
            ))}
            <Scrim stops={SHADE} tint="#000000" />
            <Pressable
                style={StyleSheet.absoluteFill}
                onPress={(e) => go(e.nativeEvent.pageX < width / 3 ? index - 1 : index + 1)}
                onLongPress={() => {
                    if (!still) setPaused(true);
                }}
                onPressOut={() => {
                    if (paused) setPaused(false);
                }}
                delayLongPress={250}
                accessibilityRole="button"
                accessibilityLabel={t("event.photoBy", { name: slide.photographer.name })}
                accessibilityActions={[
                    { name: "next", label: t("recap.next") },
                    { name: "previous", label: t("recap.previous") },
                    ...(still
                        ? []
                        : [
                              {
                                  name: "magicTap",
                                  label: paused ? t("recap.play") : t("recap.pause"),
                              },
                          ]),
                ]}
                onAccessibilityAction={(e) => {
                    if (e.nativeEvent.actionName === "next") go(index + 1);
                    else if (e.nativeEvent.actionName === "previous") go(index - 1);
                    else setPaused((p) => !p);
                }}
            />

            <View style={[styles.bars, { top: insets.top + 8 }]} pointerEvents="none">
                {items.map((s, i) => (
                    <Bar
                        key={s.id}
                        state={i < index ? "done" : i > index ? "todo" : "now"}
                        progress={progress}
                        still={still}
                    />
                ))}
            </View>
            {close}

            {paused ? (
                <View style={styles.paused} pointerEvents="none">
                    <View
                        style={styles.pausedBadge}
                        accessible
                        accessibilityLabel={t("recap.paused")}
                    >
                        <Icon icon={PauseIcon} size={26} weight="fill" color={color.white} />
                    </View>
                </View>
            ) : null}

            <View
                style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, 12) + 16 }]}
                pointerEvents="box-none"
            >
                {index === 0 ? (
                    <Animated.View style={[styles.title, titleStyle]} pointerEvents="none">
                        <Text serif align="center" style={styles.titleText}>
                            {title}
                        </Text>
                        <Text variant="small" align="center" style={styles.subtitle}>
                            {t("recap.subtitle", { seconds: (count * SLIDE_MS) / 1000 })}
                        </Text>
                    </Animated.View>
                ) : null}
                <Text serif italic style={styles.credit} numberOfLines={1}>
                    {slide.photographer.name}
                </Text>
                <View style={styles.acts}>
                    <Button
                        variant="glass"
                        label={t("recap.save")}
                        loading={saving}
                        onPress={() => {
                            save().catch(() => setSaving(false));
                        }}
                        style={{ flex: 1 }}
                    />
                    <Button
                        icon={icons.share}
                        label={t("recap.share")}
                        loading={sharing}
                        onPress={() => {
                            share().catch(() => setSharing(false));
                        }}
                        style={{ flex: 1 }}
                    />
                </View>
            </View>
        </View>
    );
}

function Bar({
    state,
    progress,
    still,
}: {
    state: "done" | "now" | "todo";
    progress: SharedValue<number>;
    still: boolean;
}) {
    const fill = useAnimatedStyle(() => ({
        width: `${state === "done" || (state === "now" && still) ? 100 : state === "now" ? progress.get() * 100 : 0}%`,
    }));
    return (
        <View style={styles.bar}>
            <Animated.View style={[styles.fill, fill]} />
        </View>
    );
}

function Slide({
    photo,
    role,
    progress,
    playing,
    still,
    onLoaded,
    onFailed,
}: {
    photo: GalleryItem;
    role: "current" | "behind" | "next";
    progress: SharedValue<number>;
    playing: SharedValue<string>;
    still: boolean;
    onLoaded: () => void;
    onFailed: () => void;
}) {
    const { width, height } = useWindowDimensions();
    const opacity = useSharedValue(role === "current" ? 0 : role === "behind" ? 1 : 0);
    const played = useSharedValue(0);
    const [broken, setBroken] = useState(false);
    const [tries, setTries] = useState(0);
    const { id } = photo;
    const active = role === "current";
    const [wasActive, setWasActive] = useState(active);
    // A photo that failed gets another go each time its slide comes up.
    if (active !== wasActive) {
        setWasActive(active);
        if (active && broken) {
            setBroken(false);
            setTries(tries + 1);
        }
    }

    useAnimatedReaction(
        () => (playing.get() === id ? progress.get() : null),
        (value) => {
            if (value !== null) played.set(value);
        },
    );

    useEffect(() => {
        if (role === "next") opacity.set(0);
        if (role === "current") {
            opacity.set(0);
            opacity.set(
                still ? 1 : withTiming(1, { duration: FADE_MS, reduceMotion: ReduceMotion.Never }),
            );
        }
    }, [role, still, opacity]);

    const landscape = photo.width > photo.height;
    const panWidth = landscape ? Math.max(width, (height * photo.width) / photo.height) : width;
    const overflow = panWidth - width;

    const fade = useAnimatedStyle(() => ({ opacity: opacity.get() }));
    // The photo moves inside the slide, which stays put and clips it to the screen.
    const motion = useAnimatedStyle(() => ({
        transform: landscape
            ? [{ translateX: -overflow * played.get() }]
            : [{ scale: 1 + ZOOM * played.get() }],
    }));

    const image = {
        source: photoSource(photo.url, photo.id, "full"),
        placeholder: hashSource(photo.placeholder),
        onLoad: () => {
            setBroken(false);
            onLoaded();
        },
        onError: () => {
            setBroken(true);
            if (active) onFailed();
        },
    };
    return (
        <Animated.View
            style={[StyleSheet.absoluteFill, styles.slide, fade]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
        >
            {landscape && still ? (
                <>
                    <Image
                        source={photoSource(photo.thumbUrl, photo.id, "thumb")}
                        placeholder={hashSource(photo.placeholder)}
                        style={StyleSheet.absoluteFill}
                        contentFit="cover"
                        blurRadius={60}
                    />
                    <View style={[StyleSheet.absoluteFill, styles.darken]} />
                    <Image
                        key={tries}
                        {...image}
                        style={StyleSheet.absoluteFill}
                        contentFit="contain"
                    />
                </>
            ) : (
                <Animated.View
                    style={[
                        landscape ? { width: panWidth, height } : StyleSheet.absoluteFill,
                        still ? null : motion,
                    ]}
                >
                    <Image
                        key={tries}
                        {...image}
                        style={StyleSheet.absoluteFill}
                        contentFit="cover"
                    />
                </Animated.View>
            )}
        </Animated.View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: color.night, overflow: "hidden" },
    center: { alignItems: "center", justifyContent: "center" },
    slide: { backgroundColor: color.night, overflow: "hidden" },
    darken: { backgroundColor: "rgba(0, 0, 0, 0.55)" },
    bars: {
        position: "absolute",
        left: 0,
        right: 0,
        flexDirection: "row",
        gap: 4,
        paddingHorizontal: 16,
    },
    bar: {
        flex: 1,
        height: 3,
        borderRadius: 2,
        overflow: "hidden",
        backgroundColor: "rgba(255, 255, 255, 0.35)",
    },
    fill: { height: 3, backgroundColor: color.white },
    close: { position: "absolute", right: 16, padding: 2 },
    paused: {
        ...StyleSheet.absoluteFill,
        alignItems: "center",
        justifyContent: "center",
    },
    pausedBadge: {
        width: 64,
        height: 64,
        borderRadius: 32,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: color.glass,
    },
    bottom: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        paddingHorizontal: 22,
        gap: 18,
    },
    title: { paddingHorizontal: 8, marginBottom: 22 },
    titleText: { fontSize: 48, lineHeight: 49, letterSpacing: -0.96, color: color.paper },
    subtitle: { marginTop: 12, color: "#DDDDDD" },
    credit: { fontSize: 17, lineHeight: 22, color: color.paper },
    acts: { flexDirection: "row", gap: 10 },
    end: { justifyContent: "flex-end", paddingHorizontal: 22 },
    endText: { flex: 1, justifyContent: "center" },
    endActs: { gap: space.s },
});

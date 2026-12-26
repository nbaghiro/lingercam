import {
    EMAIL_MAX,
    LATE_JOIN_MS,
    NAME_MAX,
    firstName,
    normalizeJoinCode,
} from "@linger/core/events";
import { shootingPhase } from "@linger/core/shots";
import { Image } from "expo-image";
import {
    Redirect,
    useFocusEffect,
    useIsFocused,
    useLocalSearchParams,
    useRouter,
} from "expo-router";
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import {
    BackHandler,
    KeyboardAvoidingView,
    Platform,
    Pressable,
    StyleSheet,
    View,
} from "react-native";
import Animated, { FadeIn, LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
    useCode,
    api,
    cached,
    invalidate,
    joinLink,
    refreshSummary,
    serverNow,
    setCached,
    storage,
    useAction,
    useLoad,
    useSession,
    type EventSummary,
    asApiError,
    type GuestResponse,
} from "@/api";
import { useCameraAccess, type CameraAccess } from "@/camera";
import { formatWhen, momentsFromPeople, problem, revealWhen, t } from "@/copy";
import { forgetGallery } from "@/gallery";
import { LegalLine } from "@/home";
import { CopyLinkButton } from "@/invite";
import { CodeEntry } from "@/joined";
import { MissingScreen } from "@/missing";
import {
    RecoverPhotos,
    eventMarks,
    isGone,
    isRevealed,
    useEventClock,
    useForgetGone,
} from "@/shutter";
import {
    Button,
    Field,
    Icon,
    IconButton,
    Mark,
    Notice,
    Text,
    color,
    haptic,
    icons,
    useReduceMotion,
} from "@/ui";
import { setShotsLeft } from "@/uploads";

const NAME_KEY = "guestName";
const WAITING_POLL_MS = 12_000;

type Step = "invite" | "name" | "camera" | "restore";

function rules(event: EventSummary, now: Date): string {
    const when = revealWhen(now, new Date(event.revealsAt));
    if (event.shotsPerGuest === null) return t("join.rulesUnlimited", { when });
    if (event.revealMode === "right-away") {
        return t("join.rulesRightAway", { shots: event.shotsPerGuest });
    }
    return t("join.rules", { shots: event.shotsPerGuest, when });
}

function takesNewGuests(event: EventSummary, now: Date): boolean {
    const phase = shootingPhase(event, now);
    if (phase === "open" || phase === "before") return true;
    return (
        phase === "closed" &&
        !isRevealed(event, now) &&
        now.getTime() < Date.parse(event.endsAt) + LATE_JOIN_MS
    );
}

function isWaiting(event: EventSummary, now: Date): boolean {
    if (shootingPhase(event, now) === "before") return true;
    return event.full && event.viewer.role === "none" && takesNewGuests(event, now);
}

function restoreProblem(code: string | undefined): string {
    if (code === "bad-link") return t("join.badLink");
    if (code === "already-joined") return t("join.alreadyJoined");
    return problem(code);
}

export function CodeRedirect() {
    const { code } = useLocalSearchParams<{ code: string }>();
    const joinCode = normalizeJoinCode(code ?? "");
    if (!joinCode) return <MissingScreen />;
    return <Redirect href={`/j/${joinCode}`} />;
}

export function JoinScreen() {
    const code = useCode();
    const params = useLocalSearchParams<{ restore?: string }>();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const reduceMotion = useReduceMotion();
    const session = useSession();
    const known = cached<EventSummary>(`summary:${code}`);
    const waiting = known !== undefined && isWaiting(known, serverNow());
    const summary = useLoad(`summary:${code}`, () => api.guest.summary(code), {
        intervalMs: waiting ? WAITING_POLL_MS : null,
    });
    const access = useCameraAccess();
    const join = useAction(async (name: string) => {
        try {
            return await api.guest.join(code, name);
        } catch (error) {
            if (asApiError(error).code === "event-full") return null;
            throw error;
        }
    });
    const restore = useAction((token: string) => api.guest.restore(code, token));
    const sendRestore = useAction((email: string) => api.guest.sendRestore(code, email));
    const [step, setStep] = useState<Step>("invite");
    const [storedName] = useState(
        () => storage.getString(NAME_KEY) ?? session?.host.name ?? undefined,
    );
    const [name, setName] = useState(storedName ?? "");
    const [email, setEmail] = useState("");
    const [sent, setSent] = useState(false);
    const [asking, setAsking] = useState(false);

    const event = summary.data;
    const now = useEventClock(eventMarks(event));
    const gone = isGone(event, summary.error);
    useForgetGone(code, gone);
    const member = event !== undefined && event.viewer.role !== "none";
    const phase = event ? shootingPhase(event, now) : null;
    const revealed = event !== undefined && isRevealed(event, now) && phase === "closed";
    const full = event !== undefined && event.full && !member && takesNewGuests(event, now);

    const focused = useIsFocused();
    const visit = useRef<{ code: string; step: Step; busy: boolean } | null>(null);
    useFocusEffect(
        useCallback(() => {
            visit.current = { code, step, busy: false };
            setAsking(false);
            return () => {
                visit.current = null;
            };
        }, [code, step]),
    );

    const go = (camera: boolean) => {
        if (!visit.current) return;
        visit.current = null;
        router.replace({ pathname: "/e/[code]", params: { code } });
        if (camera) router.push({ pathname: "/e/[code]/camera", params: { code } });
    };

    const joined = (result: GuestResponse) => {
        haptic("success");
        setCached(`me:${code}`, result);
        invalidate("joined");
        setShotsLeft(code, result.shotsLeft);
        forgetGallery(code);
    };

    const restoring = useRef(false);
    const restoreFrom = useEffectEvent((token: string) => {
        restore
            .run(token)
            .then((result) => {
                if (!result) return;
                joined(result);
                invalidate(`summary:${code}`);
                if (visit.current?.code === code) go(false);
            })
            .catch(() => null);
    });
    useEffect(() => {
        if (!focused || !params.restore || restoring.current) return;
        restoring.current = true;
        restoreFrom(params.restore);
    }, [focused, params.restore]);

    const onStep = step !== "invite" && event !== undefined && !gone;
    useFocusEffect(
        useCallback(() => {
            if (!onStep || Platform.OS !== "android") return undefined;
            const sub = BackHandler.addEventListener("hardwareBackPress", () => {
                setStep("invite");
                return true;
            });
            return () => sub.remove();
        }, [onStep]),
    );

    const enter = async (name?: string) => {
        const current = visit.current;
        if (!current || current.code !== code || current.step !== step || current.busy) return;
        current.busy = true;
        setAsking(true);
        try {
            let confirmed: EventSummary | undefined;
            if (name !== undefined) {
                const result = await join.run(name);
                if (result === null && current === visit.current) {
                    setStep("invite");
                    summary.reload();
                }
                if (!result) return;
                storage.set(NAME_KEY, name);
                const { event: fresh, ...response } = result;
                joined(response);
                confirmed = fresh;
                if (confirmed) setCached(`summary:${code}`, confirmed);
                if (current !== visit.current) {
                    invalidate(`summary:${code}`);
                    return;
                }
            }
            const canShoot = async (known?: EventSummary) => {
                const latest = known ?? (await refreshSummary(code));
                if (current !== visit.current) return false;
                if (!latest || latest.viewer.role === "none") {
                    setStep("invite");
                    return false;
                }
                if (shootingPhase(latest, serverNow()) === "open") return true;
                go(false);
                return false;
            };
            if (!(await canShoot(confirmed))) return;
            if (access.granted && Platform.OS !== "web") {
                go(true);
                return;
            }
            const granted = access.canAsk && (await access.request().catch(() => false));
            if (current !== visit.current) return;
            if (access.canAsk && !access.granted && !(await canShoot())) return;
            if (granted) go(true);
            else setStep("camera");
        } finally {
            current.busy = false;
            if (visit.current === current) setAsking(false);
        }
    };

    const allowedLater = useEffectEvent(() => {
        enter().catch(() => null);
    });
    useEffect(() => {
        if (focused && step === "camera" && access.granted && Platform.OS !== "web") allowedLater();
    }, [focused, step, access.granted]);

    const joinAs = (as: string) => {
        const trimmed = as.trim();
        return trimmed ? enter(trimmed) : Promise.resolve();
    };

    const primary = () => {
        if (member) return enter();
        if (storedName) return joinAs(storedName);
        setStep("name");
        return Promise.resolve();
    };

    const sendLink = async () => {
        const trimmed = email.trim();
        if (!trimmed) return;
        const result = await sendRestore.run(trimmed);
        if (result !== undefined) setSent(true);
    };

    let content: ReactNode;
    if (!event && summary.error?.code === "not-found") {
        content = (
            <>
                <Title>{t("join.notFoundTitle")}</Title>
                <Line>{t("join.notFoundBody")}</Line>
                <RecoverPhotos code={code} />
                <CodeEntry
                    initialCode={code}
                    onSubmit={(next) =>
                        router.replace({ pathname: "/j/[code]", params: { code: next } })
                    }
                />
            </>
        );
    } else if (!event && summary.error?.code === "too-many") {
        content = (
            <>
                <Title>{t("join.busyTitle")}</Title>
                <Line>{t("join.busyBody")}</Line>
                <Button label={t("common.retry")} onPress={summary.reload} />
            </>
        );
    } else if (!event && summary.error) {
        content = (
            <>
                <Title>{t("join.offlineTitle")}</Title>
                <Line>{t("join.offlineBody")}</Line>
                <Button label={t("common.retry")} onPress={summary.reload} />
            </>
        );
    } else if (!event) {
        content = <Placeholder />;
    } else if (gone) {
        content = (
            <>
                <Title>{t("event.gone")}</Title>
                <RecoverPhotos code={code} />
                <Button label={t("event.backToEvents")} onPress={() => router.replace("/")} />
            </>
        );
    } else if (!member && event.viewer.removed) {
        content = (
            <>
                <Title>{problem("removed")}</Title>
                <Line>{t("join.removedBody")}</Line>
                <RecoverPhotos code={code} />
                <Button label={t("event.backToEvents")} onPress={() => router.replace("/")} />
            </>
        );
    } else if (step === "name") {
        content = (
            <>
                <Back onPress={() => setStep("invite")} />
                <Title>{t("join.nameTitle")}</Title>
                <Line>{t("join.nameBody")}</Line>
                <Field
                    value={name}
                    onChangeText={setName}
                    placeholder={t("join.namePlaceholder")}
                    maxLength={NAME_MAX}
                    autoFocus
                    autoCapitalize="words"
                    autoComplete="given-name"
                    textContentType="givenName"
                    returnKeyType="go"
                    onSubmitEditing={() => {
                        joinAs(name).catch(() => null);
                    }}
                    style={{ textAlign: "center", marginBottom: 6 }}
                    accessibilityLabel={t("join.namePlaceholder")}
                />
                {join.error ? <Notice>{problem(join.error.code)}</Notice> : null}
                <Button
                    label={t("common.continue")}
                    loading={join.busy || asking}
                    disabled={name.trim().length === 0}
                    onPress={() => {
                        joinAs(name).catch(() => null);
                    }}
                />
            </>
        );
    } else if (step === "camera") {
        const web = Platform.OS === "web";
        content = (
            <>
                <View style={styles.cameraIcon}>
                    <Icon icon={icons.camera} size={40} weight="duotone" />
                </View>
                <Title>{t("join.cameraTitle")}</Title>
                <Line>{web ? t("camera.webDenied") : t("join.cameraDenied")}</Line>
                {web ? null : (
                    <Button label={t("join.openSettings")} onPress={access.openSettings} />
                )}
                {web || access.canAsk ? (
                    <Button
                        label={t("common.retry")}
                        icon={icons.camera}
                        variant={web ? "primary" : "dark"}
                        loading={asking}
                        onPress={() => {
                            enter().catch(() => null);
                        }}
                    />
                ) : null}
            </>
        );
    } else if (step === "restore") {
        content = (
            <>
                <Back onPress={() => setStep("invite")} />
                <Title>{t("join.restoreTitle")}</Title>
                <Line>{sent ? t("join.restoreSent") : t("join.restoreBody")}</Line>
                {sent ? null : (
                    <>
                        <Field
                            value={email}
                            onChangeText={setEmail}
                            placeholder={t("join.restoreEmail")}
                            maxLength={EMAIL_MAX}
                            autoFocus
                            autoCapitalize="none"
                            autoComplete="email"
                            keyboardType="email-address"
                            textContentType="emailAddress"
                            returnKeyType="send"
                            onSubmitEditing={() => {
                                sendLink().catch(() => null);
                            }}
                            style={{ textAlign: "center", marginBottom: 6 }}
                            accessibilityLabel={t("join.restoreEmail")}
                        />
                        {sendRestore.error ? (
                            <Notice>{problem(sendRestore.error.code)}</Notice>
                        ) : null}
                        <Button
                            label={t("join.restoreSend")}
                            loading={sendRestore.busy}
                            disabled={email.trim().length === 0}
                            onPress={() => {
                                sendLink().catch(() => null);
                            }}
                        />
                    </>
                )}
            </>
        );
    } else {
        content = (
            <Invite
                event={event}
                now={now}
                member={member}
                phase={phase}
                revealed={revealed}
                full={full}
                storedName={storedName}
                openIn={access.openIn}
                busy={join.busy || asking || restore.busy}
                problemLine={
                    restore.error
                        ? restoreProblem(restore.error.code)
                        : join.error
                          ? problem(join.error.code)
                          : null
                }
                restoring={restore.busy}
                onPrimary={() => {
                    primary().catch(() => null);
                }}
                onSeeEvent={() => go(false)}
                onRetry={summary.reload}
                onNotMe={() => {
                    setName("");
                    setStep("name");
                }}
                onOtherDevice={() => {
                    setSent(false);
                    setStep("restore");
                }}
            />
        );
    }

    return (
        <View style={styles.screen}>
            {event?.coverUrl ? (
                <Image
                    source={event.coverUrl}
                    style={[StyleSheet.absoluteFill, styles.backdrop]}
                    contentFit="cover"
                    blurRadius={4}
                />
            ) : null}
            <View style={[StyleSheet.absoluteFill, styles.dim]} />
            <KeyboardAvoidingView style={styles.fill} behavior="padding">
                <View style={[styles.dock, { paddingBottom: Math.max(insets.bottom - 24, 10) }]}>
                    <Animated.View
                        {...(reduceMotion ? {} : { layout: LinearTransition.duration(220) })}
                        style={styles.sheet}
                    >
                        <Animated.View
                            key={`${step}-${event ? "ready" : "loading"}`}
                            entering={FadeIn.duration(220)}
                            style={styles.content}
                        >
                            {content}
                        </Animated.View>
                    </Animated.View>
                </View>
            </KeyboardAvoidingView>
        </View>
    );
}

interface InviteProps {
    event: EventSummary;
    now: Date;
    member: boolean;
    phase: ReturnType<typeof shootingPhase> | null;
    revealed: boolean;
    full: boolean;
    storedName: string | undefined;
    openIn: CameraAccess["openIn"];
    busy: boolean;
    problemLine: string | null;
    restoring: boolean;
    onPrimary: () => void;
    onSeeEvent: () => void;
    onRetry: () => void;
    onNotMe: () => void;
    onOtherDevice: () => void;
}

function Invite({
    event,
    now,
    member,
    phase,
    revealed,
    full,
    storedName,
    openIn,
    busy,
    problemLine,
    restoring,
    onPrimary,
    onSeeEvent,
    onRetry,
    onNotMe,
    onOtherDevice,
}: InviteProps) {
    const reveal = revealWhen(now, new Date(event.revealsAt));
    let title: string;
    let line: string | null;
    let rulesLine: string | null = null;
    const lateJoinOver = now.getTime() >= Date.parse(event.endsAt) + LATE_JOIN_MS;
    let action: ReactNode;
    let below: ReactNode = null;
    let joining = false;

    const joinLabel = !member && storedName ? t("join.as", { name: storedName }) : null;
    const notMe =
        joinLabel && storedName ? (
            <TextLink label={t("join.notMe", { name: storedName })} onPress={onNotMe} />
        ) : null;

    if (event.state === "draft") {
        title = t("join.draftTitle", { title: event.title });
        line = t("join.draftBody");
        action = <Button label={t("common.retry")} variant="dark" onPress={onRetry} />;
    } else if (revealed && member) {
        title = t("join.revealedTitle");
        line = t("join.countsLine", {
            counts: momentsFromPeople(event.photoCount, event.photographerCount),
        });
        action = <Button label={t("join.seePhotos")} onPress={onSeeEvent} />;
    } else if (revealed || (phase === "closed" && !member && lateJoinOver)) {
        title = t("join.notMemberTitle");
        line = t("join.notMemberBody");
        action = <Button label={t("join.otherDevice")} variant="dark" onPress={onOtherDevice} />;
    } else if (phase === "closed" && !full) {
        title = t("join.endedTitle");
        line = t("join.endedBody", { when: reveal });
        action = member ? (
            <Button label={t("join.seeEvent")} onPress={onSeeEvent} />
        ) : (
            <Button label={joinLabel ?? t("join.joinNow")} loading={busy} onPress={onPrimary} />
        );
        below = member ? null : notMe;
        joining = !member;
    } else if (full) {
        title = t("join.fullTitle", { title: event.title });
        line = t("join.fullBody");
        action = <Button label={t("common.retry")} variant="dark" onPress={onRetry} />;
    } else if (openIn && !member) {
        title = t("camera.inAppTitle", { browser: openIn });
        line = t("camera.inAppBody", { browser: openIn });
        rulesLine = joinLink(event.code);
        action = <CopyLinkButton url={joinLink(event.code)} />;
    } else if (phase === "before") {
        title = t("join.invited", { title: event.title });
        line = t("join.opensWhen", {
            when: formatWhen(now, new Date(event.startsAt)),
        });
        rulesLine = `${rules(event, now)} ${t("join.cameraOnly")}`;
        action = (
            <Button
                label={member ? t("join.seeEvent") : (joinLabel ?? t("join.joinNow"))}
                loading={busy}
                onPress={onPrimary}
            />
        );
        below = notMe;
        joining = !member;
    } else {
        title = t("join.invited", { title: event.title });
        line = rules(event, now);
        rulesLine = t("join.cameraOnly");
        action = (
            <Button
                label={joinLabel ?? t("join.openCamera")}
                icon={icons.camera}
                loading={busy}
                onPress={onPrimary}
            />
        );
        below = notMe;
        joining = !member;
    }

    return (
        <>
            <View style={styles.photo}>
                {event.coverUrl ? (
                    <Image
                        source={event.coverUrl}
                        style={StyleSheet.absoluteFill}
                        contentFit="cover"
                        transition={200}
                    />
                ) : (
                    <View style={[StyleSheet.absoluteFill, styles.noCover]}>
                        <Mark size={56} tint={color.faint} />
                    </View>
                )}
            </View>
            <View style={styles.by}>
                <Mark size={16} tint={color.ash} />
                <Text variant="small" tone="ash" style={{ fontSize: 14 }}>
                    {event.hostName
                        ? t("join.byHost", { name: firstName(event.hostName) })
                        : t("join.by")}
                </Text>
            </View>
            <Title>{title}</Title>
            {line ? <Line>{line}</Line> : null}
            {rulesLine ? <Line>{rulesLine}</Line> : null}
            {restoring ? <Line>{t("join.restoring")}</Line> : null}
            {problemLine ? <Notice>{problemLine}</Notice> : null}
            {member ? null : <RecoverPhotos code={event.code} />}
            {action}
            {below}
            {joining ? <LegalLine sentence={t("join.legal")} /> : null}
        </>
    );
}

function Title({ children }: { children: string }) {
    return (
        <Text variant="heading" align="center" accessibilityRole="header">
            {children}
        </Text>
    );
}

function Line({ children }: { children: string }) {
    return (
        <Text variant="small" tone="ash" align="center">
            {children}
        </Text>
    );
}

function TextLink({ label, onPress }: { label: string; onPress: () => void }) {
    return (
        <Pressable onPress={onPress} accessibilityRole="button" hitSlop={10} style={styles.link}>
            <Text variant="small" tone="ash" align="center" style={styles.linkText}>
                {label}
            </Text>
        </Pressable>
    );
}

function Back({ onPress }: { onPress: () => void }) {
    return (
        <View style={styles.back}>
            <IconButton icon={icons.back} onPress={onPress} accessibilityLabel={t("common.back")} />
        </View>
    );
}

function Placeholder() {
    return (
        <View accessible accessibilityLabel={t("join.loading")} style={{ gap: 14 }}>
            <View style={styles.photo} />
            <View style={[styles.bar, { width: "40%" }]} />
            <View style={[styles.bar, styles.barTall, { width: "80%" }]} />
            <View style={[styles.bar, { width: "65%" }]} />
            <View style={styles.buttonShape} />
        </View>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: color.night, overflow: "hidden" },
    backdrop: { transform: [{ scale: 1.08 }] },
    dim: { backgroundColor: "rgba(13, 13, 13, 0.45)" },
    fill: { flex: 1, justifyContent: "flex-end" },
    dock: { paddingHorizontal: 10, alignItems: "center" },
    sheet: {
        borderRadius: 52,
        backgroundColor: color.sheet,
        paddingTop: 24,
        paddingHorizontal: 24,
        paddingBottom: 40,
        width: "100%",
        maxWidth: 460,
        overflow: "hidden",
    },
    content: { gap: 14 },
    photo: { height: 220, borderRadius: 26, overflow: "hidden", backgroundColor: color.surface },
    noCover: { alignItems: "center", justifyContent: "center" },
    by: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
    cameraIcon: { alignItems: "center", paddingVertical: 12 },
    back: { flexDirection: "row" },
    link: { alignSelf: "center", paddingVertical: 4 },
    linkText: { textDecorationLine: "underline" },
    bar: {
        height: 12,
        borderRadius: 6,
        backgroundColor: color.surface,
        alignSelf: "center",
    },
    barTall: { height: 22, borderRadius: 8 },
    buttonShape: { height: 56, borderRadius: 18, backgroundColor: color.surface },
});

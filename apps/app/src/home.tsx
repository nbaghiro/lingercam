import { dueState, type Event } from "@linger/core/events";
import { shootingPhase } from "@linger/core/shots";
import Constants from "expo-constants";
import { Image } from "expo-image";
import * as Notifications from "expo-notifications";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { useFocusEffect, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    ActionSheetIOS,
    Linking,
    Platform,
    Pressable,
    RefreshControl,
    Text as RNText,
    ScrollView,
    StyleSheet,
    View,
    type HostInstance,
    type ScrollViewInstance,
} from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import {
    SITE_URL,
    api,
    asApiError,
    dismissSignedOutNotice,
    invalidateHostEvents,
    joinLink,
    serverNow,
    siteLink,
    storage,
    useAction,
    useHostEvents,
    useOnForeground,
    useSession,
    useSignedOutNotice,
    type Session,
} from "@/api";
import {
    dayLabel,
    deviceZone,
    formatDay,
    formatDuration,
    formatWhen,
    problem,
    revealLabel,
    stateLabel,
    t,
} from "@/copy";
import { InviteSheet, shareLink } from "@/invite";
import { CodeEntry, JoinedEvents } from "@/joined";
import { hasPendingClaims } from "@/purchase";
import {
    Button,
    Icon,
    IconButton,
    Input,
    Mark,
    Notice,
    Row,
    RowGroup,
    Screen,
    Sheet,
    Text,
    Wordmark,
    color,
    confirm,
    Scrim,
    gutter,
    haptic,
    icons,
    occasionIcons,
    radius,
    showToast,
    space,
    useReduceMotion,
} from "@/ui";
import { useShots } from "@/uploads";

const WELCOME_PHOTO = require("../../../brand/photos/w-hero.jpg");

const WELCOME_FADE = [
    [0, 0],
    [1, 0.9],
] as const satisfies readonly [number, number][];
const WELCOME_SHADE = "rgba(13, 13, 13, 0.9)";

const SHEET_GONE_MS = 500;

const CARD_SHADE = [
    [0, 0],
    [0.45, 0.6],
    [1, 0.9],
] as const satisfies readonly [number, number][];

const FRESH_ROOM = 48;

export function HomeScreen() {
    const session = useSession();
    if (Platform.OS === "web") return <GuestHome />;
    if (!session) return <Welcome />;
    return <Events session={session} />;
}

function Welcome() {
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const [signingIn, setSigningIn] = useState(false);
    const [enteringCode, setEnteringCode] = useState(false);
    const signedOut = useSignedOutNotice();
    const [showSignedOut] = useState(signedOut);
    useEffect(() => {
        dismissSignedOutNotice();
    }, []);

    return (
        <View style={styles.fill}>
            <Image source={WELCOME_PHOTO} style={styles.welcomePhoto} contentFit="cover" />
            <Svg style={styles.welcomePhoto} pointerEvents="none">
                <Defs>
                    <LinearGradient id="welcome" x1="0" y1="0" x2="0" y2="1">
                        <Stop offset={0} stopColor={color.night} stopOpacity={0.3} />
                        <Stop offset={0.45} stopColor={color.night} stopOpacity={0.1} />
                        <Stop offset={1} stopColor={color.night} stopOpacity={1} />
                    </LinearGradient>
                </Defs>
                <Rect width="100%" height="100%" fill="url(#welcome)" />
            </Svg>
            <ScrollView
                style={styles.fill0}
                contentContainerStyle={[
                    styles.welcomeBody,
                    { paddingBottom: Math.max(insets.bottom, 12) + 10, paddingTop: insets.top },
                ]}
                showsVerticalScrollIndicator={false}
            >
                <View style={styles.welcomeText}>
                    {/* With events joined, the text rises over the photo; this keeps it on dark. */}
                    <View style={styles.welcomeFade} pointerEvents="none">
                        <Scrim stops={WELCOME_FADE} />
                    </View>
                    <View style={styles.welcomeShade} pointerEvents="none" />
                    <Wordmark size={34} />
                    <Text variant="display" style={{ marginTop: 22 }}>
                        {t("welcome.title")}
                    </Text>
                    <Text variant="small" tone="ash" style={{ marginTop: 12, marginBottom: 28 }}>
                        {t("welcome.body")}
                    </Text>
                    {showSignedOut ? <Notice>{problem("signed-out")}</Notice> : null}
                    <JoinedEvents
                        onOpen={(code) => router.push({ pathname: "/e/[code]", params: { code } })}
                    />
                    <Button
                        label={t("welcome.email")}
                        icon={icons.email}
                        onPress={() => setSigningIn(true)}
                    />
                    <Pressable
                        onPress={() => setEnteringCode(true)}
                        accessibilityRole="button"
                        hitSlop={8}
                        style={{ alignSelf: "center", marginTop: space.l }}
                    >
                        <Text variant="small" tone="ash" weight="medium">
                            {t("welcome.haveCode")}
                        </Text>
                    </Pressable>
                    <LegalLine />
                </View>
            </ScrollView>
            <SignInSheet visible={signingIn} onClose={() => setSigningIn(false)} />
            <Sheet visible={enteringCode} onClose={() => setEnteringCode(false)}>
                <Text variant="heading" align="center" accessibilityRole="header">
                    {t("code.title")}
                </Text>
                <Text variant="small" tone="ash" align="center">
                    {t("code.body")}
                </Text>
                <CodeEntry
                    onSubmit={(code) => {
                        setEnteringCode(false);
                        router.push({ pathname: "/j/[code]", params: { code } });
                    }}
                />
            </Sheet>
        </View>
    );
}

/** "By continuing you agree to the Terms and the Privacy Policy.", with two separate links. */
/** A sentence naming the Terms and the Privacy Policy, each a link. */
export function LegalLine({ sentence = t("welcome.legal") }: { sentence?: string }) {
    const links = [
        { label: t("welcome.legalTerms"), url: siteLink("terms") },
        { label: t("welcome.legalPrivacy"), url: siteLink("privacy") },
    ];
    const parts: ({ text: string } | { text: string; url: string })[] = [];
    let rest = sentence;
    for (const link of links) {
        const at = rest.indexOf(link.label);
        if (at < 0) continue;
        if (at > 0) parts.push({ text: rest.slice(0, at) });
        parts.push({ text: link.label, url: link.url });
        rest = rest.slice(at + link.label.length);
    }
    if (rest) parts.push({ text: rest });
    return (
        <View style={{ marginTop: space.l }}>
            <Text variant="caption" tone="ash" align="center">
                {parts.map((part, i) =>
                    "url" in part ? (
                        <RNText
                            key={i}
                            onPress={() => openLink(part.url)}
                            accessibilityRole="link"
                            style={styles.legalLink}
                            suppressHighlighting={false}
                        >
                            {part.text}
                        </RNText>
                    ) : (
                        part.text
                    ),
                )}
            </Text>
        </View>
    );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_SECONDS = 30;

function signInProblem(step: "start" | "verify", code: string): string {
    if (step === "start" && code === "too-many") return t("signIn.tooMany");
    return problem(code);
}

function SignInSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
    const [email, setEmail] = useState("");
    const [code, setCode] = useState("");
    const [sentTo, setSentTo] = useState<string | null>(null);
    const [problemLine, setProblemLine] = useState<string | null>(null);
    const [resent, setResent] = useState(false);
    const [sentAt, setSentAt] = useState(0);
    const [now, setNow] = useState(() => Date.now());
    const start = useAction(api.auth.start);
    const verify = useAction(api.auth.verify);

    const waitSeconds = Math.max(0, Math.ceil((sentAt + RESEND_SECONDS * 1000 - now) / 1000));
    useEffect(() => {
        if (waitSeconds === 0) return;
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [waitSeconds]);

    const send = async (again: boolean) => {
        const address = (again ? (sentTo ?? email) : email).trim().toLowerCase();
        if (!EMAIL.test(address)) {
            setProblemLine(t("signIn.badEmail"));
            return;
        }
        setProblemLine(null);
        verify.reset();
        const ok = await start.run(address);
        if (ok === undefined) return;
        setSentTo(address);
        setResent(again);
        setCode("");
        setSentAt(Date.now());
        setNow(Date.now());
    };

    const submit = async (value: string) => {
        if (!sentTo || value.length !== 6) return;

        const session = await verify.run(sentTo, value);
        if (!session) {
            setCode("");
            return;
        }
        haptic("success");
        close();
    };

    const close = () => {
        setCode("");
        setSentTo(null);
        setProblemLine(null);
        setResent(false);
        start.reset();
        verify.reset();
        onClose();
    };

    const error =
        problemLine ??
        (start.error
            ? signInProblem("start", start.error.code)
            : verify.error
              ? signInProblem("verify", verify.error.code)
              : null);

    return (
        <Sheet visible={visible} onClose={close}>
            {sentTo === null ? (
                <>
                    <Text variant="heading" align="center" accessibilityRole="header">
                        {t("signIn.title")}
                    </Text>
                    <Text variant="small" tone="ash" align="center">
                        {t("signIn.body")}
                    </Text>
                    <Input
                        value={email}
                        onChangeText={setEmail}
                        placeholder={t("signIn.emailPlaceholder")}
                        autoCapitalize="none"
                        autoComplete="email"
                        keyboardType="email-address"
                        textContentType="emailAddress"
                        returnKeyType="send"
                        autoFocus
                        onSubmitEditing={() => {
                            send(false).catch(showFailure);
                        }}
                        accessibilityLabel={t("signIn.emailPlaceholder")}
                    />
                    {error ? <Notice>{error}</Notice> : null}
                    <Button
                        label={t("signIn.send")}
                        loading={start.busy}
                        onPress={() => {
                            send(false).catch(showFailure);
                        }}
                    />
                </>
            ) : (
                <>
                    <Text variant="heading" align="center" accessibilityRole="header">
                        {t("signIn.codeTitle")}
                    </Text>
                    <Text variant="small" tone="ash" align="center">
                        {t("signIn.codeBody", { email: sentTo })}
                    </Text>
                    <Input
                        value={code}
                        onChangeText={(text) => {
                            const digits = text.replace(/\D/g, "").slice(0, 6);
                            setCode(digits);
                            if (digits.length === 6) submit(digits).catch(showFailure);
                        }}
                        placeholder={t("signIn.codePlaceholder")}
                        keyboardType="number-pad"
                        textContentType="oneTimeCode"
                        autoComplete="one-time-code"
                        autoFocus
                        maxLength={6}
                        style={styles.codeInput}
                        accessibilityLabel={t("signIn.codeLabel")}
                    />
                    {Platform.OS === "ios" ? (
                        <View style={{ alignItems: "center" }}>
                            <TextLink
                                label={t("signIn.openMail")}
                                onPress={() => {
                                    Linking.openURL("message://").catch(() => null);
                                }}
                            />
                        </View>
                    ) : null}
                    {error ? <Notice>{error}</Notice> : null}
                    {resent && !error ? (
                        <Text variant="small" tone="ash" align="center">
                            {t("signIn.resent")}
                        </Text>
                    ) : null}
                    <Button
                        label={t("signIn.verify")}
                        loading={verify.busy}
                        disabled={code.length !== 6}
                        onPress={() => {
                            submit(code).catch(showFailure);
                        }}
                    />
                    <View style={styles.sheetLinks}>
                        <TextLink
                            label={
                                waitSeconds > 0
                                    ? t("signIn.resendIn", { seconds: waitSeconds })
                                    : t("signIn.resend")
                            }
                            disabled={waitSeconds > 0 || start.busy}
                            onPress={() => {
                                send(true).catch(showFailure);
                            }}
                        />
                        <TextLink
                            label={t("signIn.changeEmail")}
                            onPress={() => {
                                setSentTo(null);
                                setCode("");
                                setProblemLine(null);
                                start.reset();
                                verify.reset();
                            }}
                        />
                    </View>
                </>
            )}
        </Sheet>
    );
}

interface TextLinkProps {
    label: string;
    onPress: () => void;
    disabled?: boolean;
}

function TextLink({ label, onPress, disabled = false }: TextLinkProps) {
    return (
        <Pressable
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            hitSlop={8}
        >
            <Text variant="small" tone={disabled ? "faint" : "ash"} weight="medium">
                {label}
            </Text>
        </Pressable>
    );
}

function NameSheet({
    visible,
    initial,
    onClose,
}: {
    visible: boolean;
    initial: string;
    onClose: () => void;
}) {
    const [name, setName] = useState(initial);
    const [opened, setOpened] = useState(false);
    const rename = useAction(api.me.rename);
    if (visible !== opened) {
        setOpened(visible);
        if (visible) setName(initial);
    }
    const save = async () => {
        const trimmed = name.trim();
        if (!trimmed) return;
        if (trimmed === initial) {
            onClose();
            return;
        }
        const host = await rename.run(trimmed);
        if (!host) return;
        haptic("success");
        onClose();
    };
    return (
        <Sheet
            visible={visible}
            onClose={() => {
                rename.reset();
                onClose();
            }}
        >
            <Text variant="heading" align="center" accessibilityRole="header">
                {t("signIn.nameTitle")}
            </Text>
            <Text variant="small" tone="ash" align="center">
                {t("signIn.nameBody")}
            </Text>
            <Input
                value={name}
                onChangeText={setName}
                placeholder={t("join.namePlaceholder")}
                autoCapitalize="words"
                autoComplete="name"
                textContentType="name"
                returnKeyType="done"
                maxLength={40}
                autoFocus
                onSubmitEditing={() => {
                    save().catch(showFailure);
                }}
                accessibilityLabel={t("settings.name")}
            />
            {rename.error ? <Notice>{problem(rename.error.code)}</Notice> : null}
            <Button
                label={t("signIn.nameSave")}
                loading={rename.busy}
                disabled={name.trim() === ""}
                onPress={() => {
                    save().catch(showFailure);
                }}
            />
        </Sheet>
    );
}

type Group = "live" | "upcoming" | "waiting" | "drafts" | "revealed" | "past";

const GROUPS: readonly Group[] = ["live", "upcoming", "waiting", "drafts", "revealed", "past"];

function groupOf(event: Event, now: Date): Group {
    const state = dueState(
        event.state,
        event.settings,
        event.revealedAt ? new Date(event.revealedAt) : null,
        now,
    );
    switch (state) {
        case "draft":
            return "drafts";
        case "live":
            return shootingPhase({ state, ...event.settings }, now) === "before"
                ? "upcoming"
                : "live";
        case "ended":
            return "waiting";
        case "revealed":
            return "revealed";
        case "archived":
            return "past";
    }
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

function sortKey(group: Group, event: Event): number {
    switch (group) {
        case "live":
            return time(event.settings.endsAt);
        case "upcoming":
            return time(event.settings.startsAt);
        case "waiting":
            return time(event.revealsAt);
        case "drafts":
            return -time(event.createdAt);
        case "revealed":
        case "past":
            return -time(event.revealedAt ?? event.revealsAt);
    }
}

function grouped(list: readonly Event[], now: Date): { group: Group; events: Event[] }[] {
    const byGroup = new Map<Group, Event[]>();
    for (const event of list) {
        const group = groupOf(event, now);
        byGroup.set(group, [...(byGroup.get(group) ?? []), event]);
    }
    return GROUPS.flatMap((group) => {
        const events = byGroup.get(group);
        if (!events) return [];
        events.sort((a, b) => sortKey(group, a) - sortKey(group, b));
        return [{ group, events }];
    });
}

function cardLine(event: Event, group: Group, now: Date): string {
    switch (group) {
        case "live":
            return t("home.line.live", {
                left: formatDuration(time(event.settings.endsAt) - now.getTime()),
                moments: event.photoCount,
            });
        case "upcoming":
            return t("home.line.upcoming", {
                when: formatWhen(now, new Date(event.settings.startsAt)),
            });
        case "waiting":
            return t("home.line.waiting", {
                day: formatDay(new Date(event.settings.startsAt), deviceZone()),
                reveal: revealLabel(now, new Date(event.revealsAt)),
            });
        case "drafts":
            return t("home.draft");
        case "revealed":
        case "past":
            return t("home.line.revealed", {
                photos: event.photoCount,
                date: dayLabel(new Date(event.revealedAt ?? event.revealsAt), now),
            });
    }
}

function chipLabel(event: Event, group: Group): string {
    if (group === "upcoming") return t("home.group.upcoming");
    if (group === "waiting") return stateLabel("ended");
    if (group === "past") return stateLabel("archived");
    if (group === "drafts") return stateLabel("draft");
    if (group === "revealed") return stateLabel("revealed");
    return stateLabel(event.state === "live" ? "live" : "ended");
}

function Events({ session }: { session: Session }) {
    const router = useRouter();
    const events = useHostEvents();
    const list = events.data;
    const [pulling, setPulling] = useState(false);
    const [inviting, setInviting] = useState<Event | null>(null);
    const [naming, setNaming] = useState(
        () => storage.getString("nameNewHost") === session.host.id,
    );
    const [settled, setSettled] = useState(false);
    useEffect(() => {
        storage.remove("nameNewHost");
        const timer = setTimeout(() => setSettled(true), SHEET_GONE_MS);
        return () => clearTimeout(timer);
    }, []);
    const still = useReduceMotion();
    const insets = useSafeAreaInsets();
    const [menuFor, setMenuFor] = useState<Event | null>(null);

    if (pulling && !events.loading) setPulling(false);

    const [focused, setFocused] = useState(false);
    useFocusEffect(
        useCallback(() => {
            setFocused(true);
            return () => setFocused(false);
        }, []),
    );

    // An event that arrives while the list is off screen, such as the one being made, is scrolled
    // into view when the list comes back. One that arrives while it's on screen, from a refresh,
    // leaves the scroll where the host put it. Setup saves a draft before it is finished, and the
    // host can still discard it on the way back, so the list waits until the event is no longer a
    // draft, and forgets it if it goes.
    const scroll = useRef<ScrollViewInstance>(null);
    const content = useRef<HostInstance>(null);
    const freshCard = useRef<HostInstance>(null);
    const [known, setKnown] = useState(list);
    const [fresh, setFresh] = useState<string | null>(null);
    if (list !== known) {
        setKnown(list);
        const added = known && list?.filter((e) => !known.some((k) => k.id === e.id));
        const newest = added?.sort((a, b) => time(b.createdAt) - time(a.createdAt))[0];
        if (newest && !focused) setFresh(newest.id);
        else if (fresh && !list?.some((e) => e.id === fresh)) setFresh(null);
    }
    const freshReady = list?.some((e) => e.id === fresh && e.state !== "draft") ?? false;
    // The status bar gets its shade once cards pass under it. At the top it stays clear, because
    // the pull-to-refresh spinner draws there.
    const [scrolled, setScrolled] = useState(false);
    useEffect(() => {
        if (!freshReady || !focused || !content.current || !freshCard.current) return;
        freshCard.current.measureLayout(content.current, (_x, y) => {
            scroll.current?.scrollTo({
                y: Math.max(0, y - insets.top - FRESH_ROOM),
                animated: !still,
            });
            setFresh(null);
        });
    }, [freshReady, focused, insets.top, still]);

    const now = serverNow();
    const groups = list ? grouped(list, now) : [];

    const open = (event: Event) =>
        router.push(
            event.state === "draft"
                ? { pathname: "/new", params: { event: event.id } }
                : `/e/${event.code}`,
        );

    const remove = (event: Event) => {
        const draft = event.state === "draft";
        confirm(
            draft
                ? t("create.deleteDraftTitle")
                : t("manage.deleteTitle", { title: event.settings.title }),
            draft ? t("create.deleteDraftBody") : t("manage.deleteBody"),
            draft ? t("create.deleteDraft") : t("manage.delete"),
            () => {
                api.events
                    .delete(event.id, event.code)
                    .then(() => {
                        invalidateHostEvents();
                        showToast(t("home.deleted", { title: event.settings.title }));
                    })
                    .catch((error: unknown) => showToast(problem(asApiError(error).code)));
            },
        );
    };

    const actions = (event: Event): MenuAction[] => {
        if (event.state === "draft") {
            return [
                { label: t("create.deleteDraft"), run: () => remove(event), destructive: true },
            ];
        }
        const del = { label: t("home.menu.delete"), run: () => remove(event), destructive: true };
        const url = joinLink(event.code);
        const title = event.settings.title;
        return [
            { label: t("home.menu.showCode"), icon: icons.qr, run: () => setInviting(event) },
            {
                label: t("home.menu.shareLink"),
                icon: icons.share,
                run: () => {
                    shareLink(
                        title,
                        url,
                        t("create.invite.shareMessage", { title, url }),
                        t("invite.shareText", { title }),
                    ).catch(() => null);
                },
            },
            {
                label: t("home.menu.manage"),
                icon: icons.settings,
                run: () =>
                    router.push({
                        pathname: "/e/[code]",
                        params: { code: event.code, manage: "1" },
                    }),
            },
            del,
        ];
    };

    const showMenu = (event: Event) => {
        const items = actions(event);
        haptic("medium");
        if (Platform.OS === "ios") {
            ActionSheetIOS.showActionSheetWithOptions(
                {
                    title: event.settings.title,
                    options: [...items.map((i) => i.label), t("common.cancel")],
                    cancelButtonIndex: items.length,
                    destructiveButtonIndex: items.findIndex((i) => i.destructive),
                    userInterfaceStyle: "dark",
                },
                (index) => items[index]?.run(),
            );
            return;
        }
        // Android's alert holds three buttons at most and Back doesn't close it, so the menu is a
        // sheet there.
        setMenuFor(event);
    };

    return (
        <Animated.View style={styles.fill} {...(still ? {} : { entering: FadeIn.duration(200) })}>
            <Screen
                padded={false}
                footer={
                    list && list.length > 0 ? (
                        <Button
                            label={t("home.new")}
                            icon={icons.plus}
                            onPress={() => router.push("/new")}
                        />
                    ) : null
                }
            >
                <ScrollView
                    ref={scroll}
                    innerViewRef={content}
                    style={styles.fill}
                    contentContainerStyle={{ flexGrow: 1, paddingBottom: 16 }}
                    scrollEventThrottle={32}
                    onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 0)}
                    refreshControl={
                        <RefreshControl
                            refreshing={pulling}
                            onRefresh={() => {
                                setPulling(true);
                                events.reload();
                            }}
                            tintColor={color.ash}
                        />
                    }
                >
                    <Header onSettings={() => router.push("/settings")} />
                    {list && events.error ? (
                        <View style={{ paddingHorizontal: gutter, marginBottom: space.m }}>
                            <Notice>{t("home.refreshFailed")}</Notice>
                        </View>
                    ) : null}
                    {list === undefined ? (
                        events.error ? (
                            <View style={styles.empty}>
                                <Notice>{t("home.loadFailed")}</Notice>
                                <Button
                                    label={t("common.retry")}
                                    variant="dark"
                                    onPress={events.reload}
                                />
                            </View>
                        ) : (
                            <Placeholders />
                        )
                    ) : list.length === 0 ? (
                        <EmptyState onCreate={() => router.push("/new")} />
                    ) : (
                        <View style={{ gap: 12, paddingHorizontal: 12 }}>
                            <Text
                                variant="title"
                                accessibilityRole="header"
                                style={{ paddingHorizontal: 10 }}
                            >
                                {t("home.title")}
                            </Text>
                            {groups.map(({ group, events: inGroup }) => (
                                <View key={group} style={{ gap: 12 }}>
                                    <Text
                                        variant="small"
                                        tone="ash"
                                        weight="medium"
                                        accessibilityRole="header"
                                        style={styles.groupLabel}
                                    >
                                        {t(`home.group.${group}`)}
                                    </Text>
                                    {inGroup.map((event) => (
                                        <Animated.View
                                            key={event.id}
                                            {...(still ? {} : { entering: FadeIn.duration(150) })}
                                        >
                                            <View
                                                ref={event.id === fresh ? freshCard : null}
                                                collapsable={false}
                                            >
                                                <EventCard
                                                    event={event}
                                                    group={group}
                                                    now={now}
                                                    onPress={() => open(event)}
                                                    onLongPress={() => showMenu(event)}
                                                    actions={actions(event)}
                                                />
                                            </View>
                                        </Animated.View>
                                    ))}
                                </View>
                            ))}
                        </View>
                    )}
                    <View style={{ paddingHorizontal: 12, marginTop: space.xl }}>
                        <JoinedEvents
                            onOpen={(code) =>
                                router.push({ pathname: "/e/[code]", params: { code } })
                            }
                        />
                    </View>
                </ScrollView>
            </Screen>
            {scrolled ? (
                <View style={[styles.statusShade, { height: insets.top }]} pointerEvents="none" />
            ) : null}
            <Sheet visible={menuFor !== null} onClose={() => setMenuFor(null)}>
                {menuFor ? (
                    <>
                        <Text variant="heading" accessibilityRole="header">
                            {menuFor.settings.title}
                        </Text>
                        <RowGroup>
                            {actions(menuFor).map((action) => (
                                <Row
                                    key={action.label}
                                    label={action.label}
                                    {...(action.icon ? { icon: action.icon } : {})}
                                    destructive={action.destructive === true}
                                    onPress={() => {
                                        setMenuFor(null);
                                        action.run();
                                    }}
                                />
                            ))}
                        </RowGroup>
                    </>
                ) : null}
            </Sheet>
            {inviting ? (
                <InviteSheet
                    visible
                    onClose={() => setInviting(null)}
                    code={inviting.code}
                    title={inviting.settings.title}
                />
            ) : null}
            <NameSheet
                visible={naming && settled}
                initial={session.host.name}
                onClose={() => setNaming(false)}
            />
        </Animated.View>
    );
}

function Header({ onSettings }: { onSettings: () => void }) {
    const insets = useSafeAreaInsets();
    return (
        <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
            <Wordmark size={29} />
            <IconButton
                icon={icons.settings}
                onPress={onSettings}
                accessibilityLabel={t("home.settings")}
            />
        </View>
    );
}

function Placeholders() {
    return (
        <View style={{ gap: 12, paddingHorizontal: 12 }} aria-hidden>
            <View style={[styles.card, styles.placeholder]} />
            <View style={[styles.card, styles.placeholder]} />
        </View>
    );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
    return (
        <View style={styles.empty}>
            <Mark size={56} />
            <Text variant="title" align="center" style={{ marginTop: 24 }}>
                {t("home.empty.title")}
            </Text>
            <Text variant="small" tone="ash" align="center" style={{ marginTop: 10 }}>
                {t("home.empty.body")}
            </Text>
            <Button
                label={t("home.empty.cta")}
                icon={icons.plus}
                onPress={onCreate}
                style={{ alignSelf: "stretch", marginTop: 28 }}
            />
        </View>
    );
}

interface MenuAction {
    label: string;
    icon?: PhosphorIcon;
    run: () => void;
    destructive?: boolean;
}

interface EventCardProps {
    event: Event;
    group: Group;
    now: Date;
    onPress: () => void;
    onLongPress: () => void;
    actions: readonly MenuAction[];
}

function EventCard({ event, group, now, onPress, onLongPress, actions }: EventCardProps) {
    const live = group === "live";
    const line = cardLine(event, group, now);
    const chip = chipLabel(event, group);
    return (
        <Pressable
            onPress={onPress}
            onLongPress={onLongPress}
            accessibilityRole="button"
            accessibilityLabel={`${event.settings.title}, ${chip}. ${line}`}
            accessibilityActions={actions.map((a) => ({ name: a.label, label: a.label }))}
            onAccessibilityAction={(e) => {
                actions.find((a) => a.label === e.nativeEvent.actionName)?.run();
            }}
            style={({ pressed }) => [styles.card, { opacity: pressed ? 0.85 : 1 }]}
        >
            {event.coverUrl ? (
                <Image
                    source={event.coverUrl}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                    transition={200}
                />
            ) : null}
            <View style={styles.chip}>
                {live ? <View style={styles.liveDot} /> : null}
                <Text variant="caption" weight="semibold">
                    {chip}
                </Text>
            </View>
            {/* Between the chip and the text, so a title that wraps at large sizes pushes it up
                rather than covering it. */}
            {event.coverUrl ? null : (
                <View style={styles.cardBlank}>
                    <Icon
                        icon={occasionIcons[event.settings.occasion]}
                        size={56}
                        weight="duotone"
                        color={color.faint}
                    />
                </View>
            )}
            {/* The shade belongs to the text, so it grows with it at large text sizes. It sits
                outside the padding, which would otherwise shrink the scrim's drawing. */}
            <View>
                <Scrim stops={CARD_SHADE} />
                <View style={styles.cardText}>
                    <Text variant="heading">{event.settings.title}</Text>
                    <Text variant="small" tone="soft" style={{ marginTop: 4 }}>
                        {line}
                    </Text>
                </View>
            </View>
        </Pressable>
    );
}

function PendingWatch({
    code,
    onCount,
}: {
    code: string;
    onCount: (code: string, pending: number) => void;
}) {
    const { pending } = useShots(code);
    useEffect(() => {
        onCount(code, pending);
    }, [code, pending, onCount]);
    return null;
}

function useNotificationsAllowed(): boolean | null {
    const [allowed, setAllowed] = useState<boolean | null>(null);
    const read = useCallback(() => {
        if (Platform.OS === "web") return;
        Notifications.getPermissionsAsync()
            .then((p) => setAllowed(p.granted))
            .catch(() => null);
    }, []);
    useFocusEffect(read);
    useOnForeground(read);
    return allowed;
}

export function SettingsScreen() {
    if (Platform.OS === "web") return <HostAppNote />;
    return <Settings />;
}

function Settings() {
    const router = useRouter();
    const session = useSession();
    const remove = useAction(api.me.delete);
    const signOut = useAction(api.auth.signOut);
    const [naming, setNaming] = useState(false);
    const [pendingByCode, setPendingByCode] = useState<Record<string, number>>({});
    const notifications = useNotificationsAllowed();
    const events = useHostEvents();
    const list = events.data;
    const codes = (list ?? []).map((e) => e.code);

    const onCount = useCallback((code: string, pending: number) => {
        setPendingByCode((prev) => (prev[code] === pending ? prev : { ...prev, [code]: pending }));
    }, []);

    const leave = () => {
        if (router.canGoBack()) router.back();
        else router.replace("/");
    };

    const confirmDelete = () => {
        confirm(
            t("settings.deleteTitle"),
            !list
                ? t("settings.deleteBody")
                : list.length === 0
                  ? t("settings.deleteBodyEmpty")
                  : t("settings.deleteBodyEvents", { count: list.length }),
            t("settings.deleteConfirm"),
            () => {
                remove
                    .run()
                    .then((done) => {
                        if (done !== undefined) leave();
                    })
                    .catch(showFailure);
            },
        );
    };

    const runSignOut = async () => {
        for (const code of codes) {
            storage.remove(`reminder:${code}`);
            await Notifications.cancelScheduledNotificationAsync(`reveal-${code}`).catch(
                () => null,
            );
        }
        await signOut.run();
        leave();
    };

    const askSignOut = () => {
        const waiting = codes.reduce((sum, code) => sum + (pendingByCode[code] ?? 0), 0);
        const buying = session ? hasPendingClaims(session.host.id) : false;
        const run = () => {
            runSignOut().catch(() => null);
        };
        if (waiting > 0) {
            confirm(
                t("settings.signOutTitle"),
                t("settings.signOutWaiting", { count: waiting }),
                t("settings.signOut"),
                run,
            );
        } else if (buying) {
            confirm(
                t("settings.signOutTitle"),
                t("settings.signOutPurchase"),
                t("settings.signOut"),
                run,
            );
        } else {
            run();
        }
    };

    const openNotifications = async () => {
        const permission = await Notifications.getPermissionsAsync();
        if (!permission.granted && permission.canAskAgain && permission.status === "undetermined") {
            await Notifications.requestPermissionsAsync();
            return;
        }
        await Linking.openSettings();
    };

    return (
        <Screen scroll {...(Platform.OS === "ios" ? { style: { paddingTop: 24 } } : {})}>
            {codes.map((code) => (
                <PendingWatch key={code} code={code} onCount={onCount} />
            ))}
            <View style={styles.settingsTop}>
                <Text variant="title" accessibilityRole="header">
                    {t("settings.title")}
                </Text>
                <IconButton
                    icon={icons.close}
                    onPress={leave}
                    accessibilityLabel={t("common.close")}
                />
            </View>
            {session ? (
                <Text variant="small" tone="ash" style={{ marginTop: 8 }}>
                    {t("settings.signedIn", { email: session.host.email })}
                </Text>
            ) : null}

            {session ? (
                <View style={styles.groupGap}>
                    <RowGroup>
                        <Row
                            label={t("settings.name")}
                            value={session.host.name}
                            onPress={() => setNaming(true)}
                        />
                        <Row
                            label={t("settings.notifications")}
                            {...(notifications === null
                                ? {}
                                : {
                                      value: notifications
                                          ? t("settings.notificationsOn")
                                          : t("settings.notificationsOff"),
                                  })}
                            onPress={() => {
                                openNotifications().catch(() => null);
                            }}
                        />
                    </RowGroup>
                </View>
            ) : null}

            <View style={styles.groupGap}>
                <RowGroup>
                    <Row
                        label={t("settings.support")}
                        onPress={() => openLink(siteLink("support"))}
                    />
                    <Row
                        label={t("settings.privacy")}
                        onPress={() => openLink(siteLink("privacy"))}
                    />
                    <Row label={t("settings.terms")} onPress={() => openLink(siteLink("terms"))} />
                </RowGroup>
            </View>

            {session ? (
                <View style={styles.groupGap}>
                    <RowGroup>
                        <Row
                            label={t("settings.signOut")}
                            icon={icons.signOut}
                            disabled={signOut.busy}
                            onPress={askSignOut}
                        />
                        <Row
                            label={t("settings.delete")}
                            destructive
                            disabled={remove.busy}
                            onPress={confirmDelete}
                        />
                    </RowGroup>
                </View>
            ) : null}
            {remove.error ? <Notice>{t("settings.deleteFailed")}</Notice> : null}

            <View style={{ flex: 1 }} />
            <Text variant="caption" tone="ash" align="center" style={{ marginTop: 32 }}>
                {t("settings.version", { version: Constants.expoConfig?.version ?? "" })}
            </Text>
            {session ? (
                <NameSheet
                    visible={naming}
                    initial={session.host.name}
                    onClose={() => setNaming(false)}
                />
            ) : null}
        </Screen>
    );
}

const APP_STORE_URL = process.env.EXPO_PUBLIC_APP_STORE_URL || `${SITE_URL}/support/#get-the-app`;
const PLAY_STORE_URL = process.env.EXPO_PUBLIC_PLAY_STORE_URL || `${SITE_URL}/support/#get-the-app`;

function GuestHome() {
    const router = useRouter();
    return (
        <Screen scroll>
            <View style={styles.note}>
                <Wordmark size={34} />
                <View style={{ alignSelf: "stretch", marginTop: space.xxl }}>
                    <JoinedEvents
                        onOpen={(code) => router.push({ pathname: "/e/[code]", params: { code } })}
                    />
                </View>
                <Text
                    variant="title"
                    align="center"
                    accessibilityRole="header"
                    style={{ marginTop: space.xxl }}
                >
                    {t("code.title")}
                </Text>
                <Text variant="small" tone="ash" align="center" style={{ marginTop: space.s }}>
                    {t("code.body")}
                </Text>
                <View style={{ alignSelf: "stretch", marginTop: space.l }}>
                    <CodeEntry
                        onSubmit={(code) =>
                            router.push({ pathname: "/j/[code]", params: { code } })
                        }
                    />
                </View>
                <Text variant="small" tone="ash" align="center" style={{ marginTop: space.xxl }}>
                    {t("web.homeBody")}
                </Text>
                <Pressable
                    onPress={() => openLink(SITE_URL)}
                    accessibilityRole="link"
                    hitSlop={8}
                    style={{ marginTop: space.l }}
                >
                    <Text variant="small" weight="medium">
                        {t("web.siteLink")}
                    </Text>
                </Pressable>
            </View>
        </Screen>
    );
}

export function HostAppNote() {
    return (
        <Screen>
            <View style={[styles.note, { flex: 1, justifyContent: "center" }]}>
                <Wordmark size={34} />
                <Text variant="title" align="center" style={{ marginTop: 32 }}>
                    {t("web.hostTitle")}
                </Text>
                <Text variant="small" tone="ash" align="center" style={{ marginTop: 12 }}>
                    {t("web.hostBody")}
                </Text>
                <View style={{ gap: 10, marginTop: 28, alignSelf: "stretch" }}>
                    <Button label={t("web.appStore")} onPress={() => openLink(APP_STORE_URL)} />
                    <Button
                        label={t("web.playStore")}
                        variant="dark"
                        onPress={() => openLink(PLAY_STORE_URL)}
                    />
                </View>
            </View>
        </Screen>
    );
}

function openLink(url: string): void {
    if (Platform.OS === "web") {
        Linking.openURL(url).catch(() => null);
        return;
    }
    WebBrowser.openBrowserAsync(url, { controlsColor: color.paper }).catch(() => null);
}

const styles = StyleSheet.create({
    fill: { flex: 1, backgroundColor: color.night },
    fill0: { flex: 1 },
    welcomePhoto: { position: "absolute", left: 0, right: 0, top: 0, height: "62%" },
    welcomeBody: { flexGrow: 1, justifyContent: "flex-end", paddingHorizontal: gutter },
    welcomeText: { paddingTop: space.l },
    welcomeFade: { position: "absolute", left: -gutter, right: -gutter, top: -160, height: 160 },
    welcomeShade: {
        position: "absolute",
        left: -gutter,
        right: -gutter,
        top: 0,
        bottom: 0,
        backgroundColor: WELCOME_SHADE,
    },
    legalLink: { color: color.paper, textDecorationLine: "underline" },
    codeInput: { textAlign: "center", fontSize: 28, letterSpacing: 8 },
    sheetLinks: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 4 },
    header: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: gutter,
        paddingBottom: 18,
    },
    groupLabel: { paddingHorizontal: 10, marginTop: space.s },
    empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: gutter },
    card: {
        minHeight: 240,
        borderRadius: radius.card,
        overflow: "hidden",
        backgroundColor: color.surface,
        justifyContent: "space-between",
    },
    placeholder: { opacity: 0.6 },
    cardBlank: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
    cardText: { padding: 18, paddingTop: 48 },
    statusShade: { position: "absolute", top: 0, left: 0, right: 0, backgroundColor: color.night },
    chip: {
        alignSelf: "flex-start",
        margin: 14,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingVertical: 5,
        paddingHorizontal: 10,
        borderRadius: 10,
        backgroundColor: color.glass,
    },
    liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.candle },
    settingsTop: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
    },
    groupGap: { marginTop: 26 },
    note: {
        alignItems: "center",
        maxWidth: 440,
        width: "100%",
        alignSelf: "center",
    },
});

function showFailure(error: unknown) {
    showToast(problem(asApiError(error).code));
}

declare const require: MetroAsset;

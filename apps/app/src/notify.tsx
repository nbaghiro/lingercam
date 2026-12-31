import { normalizeJoinCode, type Event } from "@linger/core/events";
import { z } from "zod";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { Linking, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import {
    api,
    asApiError,
    cached,
    calendarLink,
    currentHostId,
    invalidate,
    PUSH_KEY,
    storage,
    useOnForeground,
    useSession,
    type EventSummary,
} from "@/api";
import { formatNudge, problem, t } from "@/copy";
import { Button, Input, Text, color, grid, haptic, radius, space } from "@/ui";

export type ReminderEvent = Pick<
    EventSummary,
    "code" | "title" | "revealsAt" | "revealMode" | "timeZone"
> & { viewer?: Pick<EventSummary["viewer"], "role"> };

const reminderId = (code: string) => `reveal-${code}`;
const reminderKey = (code: string) => `reminder:${code}`;
const answeredKey = (code: string) => `notifyAnswered:${code}`;
const emailKey = (code: string) => `emailAnswered:${code}`;
const HOME_HINT_KEY = "homeScreenHint";
const ON_TIME_KEY = "onTimeAnswered";

// Safari clears a site's storage after 7 days without a visit, and the guest's place with it.
const FAR_REVEAL_MS = 3 * 86_400_000;

export function farReveal(event: ReminderEvent, now: Date): boolean {
    return (
        event.revealMode !== "right-away" &&
        Date.parse(event.revealsAt) - now.getTime() > FAR_REVEAL_MS
    );
}

export function hostReminder(event: Event): ReminderEvent {
    const { title, revealMode, timeZone } = event.settings;
    return {
        code: event.code,
        title,
        revealsAt: event.revealsAt,
        revealMode,
        timeZone,
        viewer: { role: "host" },
    };
}

let focused: string | null = null;
const mounted = new Map<string, number>();
const nudges = new Map<string, Set<() => void>>();

function nudge(code: string): void {
    for (const run of nudges.get(code) ?? []) run();
}

export function useEventOnScreen(code: string, onNews: () => void): void {
    const run = useEffectEvent(onNews);
    useEffect(() => {
        mounted.set(code, (mounted.get(code) ?? 0) + 1);
        const set = nudges.get(code) ?? new Set<() => void>();
        nudges.set(code, set);
        const listener = () => run();
        set.add(listener);
        return () => {
            set.delete(listener);
            const left = (mounted.get(code) ?? 1) - 1;
            if (left > 0) mounted.set(code, left);
            else mounted.delete(code);
        };
    }, [code]);
    useFocusEffect(
        useCallback(() => {
            focused = code;
            return () => {
                if (focused === code) focused = null;
            };
        }, [code]),
    );
}

function codeOf(data: Record<string, unknown> | undefined): string | null {
    const raw = data?.code;
    if (typeof raw === "string") return normalizeJoinCode(raw);
    const url = data?.url;
    if (typeof url === "string" && url.startsWith("/e/")) {
        return normalizeJoinCode(url.slice(3).split(/[/?#]/)[0] ?? "");
    }
    return null;
}

function isSilent(data: Record<string, unknown> | undefined): boolean {
    return data?.type === "reveal-changed" || data?.type === "deleted";
}

if (Platform.OS !== "web") {
    Notifications.setNotificationHandler({
        handleNotification: async (notification) => {
            const data = notification.request.content.data;
            const code = codeOf(data);
            const show = !isSilent(data) && (code === null || code !== focused);
            return {
                shouldShowBanner: show,
                shouldShowList: show,
                shouldPlaySound: show,
                shouldSetBadge: false,
            };
        },
    });

    Notifications.addNotificationReceivedListener((notification) => {
        const data = notification.request.content.data;
        const code = codeOf(data);
        if (!code) return;
        invalidate(`summary:${code}`);
        if (data?.type === "deleted") {
            cancelReminder(code).catch(() => null);
        } else if (data?.type === "reveal-changed" && typeof data.revealsAt === "string") {
            const known = cached<EventSummary>(`summary:${code}`);
            if (known) remindAtReveal({ ...known, revealsAt: data.revealsAt }).catch(() => null);
            else cancelReminder(code).catch(() => null);
        }
        nudge(code);
    });
}

let registration: { owner: string; done: Promise<boolean> } | null = null;

function registerPush(): Promise<boolean> {
    const owner = currentHostId() ?? "";
    if (registration?.owner !== owner) {
        const done = sendPushToken(owner).catch(() => {
            if (registration?.done === done) registration = null;
            // Offline, a phone the server could reach last time still gets its pushes.
            return storage.getString(PUSH_KEY)?.endsWith(`|${owner}`) ?? false;
        });
        registration = { owner, done };
    }
    return registration.done;
}

async function sendPushToken(host: string): Promise<boolean> {
    const projectId: unknown =
        Constants.easConfig?.projectId ??
        z
            .object({ eas: z.object({ projectId: z.string() }) })
            .safeParse(Constants.expoConfig?.extra).data?.eas.projectId;
    if (typeof projectId !== "string") return false;
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    if ((currentHostId() ?? "") !== host) return false;
    const owner = `${data}|${host}`;
    // Sent on every launch, since the server drops a token Expo once called dead.
    const { sends } = await api.push(data);
    if ((currentHostId() ?? "") !== host) return false;
    if (!sends) {
        storage.remove(PUSH_KEY);
        return false;
    }
    storage.set(PUSH_KEY, owner);
    for (const code of await scheduledCodes()) {
        if ((currentHostId() ?? "") !== host) return false;
        await cancelReminder(code);
    }
    return true;
}

async function scheduledCodes(): Promise<string[]> {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    return scheduled
        .map((n) => n.identifier)
        .filter((id) => id.startsWith(reminderId("")))
        .map((id) => id.slice(reminderId("").length));
}

/** Android delivers a reminder up to an hour late unless the person allows exact alarms. */
async function onTime(): Promise<boolean> {
    if (Platform.OS !== "android") return true;
    return (await Notifications.getExactAlarmPermissionsAsync()).granted;
}

export async function cancelReminder(code: string): Promise<void> {
    storage.remove(reminderKey(code));
    await Notifications.cancelScheduledNotificationAsync(reminderId(code));
}

export async function remindAtReveal(event: ReminderEvent): Promise<void> {
    if (Platform.OS === "web") return;
    const host = currentHostId();
    const permission = await Notifications.getPermissionsAsync();
    if (!permission.granted || host !== currentHostId()) return;
    const pushed = await registerPush().catch(() => false);
    if (host !== currentHostId()) return;
    const at = Date.parse(event.revealsAt);
    if (pushed || event.revealMode === "right-away" || at <= Date.now()) {
        await cancelReminder(event.code).catch(() => null);
        return;
    }
    const key = `${event.revealsAt}|${(await onTime()) ? "exact" : "about"}|${event.title}|${event.viewer?.role === "host" ? host : ""}`;
    if (storage.getString(reminderKey(event.code)) === key) return;
    await Notifications.cancelScheduledNotificationAsync(reminderId(event.code)).catch(() => null);
    if (host !== currentHostId()) return;
    storage.remove(reminderKey(event.code));
    await Notifications.scheduleNotificationAsync({
        identifier: reminderId(event.code),
        content: {
            body: t("notify.revealLocal", { title: event.title }),
            data: {
                type: "revealed",
                url: `/e/${event.code}`,
                code: event.code,
                hosted: event.viewer?.role === "host",
            },
        },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(at) },
    });
    if (event.viewer?.role === "host" && host !== currentHostId()) {
        await cancelReminder(event.code);
        return;
    }
    storage.set(reminderKey(event.code), key);
}

/** The next person to sign in on this phone shouldn't hear about the last one's events. */
export async function cancelHostReminders(): Promise<void> {
    for (const { content } of await Notifications.getAllScheduledNotificationsAsync()) {
        const code = codeOf(content.data);
        if (code && content.data?.hosted === true) await cancelReminder(code);
    }
}

const opened = new Set<string>();

export function handleNotificationOpen(response: Notifications.NotificationResponse | null): void {
    if (!response) return;
    const { request, date } = response.notification;
    // A reveal's reminder and its push share an id, so the time tells one banner from the next.
    const banner = `${request.identifier}|${date}`;
    if (opened.has(banner)) return;
    opened.add(banner);
    Notifications.clearLastNotificationResponse();
    const code = codeOf(request.content.data);
    if (!code) return;
    invalidate(`summary:${code}`);
    const href = { pathname: "/e/[code]", params: { code } } as const;
    if (focused === code) nudge(code);
    else if (mounted.has(code)) router.dismissTo(href);
    else router.push(href);
}

/** Ties the push token and the reminders to whoever is signed in now. */
export async function followAccount(): Promise<void> {
    if (currentHostId() === null) {
        // Signing out unties the token on the server, so the next sign-in has to send it again.
        registration = null;
        await cancelHostReminders();
    } else if ((await Notifications.getPermissionsAsync()).granted) {
        await registerPush();
    }
    await resyncReminders();
}

/** Runs at launch, once the stored session is read, and whenever someone signs in or out. */
export function useAccountReminders(): void {
    const session = useSession();
    const loaded = session !== undefined;
    const hostId = session?.host.id;
    useEffect(() => {
        if (loaded && Platform.OS !== "web") followAccount().catch(() => null);
    }, [loaded, hostId]);
    useOnForeground(() => {
        if (loaded && Platform.OS !== "web") {
            registration = null;
            followAccount().catch(() => null);
        }
    });
}

export function useNotificationTaps(ready: boolean): void {
    useEffect(() => {
        if (!ready || Platform.OS === "web") return;
        handleNotificationOpen(Notifications.getLastNotificationResponse());
        const subscription =
            Notifications.addNotificationResponseReceivedListener(handleNotificationOpen);
        return () => subscription.remove();
    }, [ready]);
}

export async function resyncReminders(): Promise<void> {
    if (Platform.OS === "web") return;
    const host = currentHostId();
    const permission = await Notifications.getPermissionsAsync();
    if (!permission.granted || host !== currentHostId()) return;
    const codes = new Set(await scheduledCodes());
    const joined: ReminderEvent[] = await api.guest.joined().catch(() => []);
    const hosted = currentHostId() ? await api.events.list().catch(() => []) : [];
    if (host !== currentHostId()) return;
    const own = hosted.filter((event) => event.state !== "draft").map(hostReminder);
    for (const event of [...joined, ...own]) {
        if (host !== currentHostId()) return;
        codes.delete(event.code);
        await remindAtReveal(event).catch(() => null);
    }
    for (const code of codes) {
        try {
            const summary = await api.guest.summary(code);
            if (host !== currentHostId()) return;
            if (summary.viewer.role === "none") await cancelReminder(code);
            else await remindAtReveal(summary);
        } catch (error) {
            if (asApiError(error).code === "not-found") {
                await cancelReminder(code).catch(() => null);
            }
        }
    }
}

type Permission = "unknown" | "granted" | "late" | "ask" | "off";

async function readPermission(): Promise<Permission> {
    const permission = await Notifications.getPermissionsAsync();
    if (permission.granted) {
        if (storage.getBoolean(ON_TIME_KEY) || (await onTime())) return "granted";
        return (await registerPush()) ? "granted" : "late";
    }
    return permission.canAskAgain ? "ask" : "off";
}

export interface NotifyCardProps {
    event: ReminderEvent;
    audience: "host" | "guest";
    style?: StyleProp<ViewStyle>;
}

export function NotifyCard({ event, audience, style }: NotifyCardProps) {
    const [permission, setPermission] = useState<Permission>("unknown");
    const [answered, setAnswered] = useState(
        () => storage.getBoolean(answeredKey(event.code)) ?? false,
    );

    const [openedAt] = useState(() => Date.now());
    const recheck = () => {
        readPermission()
            .then((next) => {
                setPermission(next);
                if (next === "granted" || next === "late") remindAtReveal(event).catch(() => null);
            })
            .catch(() => null);
    };
    const check = useEffectEvent(recheck);
    useEffect(() => {
        if (Platform.OS !== "web") check();
    }, [event.code]);
    useOnForeground(() => {
        if (Platform.OS !== "web") recheck();
    });

    const answer = () => {
        storage.set(answeredKey(event.code), true);
        setAnswered(true);
    };

    const future = Date.parse(event.revealsAt) > openedAt && event.revealMode !== "right-away";
    if (Platform.OS === "web" || answered || !future) return null;
    if (permission === "unknown" || permission === "granted") return null;

    const turnOn = async () => {
        const result = await Notifications.requestPermissionsAsync();
        const next = await readPermission();
        if (!result.granted) {
            // The card stays, and once the system won't ask again it points to Settings.
            setPermission(next);
            return;
        }
        haptic("success");
        if (next !== "late") answer();
        setPermission(next);
        await remindAtReveal(event);
    };

    const beOnTime = async () => {
        storage.set(ON_TIME_KEY, true);
        await Notifications.requestExactAlarmPermissionsAsync();
        answer();
        await resyncReminders();
    };

    const lines = {
        off: () => t("notify.off"),
        late: () => t("notify.late"),
        ask: () =>
            audience === "host"
                ? t("notify.hostCard")
                : t("notify.guestCard", {
                      when: formatNudge(new Date(openedAt), new Date(event.revealsAt)),
                  }),
    };

    return (
        <View style={[styles.card, style]}>
            <Text variant="small">{lines[permission]()}</Text>
            <View style={styles.buttons}>
                <Button
                    label={permission === "ask" ? t("common.turnOn") : t("common.openSettings")}
                    size="compact"
                    style={styles.button}
                    onPress={() => {
                        if (permission === "off") {
                            answer();
                            Linking.openSettings().catch(() => null);
                        } else if (permission === "late") {
                            beOnTime().catch(() => null);
                        } else {
                            turnOn().catch(() => null);
                        }
                    }}
                />
                <Button
                    label={t("common.notNow")}
                    variant="dark"
                    size="compact"
                    style={styles.button}
                    onPress={() => {
                        if (permission === "late") storage.set(ON_TIME_KEY, true);
                        answer();
                    }}
                />
            </View>
        </View>
    );
}

function isIosSafari(): boolean {
    if (Platform.OS !== "web" || typeof navigator === "undefined") return false;
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua);
    const safari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
    const installed =
        ("standalone" in navigator && navigator.standalone === true) ||
        (typeof window !== "undefined" &&
            window.matchMedia?.("(display-mode: standalone)").matches === true);
    return ios && safari && !installed;
}

export interface EmailCardProps {
    event: ReminderEvent & Pick<EventSummary, "viewer">;
    /** The reveal is far enough off that the browser may have forgotten this guest by then. */
    far: boolean;
}

export function EmailCard({ event, far }: EmailCardProps) {
    const [notNow, setNotNow] = useState(
        () => Platform.OS === "web" && (storage.getBoolean(emailKey(event.code)) ?? false),
    );
    const answered = notNow || event.viewer.hasEmail === true;
    const [openedAt] = useState(() => Date.now());
    const [email, setEmail] = useState("");
    const [saved, setSaved] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [hint] = useState(
        () => isIosSafari() && !(storage.getBoolean(HOME_HINT_KEY) ?? false) && answered,
    );
    useEffect(() => {
        if (hint) storage.set(HOME_HINT_KEY, true);
    }, [hint]);

    if (Platform.OS !== "web") return null;
    const future = Date.parse(event.revealsAt) > openedAt;

    const answer = () => {
        storage.set(emailKey(event.code), true);
        setNotNow(true);
    };

    if (hint) {
        return (
            <Text variant="caption" tone="ash" align="center" style={styles.hint}>
                {t("notify.homeScreen")}
            </Text>
        );
    }
    if (saved) {
        return (
            <View style={styles.card}>
                <Text variant="small" accessibilityRole="alert" accessibilityLiveRegion="polite">
                    {t("notify.emailSaved")}
                </Text>
            </View>
        );
    }
    if (answered || !future) return null;

    const send = async () => {
        const address = email.trim();
        if (!address.includes("@")) return;
        setBusy(true);
        setError(null);
        try {
            await api.guest.email(event.code, address);
            answer();
            setSaved(true);
        } catch (failure) {
            setError(problem(asApiError(failure).code));
        } finally {
            setBusy(false);
        }
    };

    return (
        <View style={styles.card}>
            <Text variant="name">{t("notify.webTitle")}</Text>
            {far ? (
                <Text variant="small" tone="ash">
                    {t("notify.webFar")}
                </Text>
            ) : null}
            <Input
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                placeholder={t("notify.emailPlaceholder")}
                accessibilityLabel={t("notify.emailMe")}
                keyboardType="email-address"
                autoCapitalize="none"
                autoComplete="email"
                inputMode="email"
                onSubmitEditing={() => {
                    send().catch(() => null);
                }}
            />
            {error ? (
                <Text variant="caption" tone="ash" accessibilityRole="alert">
                    {error}
                </Text>
            ) : null}
            <View style={styles.buttons}>
                <Button
                    label={t("notify.emailMe")}
                    size="compact"
                    style={styles.button}
                    loading={busy}
                    disabled={!email.includes("@")}
                    onPress={() => {
                        send().catch(() => null);
                    }}
                />
                <Button
                    label={t("notify.calendar")}
                    variant="dark"
                    size="compact"
                    style={styles.button}
                    onPress={() => {
                        Linking.openURL(calendarLink(event.code)).catch(() => null);
                    }}
                />
            </View>
            <Button label={t("common.notNow")} variant="glass" size="compact" onPress={answer} />
        </View>
    );
}

const styles = StyleSheet.create({
    card: {
        marginHorizontal: grid.side,
        marginBottom: space.m,
        padding: space.l,
        gap: space.m,
        borderRadius: radius.row,
        backgroundColor: color.surface,
    },
    buttons: { flexDirection: "row", gap: space.s },
    button: { flex: 1 },
    input: { backgroundColor: color.raised },
    hint: { paddingHorizontal: space.xl, marginBottom: space.m },
});

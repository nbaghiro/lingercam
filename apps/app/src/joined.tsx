import { JOIN_ALPHABET, JOIN_CODE_LENGTH, normalizeJoinCode } from "@linger/core/events";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import {
    Platform,
    Pressable,
    StyleSheet,
    TextInput,
    View,
    type StyleProp,
    type TextInputInstance,
    type ViewStyle,
} from "react-native";

import { api, useLoad, type EventSummary } from "@/api";
import { formatWhen, revealWhen, t } from "@/copy";
import { grouped, type Group } from "@/groups";
import { useOnReconnect } from "@/network";
import { useEventClock } from "@/shutter";
import { Button, Icon, Mark, Text, color, haptic, icons, radius, space } from "@/ui";

export interface JoinedEventsProps {
    onOpen?: (code: string) => void;
    /** Codes already in the host's own list: a copy kept from before signing in can hold them. */
    except?: readonly string[];
    style?: StyleProp<ViewStyle>;
}

function statusLine(event: EventSummary, group: Group, now: Date): string {
    switch (group) {
        case "drafts":
            return t("joined.draft");
        case "live":
            return t("joined.open");
        case "upcoming":
            return t("joined.before", { when: formatWhen(now, new Date(event.startsAt)) });
        case "waiting":
            return t("joined.waiting", { when: revealWhen(now, new Date(event.revealsAt)) });
        case "revealed":
        case "past":
            return t("joined.ready");
    }
}

export function JoinedEvents({ onOpen, except = [], style }: JoinedEventsProps) {
    const router = useRouter();
    const joined = useLoad("joined", () => api.guest.joined());
    useOnReconnect(joined.reload);
    const events = (joined.data ?? []).filter((event) => !except.includes(event.code));
    const now = useEventClock(
        events.flatMap((event) =>
            [event.startsAt, event.endsAt, event.revealsAt].map((at) => Date.parse(at)),
        ),
    );
    if (events.length === 0) return null;

    const open = (code: string) => {
        if (onOpen) onOpen(code);
        else router.push({ pathname: "/e/[code]", params: { code } });
    };

    return (
        <View style={[styles.list, style]}>
            <Text variant="caption" tone="ash" accessibilityRole="header" style={styles.heading}>
                {t("joined.title")}
            </Text>
            {grouped(events, (event) => event, now).map(({ group, events: inGroup }) => (
                <View key={group} style={styles.list}>
                    <Text
                        variant="small"
                        tone="ash"
                        weight="medium"
                        accessibilityRole="header"
                        style={styles.group}
                    >
                        {t(`home.group.${group}`)}
                    </Text>
                    {inGroup.map((event) => {
                        const line = statusLine(event, group, now);
                        return (
                            <Pressable
                                key={event.code}
                                onPress={() => open(event.code)}
                                accessibilityRole="button"
                                accessibilityLabel={`${event.title}. ${line}`}
                                style={({ pressed }) => [
                                    styles.row,
                                    pressed ? { opacity: 0.8 } : null,
                                ]}
                            >
                                <View style={styles.thumb}>
                                    {event.coverUrl ? (
                                        <Image
                                            source={event.coverUrl}
                                            style={StyleSheet.absoluteFill}
                                            contentFit="cover"
                                        />
                                    ) : (
                                        <Mark size={22} tint={color.faint} />
                                    )}
                                </View>
                                <View style={styles.rowText}>
                                    <Text variant="name" numberOfLines={2}>
                                        {event.title}
                                    </Text>
                                    <Text
                                        variant="small"
                                        tone={group === "live" ? "candle" : "ash"}
                                        numberOfLines={2}
                                    >
                                        {line}
                                    </Text>
                                </View>
                                <Icon icon={icons.chevron} size={16} color={color.ash} />
                            </Pressable>
                        );
                    })}
                </View>
            ))}
        </View>
    );
}

export interface CodeEntryProps {
    initialCode?: string;
    onSubmit: (code: string) => void;
}

export function cleanCode(input: string): string {
    const text = input.includes("/") ? (input.trim().split("/").pop() ?? "") : input;
    let out = "";
    for (const ch of text.toUpperCase()) {
        if (JOIN_ALPHABET.includes(ch)) out += ch;
        if (out.length === JOIN_CODE_LENGTH) break;
    }
    return out;
}

export function CodeEntry({ initialCode, onSubmit }: CodeEntryProps) {
    const input = useRef<TextInputInstance>(null);
    const [value, setValue] = useState(() => cleanCode(initialCode ?? ""));
    const [focused, setFocused] = useState(false);
    const complete = normalizeJoinCode(value);

    const change = (text: string) => {
        const next = cleanCode(text);
        if (next.length > value.length) haptic("selection");
        setValue(next);
        const code = normalizeJoinCode(next);
        if (code && next !== value) onSubmit(code);
    };

    return (
        <View style={styles.entry}>
            <Pressable onPress={() => input.current?.focus()} style={styles.boxes}>
                {Array.from({ length: JOIN_CODE_LENGTH }, (_, index) => {
                    const ch = value[index] ?? "";
                    const caret = focused && index === Math.min(value.length, JOIN_CODE_LENGTH - 1);
                    return (
                        <View
                            key={index}
                            style={[styles.box, caret ? styles.boxActive : null]}
                            importantForAccessibility="no-hide-descendants"
                            accessibilityElementsHidden
                        >
                            <Text serif style={styles.char}>
                                {ch}
                            </Text>
                        </View>
                    );
                })}
                <TextInput
                    ref={input}
                    value={value}
                    onChangeText={change}
                    onFocus={() => setFocused(true)}
                    onBlur={() => setFocused(false)}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={64}
                    returnKeyType="go"
                    onSubmitEditing={() => {
                        if (complete) onSubmit(complete);
                    }}
                    accessibilityLabel={t("code.label")}
                    // Android offers Paste on a long press only while the cursor is on.
                    caretHidden={Platform.OS !== "android"}
                    cursorColor="transparent"
                    selectionColor="transparent"
                    style={styles.hidden}
                />
            </Pressable>
            <Button
                label={t("code.join")}
                disabled={complete === null}
                onPress={() => {
                    if (complete) onSubmit(complete);
                }}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    list: { gap: space.s },
    heading: { textTransform: "uppercase", letterSpacing: 0.6, marginBottom: space.xs },
    group: { marginTop: space.xs },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: space.m,
        padding: space.m,
        borderRadius: radius.row,
        backgroundColor: color.surface,
    },
    thumb: {
        width: 48,
        height: 48,
        borderRadius: radius.s,
        overflow: "hidden",
        backgroundColor: color.raised,
        alignItems: "center",
        justifyContent: "center",
    },
    rowText: { flex: 1, minWidth: 0, gap: space.xxs },
    entry: { gap: 14 },
    boxes: { flexDirection: "row", justifyContent: "center", gap: space.s },
    box: {
        width: 46,
        height: 58,
        borderRadius: radius.control,
        backgroundColor: color.surface,
        borderWidth: 1.5,
        borderColor: color.rule,
        alignItems: "center",
        justifyContent: "center",
    },
    boxActive: { borderColor: color.candle },
    char: { fontSize: 26, lineHeight: 32, color: color.paper },
    hidden: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        opacity: 0.02,
        color: "transparent",
        fontSize: 16,
    },
});

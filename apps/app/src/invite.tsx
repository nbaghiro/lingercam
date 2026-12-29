import { joinDeadline, takesNewGuests, type Event } from "@linger/core/events";
import { Asset } from "expo-asset";
import * as Clipboard from "expo-clipboard";
import { File } from "expo-file-system";
import * as Print from "expo-print";
import { useEffect, useRef, useState } from "react";
import {
    Platform,
    Pressable,
    ScrollView,
    Share,
    StyleSheet,
    View,
    useWindowDimensions,
    type StyleProp,
    type ViewStyle,
} from "react-native";
import QRCode from "react-native-qrcode-svg";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { api, joinLink, serverNow, useLoad, type EventSummary } from "@/api";
import { formatDay, formatTime, formatWhen, t } from "@/copy";
import { NotifyCard } from "@/notify";
import {
    Button,
    Mark,
    Screen,
    Sheet,
    Text,
    color,
    haptic,
    icons,
    radius,
    showToast,
    space,
    useReduceMotion,
} from "@/ui";

export interface QrHandle {
    toDataURL: (callback: (base64Png: string) => void) => void;
}

export interface InviteCardProps {
    title: string;
    url: string;
    caption: string;
    code?: string;
    size?: number;
}

function spelled(code: string): string {
    return code.split("").join(" ");
}

export function InviteCard({ title, url, caption, code, size = 220 }: InviteCardProps) {
    const label = [title, caption, code ? t("invite.code", { code: spelled(code) }) : null]
        .filter((part): part is string => Boolean(part))
        .map((part) => part.replace(/\.$/, ""))
        .join(". ");
    return (
        <View style={styles.inviteCard} accessible accessibilityLabel={label}>
            <Mark size={26} tint={color.ink} />
            <View style={{ marginTop: 18, marginBottom: code ? 12 : 16 }}>
                <QRCode value={url} size={size} color={color.ink} backgroundColor={color.cream} />
            </View>
            {code ? (
                <Text weight="semibold" align="center" style={styles.code}>
                    {code}
                </Text>
            ) : null}
            <Text variant="heading" align="center" style={{ color: color.ink }}>
                {title}
            </Text>
            <Text variant="small" tone="faint" align="center" style={{ marginTop: 8 }}>
                {caption}
            </Text>
        </View>
    );
}

export async function shareLink(
    title: string,
    url: string,
    message: string,
    text?: string,
): Promise<void> {
    if (Platform.OS === "web") {
        if (navigator.share) {
            await navigator.share({ title, url });
            return;
        }
        await copyLink(url).then(
            () => showToast(t("common.copied")),
            () => showToast(t("invite.linkFailed")),
        );
        return;
    }
    if (Platform.OS === "ios") {
        await Share.share({ message: text ?? message, url });
        return;
    }
    await Share.share({ message });
}

export async function copyLink(url: string): Promise<void> {
    if (Platform.OS !== "web") {
        await Clipboard.setStringAsync(url);
        return;
    }
    if (!(await copyInBrowser(url))) throw new Error("The link didn't copy.");
}

// expo-clipboard's fallback reports a copy the browser refused as done, so check it here.
async function copyInBrowser(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const field = document.createElement("textarea");
        field.value = text;
        document.body.appendChild(field);
        field.select();
        try {
            return document.execCommand("copy");
        } catch {
            return false;
        } finally {
            field.remove();
        }
    }
}

export function CopyLinkButton({ url, style }: { url: string; style?: StyleProp<ViewStyle> }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied) return;
        const id = setTimeout(() => setCopied(false), 2000);
        return () => clearTimeout(id);
    }, [copied]);
    return (
        <Button
            label={copied ? t("common.copied") : t("invite.copyLink")}
            {...(copied ? { icon: icons.check } : {})}
            variant="dark"
            style={style}
            onPress={() => {
                copyLink(url)
                    .then(() => {
                        haptic("light");
                        setCopied(true);
                    })
                    .catch(() => showToast(t("common.copyFailed")));
            }}
        />
    );
}

export function shareEvent(
    title: string,
    url: string,
    mode: "invite" | "waiting" | "revealed" = "invite",
): void {
    shareLink(
        title,
        url,
        t(
            mode === "invite"
                ? "create.invite.shareMessage"
                : mode === "waiting"
                  ? "invite.returnMessage"
                  : "recap.shareMessage",
            { title, url },
        ),
        t(
            mode === "invite"
                ? "invite.shareText"
                : mode === "waiting"
                  ? "invite.returnText"
                  : "recap.shareText",
            { title },
        ),
    ).catch(() => null);
}

export interface CardFacts {
    title: string;
    code: string;
    revealMode: Event["settings"]["revealMode"];
    startsAt: string;
    endsAt: string;
    revealsAt: string;
    timeZone: string;
    shotsPerGuest: number | null;
}

export function factsOfEvent(event: Event): CardFacts {
    const s = event.settings;
    return {
        title: s.title,
        code: event.code,
        revealMode: s.revealMode,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        revealsAt: event.revealsAt,
        timeZone: s.timeZone,
        shotsPerGuest: s.shotsPerGuest,
    };
}

export function factsOfSummary(summary: EventSummary): CardFacts {
    return {
        title: summary.title,
        code: summary.code,
        revealMode: summary.revealMode,
        startsAt: summary.startsAt,
        endsAt: summary.endsAt,
        revealsAt: summary.revealsAt,
        timeZone: summary.timeZone,
        shotsPerGuest: summary.shotsPerGuest,
    };
}

export const canPrint = Platform.OS !== "web";

export function useTableCards(facts: CardFacts | null) {
    const qr = useRef<QrHandle | null>(null);
    const [printing, setPrinting] = useState(false);
    const print = () => {
        const ref = qr.current;
        if (!ref || !facts) return;
        setPrinting(true);
        ref.toDataURL((png) => {
            printCards(facts, png)
                .catch(() => null)
                .finally(() => setPrinting(false));
        });
    };
    return {
        printing,
        print,
        setQr: (ref: QrHandle | null) => {
            qr.current = ref;
        },
    };
}

export function PrintQr({ url, onRef }: { url: string; onRef: (ref: QrHandle | null) => void }) {
    return (
        <View
            style={styles.hiddenQr}
            pointerEvents="none"
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
        >
            <QRCode
                value={url}
                size={360}
                color={color.ink}
                backgroundColor={color.white}
                getRef={(ref: QrHandle | null) => onRef(ref)}
            />
        </View>
    );
}

let embeddedFont: Promise<string> | null = null;

function fontCss(): Promise<string> {
    embeddedFont ??= (async () => {
        const [asset] = await Asset.loadAsync(require("../assets/fonts/Newsreader-Text.ttf"));
        if (!asset?.localUri) return "";
        const data = await new File(asset.localUri).base64();
        return `@font-face { font-family: "Newsreader"; src: url(data:font/ttf;base64,${data}) format("truetype"); }`;
    })().catch(() => {
        embeddedFont = null;
        return "";
    });
    return embeddedFont;
}

function escape(text: string): string {
    return text.replace(
        /[&<>"']/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
    );
}

function cardWhen(facts: CardFacts): string {
    const zone = facts.timeZone;
    const starts = new Date(facts.startsAt);
    const reveals = new Date(facts.revealsAt);
    const time = formatTime(reveals, zone);
    const day = formatDay(reveals, zone);
    if (day === formatDay(starts, zone)) return t("revealWhen.today", { time });
    // Guests read the card until the event ends, and on its second day "tomorrow" is a day late.
    const oneDay = formatDay(new Date(facts.endsAt), zone) === formatDay(starts, zone);
    if (oneDay && day === formatDay(new Date(starts.getTime() + 86_400_000), zone)) {
        return t("revealWhen.tomorrow", { time });
    }
    return t("revealWhen.date", { date: day, time });
}

export function cardRules(facts: CardFacts): string {
    const shots = facts.shotsPerGuest;
    if (facts.revealMode === "right-away") {
        return shots === null
            ? t("print.rulesRightAwayUnlimited")
            : t("print.rulesRightAway", { shots });
    }
    const when = cardWhen(facts);
    return shots === null ? t("print.rulesUnlimited", { when }) : t("print.rules", { shots, when });
}

// iOS takes the margin from the print call, in points. Android ignores that and reads the page's.
// iOS also prints a CSS millimetre about 6% large, so two rows have to leave room for that.
const PAGE_MARGINS = { top: 34, right: 34, bottom: 34, left: 34 };
const pageMargin = () => (Platform.OS === "android" ? "12mm" : "0");

export function tableCards(facts: CardFacts, qrPng: string, fontFace = ""): string {
    const titleSize = facts.title.length > 40 ? 14 : facts.title.length > 24 ? 16 : 20;
    const card = `<div class="card">
        <svg width="28" height="28" viewBox="0 0 32 32"><circle cx="12" cy="16" r="9" fill="none" stroke="#121210" stroke-width="2.2"/><circle cx="20" cy="16" r="9" fill="#121210" fill-opacity=".9"/></svg>
        <p class="scan">${escape(t("print.scan"))}</p>
        <img src="data:image/png;base64,${qrPng}" alt="">
        <p class="code">${escape(facts.code)}</p>
        <h2>${escape(facts.title)}</h2>
        <p class="rules">${escape(cardRules(facts))}</p>
        <p class="how">${escape(t("print.point"))}</p>
    </div>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(t("print.title", { title: facts.title }))}</title>
    <style>
        ${fontFace}
        @page { margin: ${pageMargin()}; }
        html { -webkit-text-size-adjust: 100%; }
        body { margin: 0; font-family: -apple-system, "Helvetica Neue", sans-serif; color: #121210; }
        .sheet { display: grid; grid-template-columns: 1fr 1fr; grid-auto-rows: 115mm; gap: 6mm; }
        .card { box-sizing: border-box; height: 115mm; overflow: hidden; overflow-wrap: anywhere; display: flex; flex-direction: column; align-items: center; justify-content: center; border: 1px dashed #c9c6bf; border-radius: 6mm; padding: 4mm 6mm; text-align: center; break-inside: avoid; }
        .scan { font-size: 11pt; color: #6D6B65; margin: 2.5mm 0; }
        .card > * { flex: none; max-width: 100%; }
        .card > img { flex: 0 1 44mm; width: 44mm; min-height: 30mm; object-fit: contain; }
        .code { font-size: 13pt; font-weight: 600; letter-spacing: 0.3em; margin: 2mm 0 0; padding-left: 0.3em; }
        h2 { font-family: Newsreader, Georgia, serif; font-weight: 400; font-size: ${titleSize}pt; margin: 3mm 0 2mm; }
        .rules { font-size: 10pt; margin: 0 0 1.5mm; }
        .how { font-size: 9pt; color: #6D6B65; margin: 0; }
    </style></head><body><div class="sheet">${card.repeat(4)}</div></body></html>`;
}

export async function printCards(facts: CardFacts, qrPng: string): Promise<void> {
    // Android enlarges the page's text with the phone's font size unless told not to, which would
    // squeeze the code. expo-print's types leave textZoom out of this call.
    const job: Print.PrintOptions & { textZoom: number } = {
        html: tableCards(facts, qrPng, await fontCss()),
        margins: PAGE_MARGINS,
        textZoom: 100,
    };
    await Print.printAsync(job);
}

// What the sheet draws around its content: the handle, its padding and the gap under the status bar.
const SHEET_CHROME = 90;

export function InviteSheet({
    visible,
    onClose,
    code,
    title,
}: {
    visible: boolean;
    onClose: () => void;
    code: string;
    title: string;
}) {
    const url = joinLink(code);
    const summary = useLoad(`summary:${code}`, () => api.guest.summary(code));
    const host = summary.data?.viewer.role === "host";
    const event = summary.data;
    useEffect(() => {
        if (!visible || !event) return;
        const now = serverNow();
        if (!takesNewGuests(event, now)) {
            onClose();
            return;
        }
        const delay = joinDeadline(event) - now.getTime();
        if (delay > 2_147_483_647) return;
        const timer = setTimeout(onClose, delay);
        return () => clearTimeout(timer);
    }, [visible, event, onClose]);
    const cards = useTableCards(summary.data ? factsOfSummary(summary.data) : null);
    const { height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    return (
        <Sheet visible={visible} onClose={onClose}>
            <ScrollView
                style={{ maxHeight: height - insets.top - insets.bottom - SHEET_CHROME }}
                contentContainerStyle={styles.sheetBody}
                alwaysBounceVertical={false}
            >
                <InviteCard
                    title={title}
                    url={url}
                    code={code}
                    caption={t("create.invite.scan")}
                    size={200}
                />
                <View style={styles.pair}>
                    <CopyLinkButton url={url} style={{ flex: 1 }} />
                    <Button
                        label={t("create.invite.share")}
                        icon={icons.share}
                        variant="dark"
                        style={{ flex: 1 }}
                        onPress={() => shareEvent(title, url)}
                    />
                </View>
                {host && canPrint ? (
                    <Button
                        label={t("create.invite.print")}
                        icon={icons.print}
                        variant="dark"
                        loading={cards.printing}
                        onPress={cards.print}
                    />
                ) : null}
            </ScrollView>
            {visible && host && canPrint ? <PrintQr url={url} onRef={cards.setQr} /> : null}
        </Sheet>
    );
}

export function Invite({ event, onDone }: { event: Event; onDone: () => void }) {
    const url = joinLink(event.code);
    const title = event.settings.title;
    const cards = useTableCards(factsOfEvent(event));
    const still = useReduceMotion();
    const [now] = useState(serverNow);
    const startsAt = new Date(event.settings.startsAt);
    const scheduled = startsAt.getTime() > now.getTime();

    const scale = useSharedValue(still ? 1 : 0.96);
    const opacity = useSharedValue(0);
    useEffect(() => {
        haptic("success");
        scale.value = withTiming(1, { duration: 320 });
        opacity.value = withTiming(1, { duration: 240 });
    }, [scale, opacity]);
    const appear = useAnimatedStyle(() => ({
        opacity: opacity.value,
        transform: [{ scale: scale.value }],
    }));

    return (
        <Screen
            scroll
            footer={
                <View style={{ gap: space.s }}>
                    <Button
                        label={t("create.invite.print")}
                        icon={icons.print}
                        loading={cards.printing}
                        onPress={cards.print}
                    />
                    <View style={styles.pair}>
                        <CopyLinkButton url={url} style={{ flex: 1 }} />
                        <Button
                            label={t("create.invite.share")}
                            icon={icons.share}
                            variant="dark"
                            style={{ flex: 1 }}
                            onPress={() => shareEvent(title, url)}
                        />
                    </View>
                </View>
            }
        >
            <View style={styles.doneRow}>
                <Pressable onPress={onDone} accessibilityRole="button" hitSlop={12}>
                    <Text weight="semibold">{t("create.invite.done")}</Text>
                </Pressable>
            </View>
            <Text variant="title" align="center" accessibilityRole="header">
                {t("create.invite.title")}
            </Text>
            <Animated.View style={appear}>
                <InviteCard
                    title={title}
                    url={url}
                    code={event.code}
                    caption={t("create.invite.scan")}
                />
            </Animated.View>
            <PrintQr url={url} onRef={cards.setQr} />
            {scheduled ? (
                <Text variant="small" tone="ash" align="center" style={{ marginBottom: space.l }}>
                    {t("invite.opens", {
                        when: formatWhen(now, startsAt),
                    })}
                </Text>
            ) : null}
            <NotifyCard
                event={{
                    code: event.code,
                    title: event.settings.title,
                    revealsAt: event.revealsAt,
                    revealMode: event.settings.revealMode,
                    timeZone: event.settings.timeZone,
                }}
                audience="host"
            />
        </Screen>
    );
}

const styles = StyleSheet.create({
    inviteCard: {
        backgroundColor: color.cream,
        borderRadius: radius.invite,
        paddingTop: 28,
        paddingHorizontal: 24,
        paddingBottom: 24,
        alignItems: "center",
        marginVertical: 22,
    },
    code: {
        color: color.ink,
        fontSize: 17,
        letterSpacing: 5,
        paddingLeft: 5,
        marginBottom: 10,
    },
    doneRow: { flexDirection: "row", justifyContent: "flex-end", marginBottom: space.m },
    sheetBody: { gap: 14 },
    pair: { flexDirection: "row", gap: space.s },
    hiddenQr: { position: "absolute", top: 0, left: 0, opacity: 0 },
});

declare const require: MetroAsset;

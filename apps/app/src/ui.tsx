import { FontDisplay, type FontSource } from "expo-font";
import * as Haptics from "expo-haptics";
import { Image, type ImageProps, type ImageSource } from "expo-image";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useFocusEffect, useIsFocused } from "expo-router";
import type { Occasion } from "@linger/core/events";
import { AirplaneTiltIcon } from "phosphor-react-native/src/icons/AirplaneTilt";
import { ArrowLeftIcon } from "phosphor-react-native/src/icons/ArrowLeft";
import { CakeIcon } from "phosphor-react-native/src/icons/Cake";
import { CameraIcon } from "phosphor-react-native/src/icons/Camera";
import { CameraRotateIcon } from "phosphor-react-native/src/icons/CameraRotate";
import { CaretRightIcon } from "phosphor-react-native/src/icons/CaretRight";
import { ChampagneIcon } from "phosphor-react-native/src/icons/Champagne";
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { DotsThreeIcon } from "phosphor-react-native/src/icons/DotsThree";
import { DownloadSimpleIcon } from "phosphor-react-native/src/icons/DownloadSimple";
import { EnvelopeSimpleIcon } from "phosphor-react-native/src/icons/EnvelopeSimple";
import { ExportIcon } from "phosphor-react-native/src/icons/Export";
import { EyeIcon } from "phosphor-react-native/src/icons/Eye";
import { EyeSlashIcon } from "phosphor-react-native/src/icons/EyeSlash";
import { FlagIcon } from "phosphor-react-native/src/icons/Flag";
import { GearSixIcon } from "phosphor-react-native/src/icons/GearSix";
import { HeartIcon } from "phosphor-react-native/src/icons/Heart";
import { ImageIcon } from "phosphor-react-native/src/icons/Image";
import { LightningIcon } from "phosphor-react-native/src/icons/Lightning";
import { LightningSlashIcon } from "phosphor-react-native/src/icons/LightningSlash";
import { PlayIcon } from "phosphor-react-native/src/icons/Play";
import { PlusIcon } from "phosphor-react-native/src/icons/Plus";
import { PrinterIcon } from "phosphor-react-native/src/icons/Printer";
import { QrCodeIcon } from "phosphor-react-native/src/icons/QrCode";
import { SignOutIcon } from "phosphor-react-native/src/icons/SignOut";
import { SunHorizonIcon } from "phosphor-react-native/src/icons/SunHorizon";
import { TrashIcon } from "phosphor-react-native/src/icons/Trash";
import { WarningCircleIcon } from "phosphor-react-native/src/icons/WarningCircle";
import { XIcon } from "phosphor-react-native/src/icons/X";
import type { Icon as PhosphorIcon, IconWeight } from "phosphor-react-native";
import {
    Children,
    Fragment,
    isValidElement,
    useCallback,
    useEffect,
    useEffectEvent,
    useId,
    useRef,
    useState,
    useSyncExternalStore,
    type ReactNode,
} from "react";
import {
    AccessibilityInfo,
    AppState,
    ActivityIndicator,
    Alert,
    Keyboard,
    KeyboardAvoidingView,
    Modal,
    Platform,
    Pressable,
    Text as RNText,
    ScrollView,
    StyleSheet,
    TextInput,
    View,
    useWindowDimensions,
    type StyleProp,
    type TextInputInstance,
    type TextInputProps,
    type TextStyle,
    type ViewStyle,
} from "react-native";
import {
    Gesture,
    GestureDetector,
    GestureHandlerRootView,
    Pressable as GesturePressable,
} from "react-native-gesture-handler";
import Animated, {
    FadeIn,
    FadeOut,
    SlideInDown,
    SlideOutDown,
    useAnimatedStyle,
    useSharedValue,
    withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { t } from "@/copy";

export const color = {
    night: "#0D0D0D",
    surface: "#1C1C19",
    raised: "#262622",
    paper: "#F3F1EC",
    ash: "#AAA79F",
    faint: "#6D6B65",
    candle: "#E9C99A",
    line: "rgba(255, 255, 255, 0.08)",
    cream: "#F7F5F0",
    ink: "#121210",
    candleInk: "#1A1610",
    segment: "#34342F",
    selected: "#23231F",
    track: "#2C2C28",
    rule: "#3A3A35",
    soft: "#CFCBC3",
    sheet: "#161614",
    chip: "#1E1E1C",
    tile: "#222222",
    glass: "rgba(40, 40, 36, 0.7)",
    white: "#FFFFFF",
} as const;

export const space = {
    xxs: 2,
    xs: 4,
    s: 8,
    m: 12,
    l: 16,
    xl: 22,
    xxl: 28,
    xxxl: 40,
} as const;

export const radius = {
    tag: 7,
    s: 12,
    control: 15,
    tile: 16,
    row: 18,
    card: 22,
    invite: 32,
    sheet: 52,
    round: 999,
} as const;

export const divider = {
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
    borderBottomColor: color.line,
} as const;

export const gutter = space.xl;

export const grid = { gap: 6, side: 12 } as const;

const display = FontDisplay.SWAP;

export const FONTS: Record<string, FontSource> = {
    "Newsreader-Text":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Newsreader-Text.woff2"), display }
            : require("../assets/fonts/Newsreader-Text.ttf"),
    "Newsreader-TextItalic":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Newsreader-TextItalic.woff2"), display }
            : require("../assets/fonts/Newsreader-TextItalic.ttf"),
    "Newsreader-Display":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Newsreader-Display.woff2"), display }
            : require("../assets/fonts/Newsreader-Display.ttf"),
    "Newsreader-DisplayItalic":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Newsreader-DisplayItalic.woff2"), display }
            : require("../assets/fonts/Newsreader-DisplayItalic.ttf"),
    "Pretendard-Regular":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Pretendard-Regular.woff2"), display }
            : require("../assets/fonts/Pretendard-Regular.otf"),
    "Pretendard-Medium":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Pretendard-Medium.woff2"), display }
            : require("../assets/fonts/Pretendard-Medium.otf"),
    "Pretendard-SemiBold":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Pretendard-SemiBold.woff2"), display }
            : require("../assets/fonts/Pretendard-SemiBold.otf"),
    "Pretendard-Bold":
        Platform.OS === "web"
            ? { uri: require("../assets/fonts/Pretendard-Bold.woff2"), display }
            : require("../assets/fonts/Pretendard-Bold.otf"),
};

function family(name: string, fallback: "serif" | "sans"): string {
    if (Platform.OS !== "web") return name;
    return fallback === "serif"
        ? `${name}, Georgia, serif`
        : `${name}, system-ui, -apple-system, sans-serif`;
}

const SERIF = {
    text: family("Newsreader-Text", "serif"),
    textItalic: family("Newsreader-TextItalic", "serif"),
    display: family("Newsreader-Display", "serif"),
    displayItalic: family("Newsreader-DisplayItalic", "serif"),
} as const;

const SANS = {
    regular: family("Pretendard-Regular", "sans"),
    medium: family("Pretendard-Medium", "sans"),
    semibold: family("Pretendard-SemiBold", "sans"),
    bold: family("Pretendard-Bold", "sans"),
} as const;

export const CHROME_SCALE = 1.3;

const DISPLAY_FROM = 24;

export function serifFamily(fontSize: number, italic = false): string {
    if (fontSize >= DISPLAY_FROM) return italic ? SERIF.displayItalic : SERIF.display;
    return italic ? SERIF.textItalic : SERIF.text;
}

interface Variant {
    serif: boolean;
    italic?: boolean;
    fontSize: number;
    lineHeight: number;
    letterSpacing?: number;
    maxScale?: number;
}

const VARIANTS = {
    display: { serif: true, fontSize: 42, lineHeight: 44.5, letterSpacing: -0.84, maxScale: 1.2 },
    title: { serif: true, fontSize: 33, lineHeight: 36.3, letterSpacing: -0.5, maxScale: 1.25 },
    cover: { serif: true, fontSize: 38, lineHeight: 40, letterSpacing: -0.57, maxScale: 1.2 },
    heading: { serif: true, fontSize: 30, lineHeight: 33, letterSpacing: -0.3, maxScale: 1.3 },
    name: { serif: true, fontSize: 21, lineHeight: 25, maxScale: 1.5 },
    number: { serif: true, italic: true, fontSize: 27, lineHeight: 30, maxScale: 1.3 },
    body: { serif: false, fontSize: 17, lineHeight: 23, maxScale: 2 },
    small: { serif: false, fontSize: 15, lineHeight: 21.75, maxScale: 2 },
    caption: { serif: false, fontSize: 13, lineHeight: 17, maxScale: 2 },
} as const satisfies Record<string, Variant>;

export type TextVariant = keyof typeof VARIANTS;
export type Tone = "paper" | "ash" | "faint" | "candle" | "ink" | "soft" | "white";

const FAINT_FROM = 15;

const TITLES: ReadonlySet<TextVariant> = new Set(["display", "title", "cover", "heading", "name"]);

function keepLastWordsTogether(text: string): string {
    const words = text.trim().split(" ");
    if (words.length < 3) return text;
    return `${words.slice(0, -1).join(" ")}\u00a0${words[words.length - 1] ?? ""}`;
}

export interface TextProps {
    children: ReactNode;
    variant?: TextVariant;
    tone?: Tone;
    serif?: boolean;
    italic?: boolean;
    weight?: keyof typeof SANS;
    align?: "left" | "center" | "right";
    numberOfLines?: number;
    adjustsFontSizeToFit?: boolean;
    style?: StyleProp<TextStyle>;
    accessibilityRole?: "header" | "text" | "link" | "alert";
    maxScale?: number;
    accessibilityLiveRegion?: "polite" | "assertive";
}

export function Text({
    children,
    variant = "body",
    tone = "paper",
    serif,
    italic,
    weight = "regular",
    align,
    numberOfLines,
    adjustsFontSizeToFit,
    style,
    accessibilityRole,
    accessibilityLiveRegion,
    maxScale,
}: TextProps) {
    const v: Variant = VARIANTS[variant];
    const cap = maxScale ?? v.maxScale;
    const isSerif = serif ?? v.serif;
    const isItalic = italic ?? v.italic ?? false;
    const fontSize = StyleSheet.flatten(style)?.fontSize ?? v.fontSize;
    const fontFamily = isSerif ? serifFamily(fontSize, isItalic) : SANS[weight];
    const shown = tone === "faint" && fontSize < FAINT_FROM ? "ash" : tone;
    const title = isSerif && TITLES.has(variant);
    const content =
        title && Platform.OS !== "ios" && typeof children === "string"
            ? keepLastWordsTogether(children)
            : children;
    return (
        <RNText
            {...(adjustsFontSizeToFit ? { adjustsFontSizeToFit: true } : {})}
            {...(numberOfLines !== undefined ? { numberOfLines } : {})}
            {...(accessibilityRole ? { accessibilityRole } : {})}
            {...(accessibilityLiveRegion ? { accessibilityLiveRegion } : {})}
            {...(cap ? { maxFontSizeMultiplier: cap } : {})}
            {...(title && Platform.OS === "ios"
                ? { lineBreakStrategyIOS: "push-out" as const }
                : {})}
            style={[
                {
                    fontFamily,
                    fontSize: v.fontSize,
                    lineHeight: v.lineHeight,
                    letterSpacing: v.letterSpacing ?? 0,
                    color: color[shown === "white" ? "white" : shown],
                },
                align ? { textAlign: align } : null,
                style,
            ]}
        >
            {content}
        </RNText>
    );
}

export type HapticKind = "selection" | "light" | "medium" | "success" | "warning";

export function haptic(kind: HapticKind): void {
    if (Platform.OS === "web") return;
    const done = () => null;
    switch (kind) {
        case "selection":
            Haptics.selectionAsync().catch(done);
            return;
        case "light":
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(done);
            return;
        case "medium":
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(done);
            return;
        case "success":
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(done);
            return;
        case "warning":
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(done);
            return;
    }
}

let reduceMotion = false;
const motionListeners = new Set<() => void>();

AccessibilityInfo.isReduceMotionEnabled()
    .then((on) => {
        reduceMotion = on;
        for (const listener of motionListeners) listener();
    })
    .catch(() => null);
AccessibilityInfo.addEventListener("reduceMotionChanged", (on) => {
    reduceMotion = on;
    for (const listener of motionListeners) listener();
});

let wakeId = 0;

export function useStayAwake(enabled = true): boolean {
    const focused = useIsFocused();
    const [active, setActive] = useState(AppState.currentState !== "background");
    const watching = enabled && focused && active;
    useEffect(() => {
        const subscription = AppState.addEventListener("change", (state) =>
            setActive(state === "active"),
        );
        return () => subscription.remove();
    }, []);
    useEffect(() => {
        if (!watching) return;
        const tag = `screen-${++wakeId}`;
        const held = activateKeepAwakeAsync(tag);
        held.catch(() => null);
        return () => {
            // The browser may grant the lock after this screen closes.
            held.then(() => deactivateKeepAwake(tag)).catch(() => null);
        };
    }, [watching]);
    return watching;
}

export function useReduceMotion(): boolean {
    return useSyncExternalStore(
        (listener) => {
            motionListeners.add(listener);
            return () => {
                motionListeners.delete(listener);
            };
        },
        () => reduceMotion,
        () => reduceMotion,
    );
}

function useAnnounce(message: string | null | undefined): void {
    useEffect(() => {
        if (message && Platform.OS !== "web") AccessibilityInfo.announceForAccessibility(message);
    }, [message]);
}

export const icons = {
    camera: CameraIcon,
    qr: QrCodeIcon,
    download: DownloadSimpleIcon,
    back: ArrowLeftIcon,
    flashOff: LightningSlashIcon,
    flashOn: LightningIcon,
    flip: CameraRotateIcon,
    heart: HeartIcon,
    share: ExportIcon,
    check: CheckIcon,
    settings: GearSixIcon,
    plus: PlusIcon,
    close: XIcon,
    image: ImageIcon,
    print: PrinterIcon,
    email: EnvelopeSimpleIcon,
    signOut: SignOutIcon,
    trash: TrashIcon,
    chevron: CaretRightIcon,
    report: FlagIcon,
    hide: EyeSlashIcon,
    show: EyeIcon,
    play: PlayIcon,
    more: DotsThreeIcon,
    warning: WarningCircleIcon,
} as const;

export const occasionIcons: Record<Occasion, PhosphorIcon> = {
    wedding: HeartIcon,
    birthday: CakeIcon,
    trip: AirplaneTiltIcon,
    party: ChampagneIcon,
    everyday: SunHorizonIcon,
};

export interface IconProps {
    icon: PhosphorIcon;
    size?: number;
    color?: string;
    weight?: Extract<IconWeight, "regular" | "duotone" | "fill">;
}

export function Icon({ icon: Glyph, size = 21, color: tint = color.paper, weight }: IconProps) {
    const w = weight ?? "regular";
    return (
        <Glyph
            size={size}
            color={tint}
            weight={w}
            {...(w === "duotone" ? { duotoneColor: tint, duotoneOpacity: 0.3 } : {})}
        />
    );
}

export function Mark({ size = 22, tint = color.paper }: { size?: number; tint?: string }) {
    return (
        <View aria-hidden style={{ width: size, height: size }}>
            <Svg width={size} height={size} viewBox="0 0 32 32">
                <Circle cx={12} cy={16} r={9} fill="none" stroke={tint} strokeWidth={2.2} />
                <Circle cx={20} cy={16} r={9} fill={tint} fillOpacity={0.9} />
            </Svg>
        </View>
    );
}

export function Wordmark({ size = 40 }: { size?: number }) {
    return (
        <View
            style={{ flexDirection: "row", alignItems: "center", gap: size * 0.24 }}
            accessible
            accessibilityRole="header"
            accessibilityLabel="LingerCam"
        >
            <Mark size={size * 0.9} />
            {/* A logo, drawn at its size whatever the text setting. */}
            <RNText
                allowFontScaling={false}
                style={{
                    fontFamily: serifFamily(size),
                    fontSize: size,
                    lineHeight: size * 1.1,
                    letterSpacing: -0.01 * size,
                    color: color.paper,
                }}
            >
                LingerCam
            </RNText>
        </View>
    );
}

// The iOS scroll responder can consume the next press after a refresh or sheet drag.
export const ActionPressable = Platform.OS === "ios" ? GesturePressable : Pressable;

export interface ButtonProps {
    label?: string;
    onPress?: () => void;
    variant?: "primary" | "dark" | "glass";
    icon?: PhosphorIcon;
    iconWeight?: "regular" | "fill";
    size?: "regular" | "compact";
    loading?: boolean;
    disabled?: boolean;
    accessibilityLabel?: string;
    style?: StyleProp<ViewStyle>;
}

export function Button({
    label,
    onPress,
    variant = "primary",
    icon,
    iconWeight = "regular",
    size = "regular",
    loading = false,
    disabled = false,
    accessibilityLabel,
    style,
}: ButtonProps) {
    const primary = variant === "primary";
    const fg = disabled ? color.faint : primary ? color.ink : color.paper;
    const inactive = disabled || loading;
    return (
        <ActionPressable
            {...(onPress ? { onPress } : {})}
            disabled={inactive}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel ?? label}
            accessibilityState={{ disabled: inactive, busy: loading }}
            style={({ pressed }) => [
                styles.button,
                size === "compact" ? styles.buttonCompact : null,
                {
                    backgroundColor: disabled
                        ? color.raised
                        : primary
                          ? color.cream
                          : variant === "glass"
                            ? color.glass
                            : color.raised,
                    opacity: pressed && !inactive ? 0.82 : 1,
                },
                style,
            ]}
        >
            {loading ? (
                <ActivityIndicator color={fg} />
            ) : (
                <>
                    {icon ? <Icon icon={icon} color={fg} weight={iconWeight} /> : null}
                    {label ? (
                        <Text weight="semibold" align="center" style={{ color: fg, flexShrink: 1 }}>
                            {label}
                        </Text>
                    ) : null}
                </>
            )}
        </ActionPressable>
    );
}

export interface IconButtonProps {
    icon: PhosphorIcon;
    onPress?: () => void;
    accessibilityLabel: string;
    variant?: "raised" | "glass";
    disabled?: boolean;
    style?: StyleProp<ViewStyle>;
}

export function IconButton({
    icon,
    onPress,
    accessibilityLabel,
    variant = "raised",
    disabled = false,
    style,
}: IconButtonProps) {
    return (
        <Pressable
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            hitSlop={4}
            style={({ pressed }) => [
                styles.iconButton,
                {
                    backgroundColor: variant === "glass" ? color.glass : color.raised,
                    opacity: pressed && !disabled ? 0.75 : 1,
                },
                style,
            ]}
        >
            <Icon icon={icon} color={disabled ? color.faint : color.paper} />
        </Pressable>
    );
}

export interface SegmentedProps<T extends string> {
    options: readonly { value: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
    accessibilityLabel?: string;
}

export function Segmented<T extends string>({
    options,
    value,
    onChange,
    accessibilityLabel,
}: SegmentedProps<T>) {
    return (
        <View
            style={styles.segmented}
            accessibilityRole="radiogroup"
            {...(accessibilityLabel ? { accessibilityLabel } : {})}
        >
            {options.map((option) => {
                const on = option.value === value;
                return (
                    <Pressable
                        key={option.value}
                        onPress={() => {
                            if (option.value === value) return;
                            haptic("selection");
                            onChange(option.value);
                        }}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: on }}
                        style={[styles.segment, on ? { backgroundColor: color.segment } : null]}
                    >
                        <Text
                            variant="small"
                            tone={on ? "paper" : "ash"}
                            weight={on ? "medium" : "regular"}
                            align="center"
                            numberOfLines={2}
                            maxScale={CHROME_SCALE}
                        >
                            {option.label}
                        </Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

export interface OptionRowProps {
    icon: PhosphorIcon;
    label: string;
    selected: boolean;
    onPress: () => void;
}

export function OptionRow({ icon, label, selected, onPress }: OptionRowProps) {
    return (
        <Pressable
            onPress={onPress}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            style={[
                styles.row,
                selected
                    ? { borderColor: "rgba(255, 255, 255, 0.55)", backgroundColor: color.selected }
                    : null,
            ]}
        >
            <Icon
                icon={icon}
                size={24}
                weight="duotone"
                color={selected ? color.paper : color.soft}
            />
            <Text weight="medium" style={{ flex: 1 }}>
                {label}
            </Text>
            {selected ? <Icon icon={icons.check} /> : null}
        </Pressable>
    );
}

export interface TierRowProps {
    label: string;
    price: string;
    selected: boolean;
    onPress: () => void;
    tag?: string;
}

export function TierRow({ label, price, selected, onPress, tag }: TierRowProps) {
    return (
        <Pressable
            onPress={onPress}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={`${label}, ${price}${tag ? `, ${tag}` : ""}`}
            style={[
                styles.row,
                { justifyContent: "space-between" },
                selected ? { borderColor: color.white, backgroundColor: color.selected } : null,
            ]}
        >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text weight="medium">{label}</Text>
                {tag ? (
                    <View style={styles.tag}>
                        <Text
                            variant="caption"
                            weight="semibold"
                            style={{ fontSize: 12, lineHeight: 15, color: color.candleInk }}
                        >
                            {tag}
                        </Text>
                    </View>
                ) : null}
            </View>
            <Text weight="semibold">{price}</Text>
        </Pressable>
    );
}

export interface ToggleProps {
    value: boolean;
    onChange: (value: boolean) => void;
    accessibilityLabel: string;
}

export function Toggle({ value, onChange, accessibilityLabel }: ToggleProps) {
    const duration = useReduceMotion() ? 0 : 180;
    const knob = useAnimatedStyle(() => ({
        transform: [{ translateX: withTiming(value ? 20 : 0, { duration }) }],
        backgroundColor: withTiming(value ? color.night : color.white, { duration }),
    }));
    const track = useAnimatedStyle(() => ({
        backgroundColor: withTiming(value ? color.paper : color.rule, { duration }),
    }));
    return (
        <Pressable
            onPress={() => {
                haptic("selection");
                onChange(!value);
            }}
            accessibilityRole="switch"
            accessibilityState={{ checked: value }}
            accessibilityLabel={accessibilityLabel}
            hitSlop={8}
        >
            <Animated.View style={[styles.toggle, track]}>
                <Animated.View style={[styles.knob, knob]} />
            </Animated.View>
        </Pressable>
    );
}

export interface SliderProps {
    stops: readonly { value: number; label: string }[];
    value: number;
    onChange: (value: number) => void;
    accessibilityLabel: string;
    describe?: (value: number) => string;
}

function sliderPosition(stops: SliderProps["stops"], value: number): number {
    const segments = stops.length - 1;
    if (segments <= 0) return 0;
    for (let i = 0; i < segments; i++) {
        const a = stops[i]?.value;
        const b = stops[i + 1]?.value;
        if (a === undefined || b === undefined) throw new RangeError("Missing slider stop");
        if (value <= b) return (i + Math.max(0, (value - a) / (b - a))) / segments;
    }
    return 1;
}

function nearestStop(stops: SliderProps["stops"], position: number): number {
    const segments = stops.length - 1;
    return Math.round(Math.min(1, Math.max(0, position)) * segments);
}

export function Slider({ stops, value, onChange, accessibilityLabel, describe }: SliderProps) {
    const [width, setWidth] = useState(0);
    const pick = (index: number) => {
        const stop = stops[Math.min(stops.length - 1, Math.max(0, index))];
        if (!stop || stop.value === value) return;
        haptic("selection");
        onChange(stop.value);
    };
    const seek = (x: number) => {
        if (width > 0) pick(nearestStop(stops, x / width));
    };
    const pan = Gesture.Pan()
        .runOnJS(true)
        .minDistance(0)
        .onBegin((e) => seek(e.x))
        .onUpdate((e) => seek(e.x));

    const position = sliderPosition(stops, value);
    const segments = Math.max(1, stops.length - 1);
    const above = stops.findIndex((stop) => stop.value > value);
    const below = stops.findLastIndex((stop) => stop.value < value);

    return (
        <View>
            <GestureDetector gesture={pan}>
                <View
                    onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
                    accessible
                    accessibilityRole="adjustable"
                    accessibilityLabel={accessibilityLabel}
                    accessibilityValue={{ text: describe ? describe(value) : String(value) }}
                    accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
                    onAccessibilityAction={(e) => {
                        if (e.nativeEvent.actionName === "increment" && above >= 0) pick(above);
                        if (e.nativeEvent.actionName === "decrement" && below >= 0) pick(below);
                    }}
                    style={styles.sliderHit}
                >
                    <View style={styles.sliderTrack} pointerEvents="none">
                        <View style={[styles.sliderFill, { width: `${position * 100}%` }]} />
                        <View style={[styles.sliderThumb, { left: `${position * 100}%` }]} />
                    </View>
                </View>
            </GestureDetector>
            <View style={styles.ticks} aria-hidden>
                {stops.map((stop, i) => (
                    <View
                        key={stop.value}
                        style={[styles.tick, { left: `${(i / segments) * 100}%` }]}
                    >
                        <Text variant="caption" tone="ash" align="center">
                            {stop.label}
                        </Text>
                    </View>
                ))}
            </View>
        </View>
    );
}

export interface ScreenProps {
    children: ReactNode;
    scroll?: boolean;
    footer?: ReactNode;
    padded?: boolean;
    sheet?: boolean;
    style?: StyleProp<ViewStyle>;
}

export function Screen({
    children,
    scroll = false,
    footer,
    padded = true,
    sheet = false,
    style,
}: ScreenProps) {
    const insets = useSafeAreaInsets();
    // A scrolling screen starts below the status bar, so nothing scrolls under it.
    const top = !padded ? 0 : sheet ? 12 : insets.top;
    const bottom = Math.max(insets.bottom, 12) + 10;
    const sides: ViewStyle = padded ? { paddingHorizontal: gutter } : {};
    return (
        <KeyboardAvoidingView style={styles.screen} behavior="padding">
            {scroll ? (
                <ScrollView
                    style={{ flex: 1, marginTop: top }}
                    contentContainerStyle={[
                        sides,
                        { paddingTop: padded ? 12 : 0 },
                        { paddingBottom: footer ? 24 : bottom, flexGrow: 1 },
                        style,
                    ]}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode="on-drag"
                    showsVerticalScrollIndicator={false}
                >
                    {children}
                </ScrollView>
            ) : (
                <View
                    style={[
                        { flex: 1, paddingTop: padded ? top + 12 : 0 },
                        sides,
                        footer ? null : { paddingBottom: bottom },
                        style,
                    ]}
                >
                    {children}
                </View>
            )}
            {footer ? (
                <View style={{ paddingHorizontal: gutter, paddingBottom: bottom, paddingTop: 12 }}>
                    {footer}
                </View>
            ) : null}
        </KeyboardAvoidingView>
    );
}

export function Progress({ step, total = 5 }: { step: number; total?: number }) {
    return (
        <View
            style={styles.progress}
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t("a11y.step", { step, total })}
            accessibilityValue={{ min: 0, max: total, now: step }}
        >
            {Array.from({ length: total }, (_, i) => (
                <ProgressBar key={i} filled={i < step} />
            ))}
        </View>
    );
}

function ProgressBar({ filled }: { filled: boolean }) {
    const duration = useReduceMotion() ? 0 : 200;
    const fill = useAnimatedStyle(() => ({
        width: withTiming(filled ? "100%" : "0%", { duration }),
    }));
    return (
        <View style={styles.progressBar}>
            <Animated.View style={[styles.progressFill, fill]} />
        </View>
    );
}

export function Label({ children, right }: { children: string; right?: ReactNode }) {
    return (
        <View style={styles.label}>
            <Text variant="small" tone="ash">
                {children}
            </Text>
            {right}
        </View>
    );
}

export interface KeyValueProps {
    label: string;
    value: string;
    onPress?: () => void;
}

export function KeyValue({ label, value, onPress }: KeyValueProps) {
    return (
        <Pressable
            onPress={onPress}
            disabled={!onPress}
            accessibilityRole={onPress ? "button" : "text"}
            accessibilityLabel={`${label}, ${value}`}
            style={({ pressed }) => [styles.keyValue, { opacity: pressed ? 0.7 : 1 }]}
        >
            <Text tone="ash">{label}</Text>
            <Text weight="medium">{value}</Text>
        </Pressable>
    );
}

export function Field(props: TextInputProps) {
    return (
        <TextInput
            placeholderTextColor={color.faint}
            selectionColor={color.candle}
            cursorColor={color.candle}
            {...props}
            style={[styles.field, props.style]}
        />
    );
}

const SHEET_SETTLE_MS = 300;

export function Input({ autoFocus, ...props }: TextInputProps) {
    const field = useRef<TextInputInstance>(null);
    const focusLater = Platform.OS === "android" && autoFocus === true;
    useEffect(() => {
        if (!focusLater) return;
        const timer = setTimeout(() => field.current?.focus(), SHEET_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [focusLater]);
    return (
        <TextInput
            ref={field}
            placeholderTextColor={color.faint}
            selectionColor={color.candle}
            cursorColor={color.candle}
            autoFocus={autoFocus && !focusLater}
            {...props}
            style={[styles.input, props.style]}
        />
    );
}

export interface SheetProps {
    onShow?: () => void;
    visible: boolean;
    onClose: () => void;
    /** Android's Back, when the sheet has an earlier page to go back to. */
    onBack?: () => void;
    children: ReactNode;
}

/** A modal stays over whatever opens next, so it closes when its screen is left. */
export function useCloseOnLeave(visible: boolean, onClose: () => void) {
    const latest = useRef({ visible, onClose });
    useEffect(() => {
        latest.current = { visible, onClose };
    });
    useFocusEffect(
        useCallback(
            () => () => {
                if (latest.current.visible) latest.current.onClose();
            },
            [],
        ),
    );
}

export function Sheet(props: SheetProps) {
    useCloseOnLeave(props.visible, props.onClose);
    return <ModalSheet {...props} />;
}

const SHEET_PULL_CLOSE = 80;

function ModalSheet({ visible, onClose, onBack, onShow, children }: SheetProps) {
    const insets = useSafeAreaInsets();
    const still = useReduceMotion();
    const pulled = useSharedValue(0);
    useEffect(() => {
        if (visible) pulled.set(0);
    }, [visible, pulled]);
    const follow = useAnimatedStyle(() => ({ transform: [{ translateY: pulled.get() }] }));
    const pull = Gesture.Pan()
        .runOnJS(true)
        .onUpdate((e) => {
            pulled.set(Math.max(0, e.translationY));
        })
        .onEnd((e, success) => {
            if (success && (e.translationY > SHEET_PULL_CLOSE || e.velocityY > 800)) onClose();
            else pulled.set(withTiming(0, { duration: 150 }));
        });
    // Android's Back reaches the sheet before the keyboard, so it would close the sheet a person is
    // typing in. Back hides the keyboard first, as it does everywhere else.
    const back = () => {
        if (Keyboard.isVisible()) Keyboard.dismiss();
        else if (onBack) onBack();
        else onClose();
    };
    return (
        <Modal
            visible={visible}
            transparent
            animationType="none"
            onShow={onShow}
            onRequestClose={back}
        >
            {visible ? (
                <GestureHandlerRootView style={styles.fill}>
                    {/* Android draws the modal edge to edge, so the window never shrinks for the
                        keyboard; padding lifts the sheet on both platforms. */}
                    <KeyboardAvoidingView style={styles.sheetPlace} behavior="padding">
                        <Animated.View
                            {...(still ? {} : { entering: FadeIn.duration(200) })}
                            exiting={FadeOut.duration(150)}
                            style={StyleSheet.absoluteFill}
                        >
                            <ActionPressable
                                style={[StyleSheet.absoluteFill, styles.backdrop]}
                                onPress={onClose}
                                accessibilityRole="button"
                                accessibilityLabel={t("common.close")}
                            />
                        </Animated.View>
                        <Animated.View style={follow}>
                            <Animated.View
                                {...(still ? {} : { entering: SlideInDown.duration(280) })}
                                exiting={still ? FadeOut.duration(150) : SlideOutDown.duration(200)}
                                style={[
                                    styles.sheet,
                                    { marginBottom: Math.max(insets.bottom - 24, 10) },
                                ]}
                            >
                                <GestureDetector gesture={pull}>
                                    <View testID="sheet-handle" style={styles.grabZone}>
                                        <View style={styles.grab} />
                                    </View>
                                </GestureDetector>
                                {children}
                            </Animated.View>
                        </Animated.View>
                    </KeyboardAvoidingView>
                </GestureHandlerRootView>
            ) : null}
        </Modal>
    );
}

export function Scrim({
    stops,
    tint = color.night,
    across = false,
}: {
    stops: readonly (readonly [number, number])[];
    tint?: string;
    across?: boolean;
}) {
    const id = useId().replace(/:/g, "");
    return (
        <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
            <Defs>
                <LinearGradient id={id} x1="0" y1="0" x2={across ? 1 : 0} y2={across ? 0 : 1}>
                    {stops.map(([offset, opacity]) => (
                        <Stop key={offset} offset={offset} stopColor={tint} stopOpacity={opacity} />
                    ))}
                </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#${id})`} />
        </Svg>
    );
}

const COVER_SHADE = [
    [0, 0.2],
    [0.32, 0],
    [0.62, 0.55],
    [1, 1],
] as const satisfies readonly [number, number][];

const PHOTO_RETRY_MS = 2_000;
const PHOTO_RETRY_MAX_MS = 30_000;

interface PhotoImageProps extends Omit<ImageProps, "onError" | "onLoad"> {
    /** A photo that failed tries again as soon as this changes. */
    loads?: number;
    /** True once a second try has failed too, false when the photo is drawn or goes away. */
    onBroken?: ((broken: boolean) => void) | undefined;
}

/** An image that tries again after it fails: expo-image won't while its source stays the same. */
export function PhotoImage({ loads = 0, onBroken, ...image }: PhotoImageProps) {
    const [tries, setTries] = useState({ count: 0, failed: false, failures: 0, loads });
    if (tries.loads !== loads) {
        setTries({
            ...tries,
            loads,
            ...(tries.failed ? { count: tries.count + 1, failed: false } : {}),
        });
    }
    useEffect(() => {
        if (!tries.failed) return;
        const wait = Math.min(PHOTO_RETRY_MS * 2 ** (tries.failures - 1), PHOTO_RETRY_MAX_MS);
        const id = setTimeout(
            () => setTries((now) => ({ ...now, count: now.count + 1, failed: false })),
            wait,
        );
        return () => clearTimeout(id);
    }, [tries.failed, tries.failures]);

    const broken = tries.failures > 1;
    const report = useEffectEvent((now: boolean) => onBroken?.(now));
    useEffect(() => {
        if (!broken) return;
        report(true);
        return () => report(false);
    }, [broken]);

    return (
        <Image
            key={tries.count}
            {...image}
            onError={() => {
                setTries((now) => ({ ...now, failed: true, failures: now.failures + 1 }));
            }}
            onLoad={() => {
                if (tries.failures > 0) setTries((now) => ({ ...now, failed: false, failures: 0 }));
            }}
        />
    );
}

export interface CoverProps {
    source: ImageSource | number | string | null;
    loads?: number;
    title: string;
    children?: ReactNode;
    height?: number;
}

export function Cover({ source, loads = 0, title, children, height = 470 }: CoverProps) {
    return (
        <View style={{ height, backgroundColor: color.surface }}>
            {source !== null ? (
                <PhotoImage
                    source={source}
                    loads={loads}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                    transition={200}
                    accessibilityIgnoresInvertColors
                />
            ) : null}
            <Scrim stops={COVER_SHADE} />
            <View style={styles.coverIn}>
                <Text variant="cover" align="center" accessibilityRole="header">
                    {title}
                </Text>
                {children}
            </View>
        </View>
    );
}

export interface Stat {
    value: string;
    label: string;
    onPress?: () => void;
}

export function Stats({ items }: { items: readonly Stat[] }) {
    return (
        <View style={styles.stats}>
            {items.map((item) => (
                <Pressable
                    key={item.label}
                    onPress={item.onPress}
                    disabled={!item.onPress}
                    accessibilityRole={item.onPress ? "button" : "text"}
                    accessibilityLabel={`${item.value} ${item.label}`}
                    style={{ flex: 1, alignItems: "center" }}
                >
                    <Text
                        variant="number"
                        align="center"
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        style={{ maxWidth: "100%" }}
                    >
                        {item.value}
                    </Text>
                    <View style={styles.statLabel}>
                        <Text variant="caption" tone="soft" align="center" maxScale={CHROME_SCALE}>
                            {item.label}
                        </Text>
                        {item.onPress ? (
                            <Icon icon={icons.chevron} size={11} color={color.soft} />
                        ) : null}
                    </View>
                </Pressable>
            ))}
        </View>
    );
}

export interface TileProps {
    source?: ImageSource | number | string | null;
    placeholder?: string | null;
    name?: string;
    developing?: boolean;
    developingLabel?: string;
    shift?: { x: number; y: number };
    loads?: number;
    onBroken?: (broken: boolean) => void;
    onPress?: () => void;
    accessibilityLabel?: string;
}

export function useTileWidth(): number {
    const { width } = useWindowDimensions();
    return Math.floor((width - grid.side * 2 - grid.gap) / 2);
}

export function Tile({
    source = null,
    placeholder = null,
    name,
    developing = false,
    developingLabel,
    shift = { x: 0, y: 0 },
    loads = 0,
    onBroken,
    onPress,
    accessibilityLabel,
}: TileProps) {
    const width = useTileWidth();
    const label = developingLabel ?? t("event.developing");
    return (
        <Pressable
            onPress={onPress}
            disabled={!onPress}
            accessibilityRole={onPress ? "button" : "image"}
            accessibilityLabel={accessibilityLabel ?? (developing ? label : name)}
            style={[styles.tile, { width }]}
        >
            {source !== null ? (
                <PhotoImage
                    source={source}
                    loads={loads}
                    onBroken={onBroken}
                    style={[
                        StyleSheet.absoluteFill,
                        developing
                            ? {
                                  transform: [
                                      { scale: 1.5 },
                                      { translateX: shift.x },
                                      { translateY: shift.y },
                                  ],
                              }
                            : null,
                    ]}
                    contentFit="cover"
                    transition={150}
                    placeholder={hashSource(placeholder)}
                    {...(developing ? { blurRadius: DEVELOPING_BLUR } : {})}
                />
            ) : null}
            {developing ? (
                <View style={[StyleSheet.absoluteFill, styles.developing]}>
                    <Text serif italic style={styles.developingText}>
                        {label}
                    </Text>
                </View>
            ) : name ? (
                <>
                    <Scrim stops={TILE_SHADE} />
                    <Text
                        serif
                        italic
                        style={styles.tileName}
                        numberOfLines={1}
                        maxScale={CHROME_SCALE}
                    >
                        {name}
                    </Text>
                </>
            ) : null}
        </Pressable>
    );
}

const TILE_SHADE = [
    [0.55, 0],
    [1, 0.6],
] as const satisfies readonly [number, number][];

const DEVELOPING_BLUR = Platform.OS === "web" ? 18 : 42;

interface Confirmation {
    title: string;
    body: string;
    action: string;
    onConfirm: () => void;
}

let pendingConfirm: Confirmation | null = null;
const confirmListeners = new Set<() => void>();

function setConfirm(next: Confirmation | null): void {
    pendingConfirm = next;
    for (const listener of confirmListeners) listener();
}

export function confirm(title: string, body: string, action: string, onConfirm: () => void): void {
    haptic("warning");
    if (Platform.OS === "web") {
        setConfirm({ title, body, action, onConfirm });
        return;
    }
    Alert.alert(
        title,
        body,
        [
            { text: t("common.cancel"), style: "cancel" },
            { text: action, style: "destructive", onPress: onConfirm },
        ],
        { cancelable: true },
    );
}

export function ConfirmHost() {
    const asking = useSyncExternalStore(
        (listener) => {
            confirmListeners.add(listener);
            return () => {
                confirmListeners.delete(listener);
            };
        },
        () => pendingConfirm,
        () => pendingConfirm,
    );
    const close = () => setConfirm(null);
    return (
        <ModalSheet visible={asking !== null} onClose={close}>
            {asking ? (
                <View style={{ gap: space.m }}>
                    <Text variant="heading" accessibilityRole="header">
                        {asking.title}
                    </Text>
                    <Text tone="ash">{asking.body}</Text>
                    <View style={{ gap: space.s, marginTop: space.s }}>
                        <Button
                            label={asking.action}
                            onPress={() => {
                                close();
                                asking.onConfirm();
                            }}
                        />
                        <Button label={t("common.cancel")} variant="dark" onPress={close} />
                    </View>
                </View>
            ) : null}
        </ModalSheet>
    );
}

export function Notice({ children }: { children: string }) {
    useAnnounce(children);
    return (
        <View style={styles.notice}>
            <Icon icon={icons.warning} size={17} color={color.paper} />
            <Text
                variant="small"
                align="center"
                style={{ flexShrink: 1 }}
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
            >
                {children}
            </Text>
        </View>
    );
}

export interface ToastAction {
    label: string;
    run: () => void;
}

interface ToastMessage {
    id: number;
    text: string;
    action: ToastAction | undefined;
}

let toast: ToastMessage | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let toastId = 0;
const toastListeners = new Set<() => void>();

/** Mounted hosts, newest last. Only the newest shows the toast, so one inside a Modal is seen. */
let toastHosts: number[] = [];
let lastToastHost = 0;

function setToast(next: ToastMessage | null): void {
    toast = next;
    for (const listener of toastListeners) listener();
}

export function showToast(text: string, action?: ToastAction): void {
    if (toastTimer) clearTimeout(toastTimer);
    toastId += 1;
    setToast({ id: toastId, text, action });
    toastTimer = setTimeout(() => setToast(null), action ? 5000 : 3000);
}

export function hideToast(): void {
    if (toastTimer) clearTimeout(toastTimer);
    setToast(null);
}

export function ToastHost() {
    const insets = useSafeAreaInsets();
    const [host] = useState(() => (lastToastHost += 1));
    useEffect(() => {
        toastHosts.push(host);
        setToast(toast);
        return () => {
            toastHosts = toastHosts.filter((other) => other !== host);
            setToast(toast);
        };
    }, [host]);
    const shown = () => (toastHosts.at(-1) === host ? toast : null);
    const current = useSyncExternalStore(
        (listener) => {
            toastListeners.add(listener);
            return () => {
                toastListeners.delete(listener);
            };
        },
        shown,
        shown,
    );
    const still = useReduceMotion();
    useAnnounce(current?.text);
    if (!current) return null;
    // High enough to leave a photo's name and buttons clear.
    const bottom = Math.max(insets.bottom, space.m) + space.xxxl * 4;
    return (
        <View pointerEvents="box-none" style={[styles.toastWrap, { bottom }]}>
            <Animated.View
                key={current.id}
                {...(still ? {} : { entering: FadeIn.duration(180) })}
                exiting={FadeOut.duration(180)}
                style={styles.toast}
            >
                <Text
                    variant="small"
                    style={{ flexShrink: 1 }}
                    accessibilityRole="alert"
                    accessibilityLiveRegion="polite"
                >
                    {current.text}
                </Text>
                {current.action ? (
                    <Pressable
                        onPress={() => {
                            hideToast();
                            current.action?.run();
                        }}
                        accessibilityRole="button"
                        hitSlop={10}
                    >
                        <Text variant="small" weight="semibold">
                            {current.action.label}
                        </Text>
                    </Pressable>
                ) : null}
            </Animated.View>
        </View>
    );
}

export interface RowProps {
    label: string;
    value?: string;
    icon?: PhosphorIcon;
    onPress?: () => void;
    destructive?: boolean;
    disabled?: boolean;
    note?: string;
}

export function Row({ label, value, icon, onPress, destructive, disabled, note }: RowProps) {
    const glyph = destructive ? icons.trash : icon;
    return (
        <Pressable
            onPress={onPress}
            disabled={disabled || !onPress}
            accessibilityRole={onPress ? "button" : "text"}
            accessibilityState={{ disabled: Boolean(disabled) }}
            accessibilityLabel={[label, value, note].filter(Boolean).join(", ")}
            style={({ pressed }) => [styles.groupRow, { opacity: pressed ? 0.7 : 1 }]}
        >
            {glyph ? <Icon icon={glyph} color={disabled ? color.faint : color.paper} /> : null}
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text tone={disabled ? "faint" : "paper"}>{label}</Text>
                {note ? (
                    <Text variant="small" tone="ash">
                        {note}
                    </Text>
                ) : null}
            </View>
            {value ? <Text tone="ash">{value}</Text> : null}
            {onPress && !destructive ? (
                <Icon icon={icons.chevron} size={16} color={color.ash} />
            ) : null}
        </Pressable>
    );
}

export function RowGroup({ children }: { children: ReactNode }) {
    return (
        <View style={styles.group}>
            {Children.toArray(children).map((row, i) => (
                <Fragment key={isValidElement(row) ? row.key : i}>
                    {i > 0 ? <View style={styles.rule} /> : null}
                    {row}
                </Fragment>
            ))}
        </View>
    );
}

export function photoSource(url: string, id: string, size: "thumb" | "full"): ImageSource {
    return { uri: url, cacheKey: `${id}:${size}` };
}

export function hashSource(hash: string | null | undefined): ImageSource | null {
    return hash ? { thumbhash: hash } : null;
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: color.night },
    button: {
        minHeight: 56,
        paddingVertical: 12,
        borderRadius: 18,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 9,
        paddingHorizontal: 18,
    },
    buttonCompact: { minHeight: 48, paddingVertical: 10, borderRadius: radius.control },
    iconButton: {
        width: 48,
        height: 48,
        borderRadius: 15,
        alignItems: "center",
        justifyContent: "center",
    },
    segmented: {
        flexDirection: "row",
        backgroundColor: color.surface,
        borderRadius: 15,
        padding: 4,
    },
    segment: {
        flex: 1,
        justifyContent: "center",
        paddingVertical: 11,
        paddingHorizontal: 4,
        borderRadius: 12,
    },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingVertical: 17,
        paddingHorizontal: 18,
        borderRadius: 18,
        backgroundColor: color.surface,
        borderWidth: 1.5,
        borderColor: "transparent",
    },
    tag: {
        paddingVertical: 3,
        paddingHorizontal: 8,
        borderRadius: 7,
        backgroundColor: color.candle,
    },
    toggle: { width: 51, height: 31, borderRadius: 16, padding: 2 },
    knob: { width: 27, height: 27, borderRadius: 14 },
    sliderHit: { height: 44, justifyContent: "center", marginHorizontal: 6, marginTop: 4 },
    sliderTrack: { height: 5, borderRadius: 3, backgroundColor: color.track },
    sliderFill: {
        position: "absolute",
        left: 0,
        top: 0,
        bottom: 0,
        borderRadius: 3,
        backgroundColor: color.paper,
    },
    sliderThumb: {
        position: "absolute",
        top: -11.5,
        width: 28,
        height: 28,
        marginLeft: -14,
        borderRadius: 14,
        backgroundColor: color.white,
        shadowColor: "#000",
        shadowOpacity: 0.5,
        shadowRadius: 5,
        shadowOffset: { width: 0, height: 2 },
        elevation: 4,
    },
    ticks: { height: 17, marginHorizontal: 6, marginTop: 2 },
    tick: { position: "absolute", top: 0, width: 40, marginLeft: -20, alignItems: "center" },
    progress: { flexDirection: "row", gap: 5 },
    progressBar: {
        flex: 1,
        height: 3.5,
        borderRadius: 2,
        overflow: "hidden",
        backgroundColor: color.track,
    },
    progressFill: { height: "100%", backgroundColor: color.paper },
    label: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "baseline",
        marginTop: 26,
        marginBottom: 10,
    },
    keyValue: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 16,
        paddingVertical: 17,
        ...divider,
    },
    field: {
        fontFamily: serifFamily(34),
        fontSize: 34,
        lineHeight: 39,
        letterSpacing: -0.34,
        color: color.paper,
        paddingTop: 8,
        paddingBottom: 14,
        paddingHorizontal: 0,
        borderBottomWidth: 1,
        borderBottomColor: color.rule,
    },
    input: {
        fontFamily: SANS.regular,
        fontSize: 17,
        // Set rather than left out: iOS keeps the spacing of a field that had some (the sign-in
        // code) on the next field's placeholder unless it is given a new value.
        letterSpacing: 0,
        color: color.paper,
        height: 56,
        paddingHorizontal: 18,
        borderRadius: 18,
        backgroundColor: color.surface,
    },
    backdrop: { backgroundColor: "rgba(0, 0, 0, 0.55)" },
    fill: { flex: 1 },
    sheetPlace: { flex: 1, justifyContent: "flex-end" },
    // A taller strip than the handle to grab, without moving anything in the sheet.
    grabZone: {
        alignSelf: "stretch",
        alignItems: "center",
        marginTop: -12,
        paddingTop: 12,
        marginBottom: -14,
        paddingBottom: 14,
    },
    sheet: {
        marginHorizontal: 10,
        borderRadius: 52,
        backgroundColor: color.sheet,
        paddingTop: 12,
        paddingHorizontal: 24,
        paddingBottom: 40,
        gap: 14,
    },
    grab: {
        width: 40,
        height: 5,
        borderRadius: 3,
        backgroundColor: color.rule,
        alignSelf: "center",
        marginBottom: 6,
    },
    coverIn: { position: "absolute", left: 0, right: 0, bottom: 10, paddingHorizontal: 28 },
    stats: { flexDirection: "row", marginTop: 20 },
    notice: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: space.s,
        marginVertical: 10,
    },
    toastWrap: { position: "absolute", left: space.l, right: space.l, alignItems: "center" },
    toast: {
        flexDirection: "row",
        alignItems: "center",
        gap: space.l,
        paddingVertical: space.m,
        paddingHorizontal: space.l,
        borderRadius: radius.control,
        backgroundColor: color.raised,
        maxWidth: 480,
    },
    group: { backgroundColor: color.surface, borderRadius: radius.row, paddingHorizontal: space.l },
    groupRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: space.m,
        minHeight: 52,
        paddingVertical: space.m,
    },
    rule: divider,
    statLabel: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 },
    tile: {
        aspectRatio: 3 / 4,
        borderRadius: 16,
        overflow: "hidden",
        backgroundColor: color.tile,
    },
    developing: {
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "rgba(13, 13, 13, 0.15)",
    },
    developingText: { fontSize: 20, lineHeight: 24, color: "rgba(255, 255, 255, 0.85)" },
    tileName: {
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

declare const require: MetroAsset;

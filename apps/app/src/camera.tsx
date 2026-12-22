import { FILM_SHADER, flatUniforms, lookUniforms, type LookId } from "@linger/core/film";
import { FilterMode, MipmapMode, Skia, TileMode } from "@shopify/react-native-skia";
import { Asset } from "expo-asset";
import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, Platform, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import {
    CommonResolutions,
    VisionCamera,
    useCameraDevice,
    useCameraPermission,
    usePhotoOutput,
    type Frame,
} from "react-native-vision-camera";
import {
    SkiaCamera,
    type SkiaCameraRef,
    type SkiaOnFrameState,
} from "react-native-vision-camera-skia";

import { t } from "@/copy";
import { DEMO_PHOTOS } from "@/demo";
import { LookImage } from "@/look";
import { report } from "@/monitoring";
import { CameraFrame, useCameraEvent, type Capture, type FlashMode, type Lens } from "@/shutter";

const MAX_EDGE = 2048;
const THUMB_EDGE = 192;
const MAX_PINCH_ZOOM = 8;
const UNSUPPORTED_FORMAT = /format .*not supported/i;

const effect = Skia.RuntimeEffect.Make(FILM_SHADER);
const paint = Skia.Paint();

export function CameraScreen() {
    const event = useCameraEvent();
    const [focused, setFocused] = useState(true);
    useFocusEffect(
        useCallback(() => {
            setFocused(true);
            return () => setFocused(false);
        }, []),
    );
    const lens = useNativeLens(event.look, focused);
    return <CameraFrame event={event} lens={lens} />;
}

function useHasCamera(): boolean | undefined {
    const [has, setHas] = useState<boolean>();
    useEffect(() => {
        let live = true;
        VisionCamera.createDeviceFactory()
            .then((factory) => {
                if (live) setHas(factory.cameraDevices.length > 0);
            })
            .catch(() => {
                if (live) setHas(false);
            });
        return () => {
            live = false;
        };
    }, []);
    return has;
}

export interface CameraAccess {
    granted: boolean;
    canAsk: boolean;
    request: () => Promise<boolean>;
    openSettings: () => void;
}

export function useCameraAccess(): CameraAccess {
    const permission = useCameraPermission();
    return {
        granted: permission.hasPermission,
        canAsk: permission.canRequestPermission,
        request: permission.requestPermission,
        openSettings: () => {
            Linking.openSettings().catch(() => null);
        },
    };
}

function directory(name: string): Directory {
    const dir = new Directory(Paths.document, name);
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    return dir;
}

const asUri = (path: string) => (path.startsWith("file:") ? path : `file://${path}`);

async function keep(source: File, folder: string, move: boolean): Promise<string> {
    const target = new File(directory(folder), `${randomUUID()}.jpg`);
    if (move) await source.move(target);
    else await source.copy(target);
    return target.uri;
}

function fit(width: number, height: number, edge: number): { width: number; height: number } {
    const scale = Math.min(1, edge / Math.max(width, height));
    return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

function useNativeLens(look: LookId, active: boolean): Lens {
    const access = useCameraAccess();
    const hasCamera = useHasCamera();
    // A ref, not state: the camera hands over a new handle on every render, and keeping each one
    // in state would render again without end. A tap is state, so the focus runs in an effect.
    const camera = useRef<SkiaCameraRef>(null);
    const [tap, setTap] = useState<{ x: number; y: number } | null>(null);
    const [position, setPosition] = useState<"back" | "front">("back");
    const device = useCameraDevice(
        position,
        position === "back" ? { physicalDevices: ["ultra-wide-angle", "wide-angle"] } : undefined,
    );
    const photos = usePhotoOutput({
        targetResolution: CommonResolutions.QHD_4_3,
        containerFormat: "jpeg",
        quality: 0.9,
    });
    const [wide, setWide] = useState(false);
    const [sample, setSample] = useState(0);
    // Android's native format is the zero-copy path, but some cameras can't analyse frames in it
    // (the emulator refuses PRIVATE at 1280x720), so that error moves the preview to YUV once.
    const [format, setFormat] = useState<"native" | "yuv">(
        Platform.OS === "android" ? "native" : "yuv",
    );

    const demo = hasCamera === false && __DEV__ && access.granted;
    const normalZoom = device?.zoomLensSwitchFactors[0] ?? 1;
    const minZoom = device?.minZoom ?? 1;
    const maxZoom = Math.min(device?.maxZoom ?? 1, normalZoom * MAX_PINCH_ZOOM);
    const hasWide = device !== undefined && minZoom < normalZoom;
    const zoom = useSharedValue(normalZoom);
    const pinchStart = useSharedValue(normalZoom);

    useEffect(() => {
        zoom.set(hasWide && wide ? minZoom : normalZoom);
    }, [hasWide, wide, minZoom, normalZoom, zoom]);

    const uniforms = useMemo(() => flatUniforms(lookUniforms(look, 1, 1)).slice(2), [look]);

    const onFrame = useCallback(
        (frame: Frame, render: (draw: (state: SkiaOnFrameState) => void) => void) => {
            "worklet";
            render(({ canvas, frameTexture }) => {
                if (!effect) {
                    canvas.drawImage(frameTexture, 0, 0);
                    return;
                }
                const image = frameTexture.makeShaderOptions(
                    TileMode.Clamp,
                    TileMode.Clamp,
                    FilterMode.Linear,
                    MipmapMode.None,
                );
                const shader = effect.makeShaderWithChildren(
                    [frameTexture.width(), frameTexture.height(), ...uniforms],
                    [image],
                );
                paint.setShader(shader);
                canvas.drawImage(frameTexture, 0, 0, paint);
            });
            frame.dispose();
        },
        [uniforms],
    );

    const gestures = useMemo(
        () =>
            Gesture.Simultaneous(
                Gesture.Pinch()
                    .onStart(() => {
                        pinchStart.set(zoom.get());
                    })
                    .onUpdate((e) => {
                        zoom.set(Math.min(maxZoom, Math.max(minZoom, pinchStart.get() * e.scale)));
                    }),
                Gesture.Tap()
                    .runOnJS(true)
                    .onEnd((e) => setTap({ x: e.x, y: e.y })),
            ),
        [maxZoom, minZoom, pinchStart, zoom],
    );

    useEffect(() => {
        if (tap) camera.current?.focusTo(tap).catch(() => null);
    }, [tap]);

    if (demo) {
        const source = DEMO_PHOTOS[sample % DEMO_PHOTOS.length] ?? DEMO_PHOTOS[0] ?? 0;
        return {
            view: <LookImage source={source} look={look} style={StyleSheet.absoluteFill} />,
            async capture(): Promise<Capture> {
                const [asset] = await Asset.loadAsync(source);
                if (!asset?.localUri) throw new Error("The sample photo isn't available.");
                setSample((n) => n + 1);
                const file = new File(asset.localUri);
                return {
                    uri: await keep(file, "uploads", false),
                    thumb: await keep(file, "thumbs", false),
                };
            },
            flash: "flash",
            zoom: { wide, available: true, set: setWide },
            flip: { available: true, run: () => setSample((n) => n + 1) },
            demo: true,
            blocked: null,
        };
    }

    const blocked: Lens["blocked"] =
        hasCamera === false && access.granted
            ? { message: t("camera.none") }
            : !access.granted
              ? access.canAsk
                  ? {
                        message: t("join.cameraBody"),
                        action: {
                            label: t("join.cameraAllow"),
                            run: () => {
                                access.request().catch(() => null);
                            },
                        },
                    }
                  : {
                        message: t("join.cameraDenied"),
                        action: { label: t("join.openSettings"), run: access.openSettings },
                    }
              : null;

    const front = position === "front";

    return {
        view:
            device && access.granted ? (
                <GestureDetector gesture={gestures}>
                    <View style={StyleSheet.absoluteFill} collapsable={false}>
                        <SkiaCamera
                            ref={camera}
                            style={StyleSheet.absoluteFill}
                            device={device}
                            isActive={active}
                            outputs={[photos]}
                            zoom={zoom}
                            onFrame={onFrame}
                            onError={(error) => {
                                if (format === "native" && UNSUPPORTED_FORMAT.test(error.message)) {
                                    setFormat("yuv");
                                } else report(error);
                            }}
                            pixelFormat={format}
                            enablePreviewSizedOutputBuffers
                        />
                    </View>
                </GestureDetector>
            ) : null,
        async capture(flash: FlashMode): Promise<Capture> {
            const photo = await photos.capturePhoto(
                {
                    flashMode: device?.hasFlash && !front ? flash : "off",
                    enableShutterSound: true,
                },
                {},
            );
            try {
                const image = await photo.toImageAsync();
                const full = fit(image.width, image.height, MAX_EDGE);
                const small = fit(image.width, image.height, THUMB_EDGE);
                const [resized, thumb] = await Promise.all([
                    image.resizeAsync(full.width, full.height),
                    image.resizeAsync(small.width, small.height),
                ]);
                const [fullPath, thumbPath] = await Promise.all([
                    resized.saveToTemporaryFileAsync("jpg", 85),
                    thumb.saveToTemporaryFileAsync("jpg", 80),
                ]);
                return {
                    uri: await keep(new File(asUri(fullPath)), "uploads", true),
                    thumb: await keep(new File(asUri(thumbPath)), "thumbs", true),
                };
            } finally {
                photo.dispose();
            }
        },
        flash: front ? "screen" : device?.hasFlash ? "flash" : "none",
        zoom: { wide, available: hasWide, set: setWide },
        flip: {
            available: true,
            run: () => {
                setWide(false);
                setPosition((p) => (p === "back" ? "front" : "back"));
            },
        },
        demo: false,
        blocked,
    };
}

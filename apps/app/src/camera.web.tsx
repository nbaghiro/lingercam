import { Asset } from "expo-asset";
import { useEffect, useRef, useState, type RefObject } from "react";
import { StyleSheet, View } from "react-native";

import { joinLink } from "@/api";
import { t } from "@/copy";
import { DEMO_PHOTOS } from "@/demo";
import { copyLink } from "@/invite";
import { showToast } from "@/ui";
import { LookImage, LookVignette, lookFilter } from "@/look.web";
import {
    CameraFrame,
    needsCamera,
    useCameraEvent,
    type Capture,
    type FlashMode,
    type Lens,
} from "@/shutter";

const MAX_EDGE = 1600;
const THUMB_EDGE = 192;

const VIDEO: MediaTrackConstraints = {
    width: { ideal: 2048 },
    height: { ideal: 2048 },
};

export function CameraScreen() {
    useEffect(() => {
        if (!__DEV__ && "serviceWorker" in navigator) {
            navigator.serviceWorker
                .register("/offline.js", { type: "module", scope: "/" })
                .catch(() => null);
        }
    }, []);
    const event = useCameraEvent();
    const lens = useWebLens(event);
    return <CameraFrame event={event} lens={lens} />;
}

export type Browser = "safari" | "chrome" | "other";

export interface CameraAccess {
    granted: boolean | undefined;
    canAsk: boolean;
    request: () => Promise<boolean>;
    openSettings: () => void;
    // Set inside an app's own browser, where the camera rarely opens: the browser to open instead.
    openIn: Browser | null;
}

// Apps that open links in their own web view. Their camera access fails or never asks.
const IN_APP =
    /Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|Orca-Android|WhatsApp|Snapchat|musical_ly|BytedanceWebview|TikTok|LinkedInApp|Pinterest|MicroMessenger|Threads|Barcelona|\bLine\/|; wv\)/;

export function inAppBrowser(agent: string, installed: boolean): Browser | null {
    const apple = /iPhone|iPad|iPod/.test(agent);
    // A plain iOS web view has no Safari token; Safari, Chrome and Firefox on iOS all do. So does
    // a site added to the Home Screen, which runs on its own and can use the camera.
    const webView = apple && !installed && !/Safari\//.test(agent);
    if (!IN_APP.test(agent) && !webView) return null;
    if (apple) return "safari";
    return /Android/.test(agent) ? "chrome" : "other";
}

function installed(): boolean {
    return (
        ("standalone" in navigator && navigator.standalone === true) ||
        window.matchMedia?.("(display-mode: standalone)").matches === true
    );
}

const OPEN_IN =
    typeof window === "undefined" ? null : inAppBrowser(navigator.userAgent, installed());

function copyJoinLink(code: string): void {
    copyLink(joinLink(code))
        .then(() => showToast(t("common.copied")))
        .catch(() => showToast(t("common.copyFailed")));
}

function blockedReason(error: unknown): "denied" | "busy" | "none" {
    const name = error instanceof DOMException ? error.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") return "denied";
    // A camera that's there but won't start, most often because another app is using it.
    if (name === "NotReadableError" || name === "AbortError") return "busy";
    return "none";
}

type PermissionValue = "granted" | "denied" | "prompt" | "unknown";

let handed: MediaStream | null = null;
let handedTimer: ReturnType<typeof setTimeout> | undefined;

function stopStream(stream: MediaStream): void {
    for (const track of stream.getTracks()) track.stop();
}

function handOver(stream: MediaStream): void {
    if (handed) stopStream(handed);
    handed = stream;
    if (handedTimer) clearTimeout(handedTimer);
    handedTimer = setTimeout(() => {
        if (handed) stopStream(handed);
        handed = null;
    }, 30_000);
}

function takeHanded(): MediaStream | null {
    const stream = handed;
    handed = null;
    if (handedTimer) clearTimeout(handedTimer);
    return stream?.getVideoTracks().some((track) => track.readyState === "live") ? stream : null;
}

export function useCameraAccess(): CameraAccess {
    const [state, setState] = useState<PermissionValue>("unknown");

    useEffect(() => {
        let live = true;
        let current: PermissionStatus | undefined;
        navigator.permissions
            ?.query({ name: "camera" })
            .then((status) => {
                if (!live) return;
                current = status;
                setState(status.state);
                status.onchange = () => {
                    if (live) setState(status.state);
                };
            })
            .catch(() => null);
        return () => {
            live = false;
            if (current) current.onchange = null;
        };
    }, []);

    return {
        granted: state === "granted",
        canAsk: state !== "denied",
        async request() {
            if (!navigator.mediaDevices?.getUserMedia) return true;
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: { ...VIDEO, facingMode: { ideal: "environment" } },
                });
                handOver(stream);
                setState("granted");
                return true;
            } catch (error) {
                // Only a refusal belongs on the join sheet. A missing or busy camera, or one an
                // app's own browser won't give, is the camera screen's to explain.
                if (blockedReason(error) !== "denied" || OPEN_IN) return true;
                setState("denied");
                return false;
            }
        },
        openSettings: () => undefined,
        openIn: OPEN_IN,
    };
}

function toCanvas(
    source: CanvasImageSource,
    width: number,
    height: number,
    edge: number,
    mirror: boolean,
): HTMLCanvasElement {
    const scale = Math.min(1, edge / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is not available.");
    if (mirror) {
        context.translate(canvas.width, 0);
        context.scale(-1, 1);
    }
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
}

function draw(source: CanvasImageSource, width: number, height: number, mirror = false): Capture {
    return {
        uri: toCanvas(source, width, height, MAX_EDGE, mirror).toDataURL("image/jpeg", 0.85),
        thumb: toCanvas(source, width, height, THUMB_EDGE, mirror).toDataURL("image/jpeg", 0.8),
    };
}

async function drawSample(source: number): Promise<Capture> {
    const image = new Image();
    image.src = Asset.fromModule(source).uri;
    await image.decode();
    return draw(image, image.naturalWidth, image.naturalHeight);
}

interface StillCapture {
    takePhoto(settings?: { fillLightMode?: "auto" | "flash" | "off" }): Promise<Blob>;
    getPhotoCapabilities(): Promise<{ fillLightMode?: string[] }>;
}
type StillCaptureClass = new (track: MediaStreamTrack) => StillCapture;

function stillCapture(): StillCaptureClass | undefined {
    return (globalThis as { ImageCapture?: StillCaptureClass }).ImageCapture;
}

async function takeStill(
    track: MediaStreamTrack,
    flash: FlashMode,
    mirror: boolean,
): Promise<Capture | null> {
    const Still = stillCapture();
    if (!Still) return null;
    try {
        const still = new Still(track);
        const modes = (await still.getPhotoCapabilities()).fillLightMode ?? [];
        const wanted = flash === "on" ? "flash" : flash;
        const blob = await still.takePhoto(
            modes.includes(wanted) ? { fillLightMode: wanted } : undefined,
        );
        const bitmap = await createImageBitmap(blob);
        try {
            return draw(bitmap, bitmap.width, bitmap.height, mirror);
        } finally {
            bitmap.close();
        }
    } catch {
        return null;
    }
}

const START_WAIT_MS = 3000;

async function firstFrame(
    video: RefObject<HTMLVideoElement | null>,
): Promise<{ element: HTMLVideoElement; track: MediaStreamTrack }> {
    const deadline = Date.now() + START_WAIT_MS;
    for (;;) {
        const element = video.current;
        const track =
            element?.srcObject instanceof MediaStream
                ? element.srcObject.getVideoTracks()[0]
                : undefined;
        if (element && track && element.videoWidth > 0) return { element, track };
        if (Date.now() > deadline) throw new Error("The camera isn't ready.");
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

type Status = "starting" | "live" | "denied" | "busy" | "none";

function setTorch(track: MediaStreamTrack, on: boolean): Promise<void> {
    const settings: MediaTrackConstraintSet & { torch: boolean } = { torch: on };
    return track.applyConstraints({ advanced: [settings] });
}

function usePageVisible(): boolean {
    const [visible, setVisible] = useState(
        () => typeof document === "undefined" || document.visibilityState !== "hidden",
    );
    useEffect(() => {
        const update = () => setVisible(document.visibilityState !== "hidden");
        document.addEventListener("visibilitychange", update);
        return () => document.removeEventListener("visibilitychange", update);
    }, []);
    return visible;
}

function useWebLens(event: ReturnType<typeof useCameraEvent>): Lens {
    const { look } = event;
    const active = needsCamera(event);
    const video = useRef<HTMLVideoElement | null>(null);
    const visible = usePageVisible();
    const [facing, setFacing] = useState<"environment" | "user">("environment");
    const [stream, setStream] = useState<MediaStream | null>(null);
    const [status, setStatus] = useState<Status>(() =>
        typeof navigator !== "undefined" && "mediaDevices" in navigator ? "starting" : "none",
    );
    const [attempt, setAttempt] = useState(0);
    const [sample, setSample] = useState(0);

    useEffect(() => {
        let live = true;
        const ended = () => {
            if (live) setStatus("busy");
        };
        let opened: MediaStream | null = null;
        if (!active) {
            const unused = takeHanded();
            if (unused) stopStream(unused);
        }
        if (!visible || !active || !("mediaDevices" in navigator)) return;
        const use = (s: MediaStream) => {
            opened = s;
            if (!live) {
                stopStream(s);
                return;
            }
            for (const track of s.getVideoTracks()) track.addEventListener("ended", ended);
            setStream(s);
            setStatus("live");
        };
        const ready = facing === "environment" ? takeHanded() : null;
        if (ready) use(ready);
        else {
            navigator.mediaDevices
                .getUserMedia({ audio: false, video: { ...VIDEO, facingMode: { ideal: facing } } })
                .then(use)
                .catch((error: unknown) => {
                    if (live) setStatus(blockedReason(error));
                });
        }
        return () => {
            live = false;
            if (opened) {
                for (const track of opened.getVideoTracks())
                    track.removeEventListener("ended", ended);
                stopStream(opened);
            }
            setStream(null);
        };
    }, [facing, attempt, visible, active]);

    useEffect(() => {
        const element = video.current;
        if (element && stream) {
            element.srcObject = stream;
            element.play().catch(() => null);
        }
    }, [stream]);

    const track = stream?.getVideoTracks()[0];
    const capabilities = track?.getCapabilities?.();
    const torch = !!capabilities && "torch" in capabilities && capabilities.torch === true;
    const front = facing === "user";

    const demo = status === "none" && __DEV__ && !OPEN_IN;

    if (demo) {
        const source = DEMO_PHOTOS[sample % DEMO_PHOTOS.length] ?? DEMO_PHOTOS[0] ?? 0;
        return {
            view: <LookImage source={source} look={look} style={StyleSheet.absoluteFill} />,
            async capture() {
                const shot = await drawSample(source);
                setSample((n) => n + 1);
                return shot;
            },
            flash: "none",
            zoom: { wide: false, available: false, set: () => undefined },
            flip: { available: true, run: () => setSample((n) => n + 1) },
            demo: true,
            blocked: null,
        };
    }

    return {
        view: (
            <View style={StyleSheet.absoluteFill}>
                <div style={CLIP}>
                    <video
                        ref={video}
                        autoPlay
                        playsInline
                        muted
                        style={{
                            position: "absolute",
                            inset: -1,
                            display: "block",
                            width: "calc(100% + 2px)",
                            height: "calc(100% + 2px)",
                            objectFit: "cover",
                            filter: lookFilter(look),
                            transform: front ? "scaleX(-1)" : undefined,
                        }}
                    />
                    <LookVignette look={look} />
                </div>
            </View>
        ),
        async capture(flash) {
            const { element, track } = await firstFrame(video);
            const still = await takeStill(track, front ? "off" : flash, front);
            if (still) return still;
            const lit = torch && flash === "on";
            if (lit) {
                await setTorch(track, true).catch(() => null);
                await new Promise((resolve) => setTimeout(resolve, 300));
            }
            try {
                return draw(element, element.videoWidth, element.videoHeight, front);
            } finally {
                if (lit) await setTorch(track, false).catch(() => null);
            }
        },
        flash: front ? "screen" : torch ? "flash" : "none",
        zoom: { wide: false, available: false, set: () => undefined },
        flip: {
            available: status === "live",
            run: () => setFacing((f) => (f === "environment" ? "user" : "environment")),
        },
        demo: false,
        blocked:
            OPEN_IN !== null && status !== "starting" && status !== "live"
                ? {
                      message: t("camera.inAppBody", { browser: OPEN_IN }),
                      link: joinLink(event.code),
                      action: { label: t("camera.copyLink"), run: () => copyJoinLink(event.code) },
                  }
                : status === "denied"
                  ? {
                        message: t("camera.webDenied"),
                        action: { label: t("common.retry"), run: () => setAttempt((n) => n + 1) },
                    }
                  : status === "busy"
                    ? {
                          message: t("camera.busy"),
                          action: { label: t("common.retry"), run: () => setAttempt((n) => n + 1) },
                      }
                    : status === "none"
                      ? { message: t("camera.none") }
                      : null,
    };
}

const CLIP = {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    borderRadius: 28,
    clipPath: "inset(0 round 28px)",
    WebkitMaskImage: "-webkit-radial-gradient(white, black)",
    transform: "translateZ(0)",
} as const;

import { requireOptionalNativeModule } from "expo";
import { Asset } from "expo-asset";

interface ShutterSound {
    load(uri: string): void;
    play(): void;
}

const SOUND = require("../assets/shutter.wav");
const native = requireOptionalNativeModule<ShutterSound>("ShutterSound");
let loading: Promise<void> | null = null;

export function prepareShutter(): Promise<void> {
    if (!native) return Promise.resolve();
    loading ??= Asset.fromModule(SOUND)
        .downloadAsync()
        .then((asset) => {
            if (asset.localUri) native.load(asset.localUri);
            else loading = null;
        })
        .catch(() => {
            loading = null;
        });
    return loading;
}

export function playShutter(): void {
    try {
        native?.play();
    } catch {
        loading = null;
    }
}

declare const require: MetroAsset;

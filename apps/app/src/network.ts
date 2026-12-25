import NetInfo, { useNetInfo } from "@react-native-community/netinfo";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { Platform } from "react-native";

// Configuring NetInfo replaces its state and forgets every listener added before, so it is done
// once, here, ahead of the listener below. NetInfo needn't ping an outside server: a connection
// is enough, and Android also says when the network is confirmed to carry traffic.
NetInfo.configure({ reachabilityShouldRun: () => false });

const listeners = new Set<() => void>();

function reconnected(): void {
    for (const listener of listeners) listener();
}

if (Platform.OS === "web") {
    if (typeof window !== "undefined") window.addEventListener("online", reconnected);
} else {
    // Android connects a moment before its network carries traffic, so a try at the first moment
    // can fail; the second moment sends again rather than wait out the backoff.
    let connected: boolean | null = null;
    let confirmed: boolean | null = null;
    NetInfo.addEventListener((state) => {
        const isConnected = state.isConnected === true;
        const isConfirmed = isConnected && state.isInternetReachable === true;
        if ((isConnected && connected === false) || (isConfirmed && confirmed === false)) {
            reconnected();
        }
        connected = isConnected;
        confirmed = isConfirmed;
    });
}

/** Calls `listener` each time the device has a connection again after losing it. */
export function onReconnect(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function useOnReconnect(callback: () => void): void {
    const run = useEffectEvent(callback);
    useEffect(() => onReconnect(() => run()), []);
}

function subscribeBrowser(listener: () => void) {
    if (Platform.OS !== "web") return () => {};
    window.addEventListener("offline", listener);
    window.addEventListener("online", listener);
    return () => {
        window.removeEventListener("offline", listener);
        window.removeEventListener("online", listener);
    };
}

export function useOffline(): boolean {
    const net = useNetInfo();
    const browserOffline = useSyncExternalStore(
        subscribeBrowser,
        () => Platform.OS === "web" && navigator.onLine === false,
        () => false,
    );
    return Platform.OS === "web" ? browserOffline : net.isConnected === false;
}

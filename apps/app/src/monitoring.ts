import * as Sentry from "@sentry/react-native";
import type { ComponentType } from "react";

const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN || undefined;

if (dsn) {
    Sentry.init({
        dsn,
        environment: __DEV__ ? "development" : "production",
        sendDefaultPii: false,
        tracesSampleRate: 0,
    });
}

export function withTracking(root: ComponentType): ComponentType {
    return dsn ? Sentry.wrap(root) : root;
}

export function reportError(error: unknown): void {
    if (dsn) Sentry.captureException(error);
}

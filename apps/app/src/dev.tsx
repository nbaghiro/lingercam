import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { SCREENSHOTS_KEY, api, currentHostId, invalidate, resetDevice, storage } from "@/api";
import { forgetGallery } from "@/gallery";
import { MissingScreen } from "@/missing";
import { Text, color } from "@/ui";

const PERSONAS = ["power", "new", "half", "guest", "out", "expire"] as const;
type Persona = (typeof PERSONAS)[number];

export function DevScreen() {
    const { persona, shots, run } = useLocalSearchParams<{
        persona: string;
        shots?: string;
        run?: string;
    }>();
    if (!__DEV__ || !PERSONAS.includes(persona as Persona)) return <MissingScreen />;
    return <Switch persona={persona as Persona} shots={shots} run={run} />;
}

function Switch({
    persona,
    shots,
    run,
}: {
    persona: Persona;
    shots: string | undefined;
    run: string | undefined;
}) {
    const router = useRouter();
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        if (shots === "1") storage.set(SCREENSHOTS_KEY, "1");
        if (shots === "0") storage.remove(SCREENSHOTS_KEY);
        (async () => {
            if (persona === "expire") {
                await api.auth.endSession();
                if (router.canGoBack()) router.back();
                else router.replace("/");
                return;
            }
            if (currentHostId()) await api.auth.signOut();
            resetDevice();
            if (run) storage.set("maestroRun", run);
            if (persona === "power") await api.auth.demo();
            if (persona === "new" || persona === "half") await api.auth.demo(persona);
            const { codes } = await api.auth.demoGuest(persona !== "guest");
            invalidate("joined");
            // A screen still open can have asked as no one, between the two people.
            for (const code of codes) forgetGallery(code);
            invalidate("joined");
            if (router.canDismiss()) router.dismissAll();
            router.replace("/");
        })().catch((error: unknown) => setProblem(String(error)));
    }, [persona, shots, run, router]);

    return (
        <View style={styles.fill}>
            {problem ? (
                <Text tone="ash">{problem}</Text>
            ) : (
                <ActivityIndicator color={color.paper} />
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
});

import * as Brightness from "expo-brightness";
import { Platform } from "react-native";

export async function brighten(): Promise<() => void> {
    const before = await Brightness.getBrightnessAsync().catch(() => null);
    if (Platform.OS === "ios" && before === null) return () => {};
    await Brightness.setBrightnessAsync(1).catch(() => null);
    return () => {
        // On Android the app only overrides its own window, so handing it back to the system
        // keeps auto-brightness working. iOS sets the whole screen, so it goes back by value.
        if (Platform.OS === "android") {
            Brightness.restoreSystemBrightnessAsync().catch(() => null);
        } else if (before !== null) {
            Brightness.setBrightnessAsync(before).catch(() => null);
        }
    };
}

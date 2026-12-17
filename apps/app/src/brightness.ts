import * as Brightness from "expo-brightness";

export async function brighten(): Promise<() => void> {
    const before = await Brightness.getBrightnessAsync().catch(() => null);
    await Brightness.setBrightnessAsync(1).catch(() => null);
    return () => {
        if (before !== null) Brightness.setBrightnessAsync(before).catch(() => null);
    };
}

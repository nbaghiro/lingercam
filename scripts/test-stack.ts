import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";

async function boot(device: string) {
    const android = device.startsWith("emulator-");
    const embedded = !android && process.env.E2E_IOS_EMBEDDED === "1";
    if (!embedded) {
        const platform = android ? "android" : "ios";
        const manifest = await fetch("http://localhost:8173", {
            headers: { "expo-platform": platform, accept: "application/expo+json" },
        });
        assert(manifest.ok, "Metro manifest unavailable");
        const data: unknown = await manifest.json();
        assert(data && typeof data === "object" && "launchAsset" in data);
        const asset = data.launchAsset;
        assert(
            asset && typeof asset === "object" && "url" in asset && typeof asset.url === "string",
        );
        const url = new URL(asset.url);
        assert(["localhost", "127.0.0.1"].includes(url.hostname), "Expected loopback Metro bundle");
        const bundle = await fetch(url);
        assert(bundle.ok, "Native bundle failed to compile");
        await bundle.arrayBuffer();
    }
    mkdirSync("test-results", { recursive: true });
    try {
        if (android) {
            execFileSync("adb", ["-s", device, "shell", "pm", "clear", "app.lingercam"]);
            if (process.env.GITHUB_ACTIONS) execFileSync("adb", ["-s", device, "logcat", "-c"]);
        }
        execFileSync(
            "maestro",
            [
                "--device",
                device,
                "test",
                "--format",
                "junit",
                "--output",
                "test-results/launch.xml",
                "--flatten-debug-output",
                "--debug-output",
                "test-results/boot",
                ...(embedded ? ["-e", "EMBEDDED_IOS=1"] : []),
                "apps/app/flows/open.yaml",
            ],
            { timeout: android ? 240_000 : 420_000, stdio: "inherit" },
        );
    } catch (error) {
        const path = "test-results/launch.png";
        if (android) {
            const shot = execFileSync("adb", ["-s", device, "exec-out", "screencap", "-p"], {
                maxBuffer: 12_000_000,
            });
            writeFileSync(path, shot);
            execFileSync(
                "adb",
                [
                    "-s",
                    device,
                    "logcat",
                    "-d",
                    "-t",
                    "80",
                    "-s",
                    "AndroidRuntime:E",
                    "ReactNativeJS:E",
                ],
                { stdio: "inherit" },
            );
        } else execFileSync("xcrun", ["simctl", "io", device, "screenshot", path]);
        throw error;
    }
}

export default async function lockTestStack() {
    const lock = createServer((socket) => socket.destroy());
    lock.listen(8180, "127.0.0.1");
    try {
        await once(lock, "listening");
    } catch (cause) {
        throw new Error(
            "The LingerCam test stack is busy. Browser and native runs share accounts, rate limits and storage on this machine.",
            { cause },
        );
    }
    if (process.env.E2E_BOOTSTRAP && process.env.E2E_NATIVE) {
        try {
            await boot(process.env.E2E_NATIVE);
        } catch (error) {
            lock.close();
            throw error;
        }
    }
    return () => {
        lock.close();
    };
}

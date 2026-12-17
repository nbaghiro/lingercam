import { cpSync } from "node:fs";
import { defineConfig } from "astro/config";

const photos = new URL("./public/photos/", import.meta.url);
cpSync(new URL("../../brand/photos/", import.meta.url), photos, { recursive: true });
cpSync(new URL("p-hug.jpg", photos), new URL("b-hug.jpg", photos));
cpSync(new URL("p-hero.jpg", photos), new URL("b-laugh.jpg", photos));

export default defineConfig({
    site: "https://lingercam.app",
    output: "static",
    trailingSlash: "always",
    server: { host: "127.0.0.1", port: 8170 },
    devToolbar: { enabled: false },
});

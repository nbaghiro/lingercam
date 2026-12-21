import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const dir = new URL("./dist/.well-known/", import.meta.url);
const appleFile = new URL("apple-app-site-association", dir);
const androidFile = new URL("assetlinks.json", dir);
const apple = JSON.parse(readFileSync(appleFile, "utf8"));
const android = JSON.parse(readFileSync(androidFile, "utf8"));
const detail = apple.applinks.details[0];
const target = android[0].target;
const release = process.argv.includes("--release");
const team = process.env.APPLE_TEAM_ID;
const certs = process.env.ANDROID_SHA256_FINGERPRINTS;
const validTeam = /^[A-Z0-9]{10}$/;
const fingerprint = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

if (!release && team) {
    if (!validTeam.test(team) || process.env.PERSONAL_TEAM === "1")
        throw new Error("Use the distribution Apple team ID.");
    detail.appIDs = [`${team}.app.lingercam`];
}
if (!release && certs)
    target.sha256_cert_fingerprints = certs.split(",").map((value) => value.trim().toUpperCase());
const hashes = target.sha256_cert_fingerprints;
if (
    target.package_name !== "app.lingercam" ||
    !Array.isArray(hashes) ||
    !hashes.every((hash) => typeof hash === "string" && fingerprint.test(hash)) ||
    (release && hashes.length === 0)
)
    throw new Error(
        "Expected Android signing certificate SHA-256 fingerprints in assetlinks.json.",
    );
if (
    !Array.isArray(detail.appIDs) ||
    detail.appIDs.length !== 1 ||
    !detail.appIDs.every(
        /** @param {unknown} id */ (id) =>
            typeof id === "string" &&
            (release
                ? /^[A-Z0-9]{10}\.app\.lingercam$/
                : /^(?:TEAMID|[A-Z0-9]{10})\.app\.lingercam$/
            ).test(id),
    )
) {
    throw new Error("Expected the Apple distribution team ID in apple-app-site-association.");
}
if (!release) {
    if (team) writeFileSync(appleFile, JSON.stringify(apple, null, 4) + "\n");
    if (certs) writeFileSync(androidFile, JSON.stringify(android, null, 4) + "\n");
}

const dist = new URL("./dist/", import.meta.url);
if (!release && existsSync(new URL("index.html", dist))) {
    const files = readdirSync(dist, { recursive: true, encoding: "utf8" })
        .filter(
            (file) =>
                file === "index.html" ||
                /^(?:_expo|assets)\/.*\.(js|css|woff2?|ttf|otf)$/.test(file),
        )
        .map((file) => "/" + file)
        .sort();
    const worker = stripTypeScriptTypes(
        readFileSync(new URL("./offline.ts", import.meta.url), "utf8"),
    );
    const version = createHash("sha256")
        .update(JSON.stringify(files))
        .update(worker)
        .update(readFileSync(new URL("index.html", dist)))
        .digest("hex");
    writeFileSync(
        new URL("offline.js", dist),
        `const files = ${JSON.stringify(files)}, version = "${version}";\n${worker}`,
    );
}

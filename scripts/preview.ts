import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

const root = resolve("apps/app/dist");
const types: Record<string, string> = {
    ".js": "text/javascript",
    ".json": "application/json",
    ".html": "text/html",
    ".css": "text/css",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
    ".wasm": "application/wasm",
};
const api = process.env.E2E_API_URL ?? "http://localhost:8171";
createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    let file = resolve(root, "." + path);
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        if (/^\/[a-z0-9_-]+$/i.test(path) && !["/settings", "/new"].includes(path)) {
            fetch(`${api}/v1/e${path}/page`)
                .then(async (response) => {
                    res.writeHead(response.status, { "content-type": "text/html" });
                    res.end(await response.text());
                })
                .catch(() => {
                    res.statusCode = 502;
                    res.end();
                });
            return;
        }
        file = resolve(root, "index.html");
    }
    res.setHeader(
        "content-type",
        path === "/.well-known/apple-app-site-association"
            ? "application/json"
            : (types[extname(file)] ?? "application/octet-stream"),
    );
    if (req.url === "/offline.js?upgrade") {
        const script = readFileSync(file, "utf8");
        res.end(script.replace('version = "', 'version = "next-'));
        return;
    }
    res.end(readFileSync(file));
}).listen(Number(new URL(process.env.E2E_APP_URL ?? "http://localhost:8173").port), "localhost");

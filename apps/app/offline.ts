/// <reference lib="webworker" />
export {};

declare const self: ServiceWorkerGlobalScope;
declare const files: string[];
declare const version: string;

const prefix = "lingercam-camera-";
const name = prefix + version;

self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(name).then((cache) => cache.addAll(files)));
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        (async () => {
            for (const key of await caches.keys()) {
                if (key.startsWith(prefix) && key !== name) await caches.delete(key);
            }
            await self.clients.claim();
        })(),
    );
});

self.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin) return;
    const camera = request.mode === "navigate" && /^\/e\/[a-z0-9]+\/camera\/?$/i.test(url.pathname);
    if (!camera && !files.includes(url.pathname)) return;
    event.respondWith(
        fetch(request).catch(async (error: unknown) => {
            const saved = await caches.match(camera ? "/index.html" : url.pathname, {
                cacheName: name,
            });
            if (!saved) throw error;
            return saved;
        }),
    );
});

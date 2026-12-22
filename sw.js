const CACHE_NAME = "machi-unen-kagan-v1";
const APP_SHELL = [
    "./",
    "./index.html",
    "./scenario.js",
    "./scenario2.js",
    "./pwa.js",
    "./manifest.webmanifest",
    "./asset-manifest.json",
    "./icon-192.png",
    "./icon-512.png"
];
const MANIFEST_URL = new URL("./asset-manifest.json", self.location).href;
const cachePromise = caches.open(CACHE_NAME);

function isAppSource(url) {
    return [
        "/index.html",
        "/pwa.js",
        "/scenario.js",
        "/scenario2.js",
        "/asset-manifest.json"
    ].some((suffix) => url.pathname.endsWith(suffix));
}

self.addEventListener("install", (event) => {
    event.waitUntil((async () => {
        const cache = await cachePromise;
        await cache.addAll(APP_SHELL);
        await self.skipWaiting();
    })());
});

self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys
            .filter((key) => key.startsWith("machi-unen-kagan-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key)));
        await self.clients.claim();
    })());
});

async function getAssetManifest() {
    const cache = await cachePromise;
    const response = await cache.match(MANIFEST_URL);
    if (!response) {
        throw new Error("asset-manifest.json is not available in the app cache.");
    }
    return response.json();
}

async function cacheAsset(path) {
    const url = new URL(path, self.location);
    if (url.origin !== self.location.origin || !url.pathname.includes("/assets/")) {
        throw new Error("Refusing to cache an asset outside this app.");
    }

    const cache = await cachePromise;
    const cached = await cache.match(url.href);
    if (cached) return { cached: true };

    const response = await fetch(url.href, { cache: "no-store" });
    if (!response.ok || response.type === "opaque" || response.status !== 200) {
        throw new Error(`Could not download ${url.pathname} (HTTP ${response.status}).`);
    }
    await cache.put(url.href, response);
    return { cached: false };
}

async function getCacheStatus() {
    const manifest = await getAssetManifest();
    const cache = await cachePromise;
    let cachedCount = 0;
    let cachedBytes = 0;
    for (const asset of manifest.assets) {
        if (await cache.match(new URL(asset.url, self.location).href)) {
            cachedCount += 1;
            cachedBytes += asset.bytes;
        }
    }
    return {
        totalCount: manifest.assets.length,
        totalBytes: manifest.totalBytes,
        cachedCount,
        cachedBytes
    };
}

self.addEventListener("message", (event) => {
    const port = event.ports[0];
    if (!port) return;

    event.waitUntil((async () => {
        try {
            if (event.data && event.data.type === "GET_CACHE_STATUS") {
                port.postMessage({ type: "status", status: await getCacheStatus() });
                return;
            }
            if (event.data && event.data.type === "CACHE_ASSET") {
                const result = await cacheAsset(event.data.url);
                port.postMessage({ type: "asset-cached", result });
                return;
            }
            throw new Error("Unknown offline-cache action.");
        } catch (error) {
            port.postMessage({
                type: "error",
                message: error instanceof Error ? error.message : String(error)
            });
        }
    })());
});

async function cachedRangeResponse(request, cachedResponse) {
    const blob = await cachedResponse.blob();
    const range = request.headers.get("range");
    const match = range && range.match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2])) {
        return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${blob.size}` }
        });
    }

    let start;
    let end;
    if (!match[1]) {
        const suffixLength = Number(match[2]);
        start = Math.max(blob.size - suffixLength, 0);
        end = blob.size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), blob.size - 1) : blob.size - 1;
    }
    if (start >= blob.size || end < start) {
        return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${blob.size}` }
        });
    }

    const headers = new Headers(cachedResponse.headers);
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Range", `bytes ${start}-${end}/${blob.size}`);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(blob.slice(start, end + 1), { status: 206, headers });
}

self.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin) return;

    event.respondWith((async () => {
        const cache = await cachePromise;
        if (request.mode === "navigate") {
            try {
                const response = await fetch(request, { cache: "no-cache" });
                if (response.ok) await cache.put(request, response.clone());
                return response;
            } catch (_) {
                return (await cache.match(request)) ||
                    (await cache.match(new URL("./index.html", self.location).href)) ||
                    Response.error();
            }
        }

        if (request.headers.has("range")) {
            try {
                const response = await fetch(request, { cache: "no-cache" });
                if (response.ok) return response;
            } catch (_) {
                // Fall back to the complete cached media file when offline.
            }
            const cached = await cache.match(url.href);
            return cached ? cachedRangeResponse(request, cached) : Response.error();
        }

        if (isAppSource(url)) {
            try {
                const response = await fetch(request, { cache: "no-cache" });
                if (response.ok && response.status === 200) {
                    await cache.put(request, response.clone());
                }
                return response;
            } catch (_) {
                return (await cache.match(request)) || Response.error();
            }
        }

        try {
            const response = await fetch(request, { cache: "no-cache" });
            if (response.ok && response.status === 200) {
                await cache.put(request, response.clone());
            }
            return response;
        } catch (_) {
            return (await cache.match(request)) || Response.error();
        }
    })());
});

// The build supplies version and manifest. A new worker must cache its
// entire shell before it can take over. Let old tabs finish on their
// own revision before deleting its assets.
const prefix = "agex-hub-shell-";
const current = prefix + version;
const files = new Map(Object.entries(manifest).map(([path, hash]) => [
    new URL(path, self.location.origin).href, hash,
]));

self.oninstall = event => {
    const requests = Array.from(files, ([url, hash]) => new Request(url, {
        credentials: "omit", redirect: "error", cache: "no-store", integrity: "sha256-" + hash,
    }));
    event.waitUntil(caches.open(current).then(cache => cache.addAll(requests)));
};

self.onactivate = event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(
        keys.filter(key => key.startsWith(prefix) && key !== current).map(key => caches.delete(key)),
    )));
};

async function serve(request, expected) {
    // CacheStorage can also be written by same-origin pages. Verify the
    // content again before serving code or the document on a cold launch.
    const hit = await caches.match(request.url, { cacheName: current });
    if (hit?.ok) {
        const bytes = await crypto.subtle.digest("SHA-256", await hit.clone().arrayBuffer());
        if (btoa(String.fromCharCode(...new Uint8Array(bytes))) === expected) return hit;
    }
    return fetch(request);
}

self.onfetch = event => {
    const { request } = event;
    const hash = files.get(request.url);
    if (hash && request.method === "GET" && !request.headers.has("authorization")) {
        event.respondWith(serve(request, hash));
    }
};

// The build supplies version and manifest. A new worker must cache its
// entire shell before it can take over. Let old tabs finish on their
// own revision before deleting its assets.
const prefix = "agex-shell-";
const current = prefix + version;
const files = new Map(Object.entries(manifest).map(([path, hash]) => [
    new URL(path, self.location.origin).href, hash,
]));
// How long a page waits for the network before it opens from here.
const PATIENCE = 3000;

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

// CacheStorage can also be written by same-origin pages. Verify the
// content again before serving code or the document on a cold launch.
async function kept(url) {
    const hit = await caches.match(url, { cacheName: current });
    if (!hit?.ok) return;
    const bytes = await crypto.subtle.digest("SHA-256", await hit.clone().arrayBuffer());
    if (btoa(String.fromCharCode(...new Uint8Array(bytes))) === files.get(url)) return hit;
}

// The page comes from the network when there is one, so a deploy shows at
// the next load. The cache is for when there isn't, or it's too slow.
async function page(request, url) {
    const live = fetch(request);
    const late = new Promise(resolve => setTimeout(resolve, PATIENCE));
    const first = await Promise.race([live, late]).catch(() => {});
    if (first?.ok) return first;
    return await kept(url) ?? live;
}

self.onfetch = event => {
    const { request } = event;
    const url = request.url.split("#")[0];
    if (!files.has(url) || request.method !== "GET" || request.headers.has("authorization")) return;
    event.respondWith(request.mode === "navigate" ? page(request, url) : kept(url).then(hit => hit ?? fetch(request)));
};

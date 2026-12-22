/**
 * Studio's page, kept by a service worker (`scripts/shell-worker.js`) so
 * that it opens with no network. Only a production build has one.
 */

const UNAVAILABLE = "Opening Studio offline isn’t available in this browser.";

/** What opening offline waits for, or empty once it works. */
export const offline = $state({ note: "Preparing offline access…" });

/** Call once, as the page starts. */
export async function keepOffline() {
    if (!import.meta.env.PROD) {
        offline.note = "Opening Studio offline needs a production build.";
        return;
    }
    if (!("serviceWorker" in navigator)) {
        offline.note = UNAVAILABLE;
        return;
    }
    try {
        // it fetches the whole build: after what the page itself needs
        if (document.readyState !== "complete") await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
        const registration = await navigator.serviceWorker.register("/worker.js", { scope: "/", updateViaCache: "none" });
        await active(registration);
        offline.note = "";
        await dropOld();
    } catch (error) {
        offline.note = UNAVAILABLE;
        console.warn("Studio won’t open offline:", error);
    }
}

/** @param {ServiceWorkerRegistration} registration @returns {Promise<void>} */
function active(registration) {
    const worker = registration.installing ?? registration.waiting;
    if (registration.active || !worker) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const look = () => {
            if (worker.state === "activated") resolve();
            else if (worker.state === "redundant") reject(new Error("the worker couldn’t be installed"));
        };
        worker.addEventListener("statechange", look);
        look();
    });
}

/** The worker `/hub/` had while it was a page of its own. What's served
 *  in its place now clears up after it, once no tab of it is left. */
async function dropOld() {
    const old = (await navigator.serviceWorker.getRegistrations()).find(({ scope }) => new URL(scope).pathname === "/hub/");
    if (old?.active) return void await old.update();
    // cut short, coming or going, it serves no tab but left its files
    await old?.unregister();
    for (const key of await caches.keys()) if (key.startsWith("agex-hub-shell-")) await caches.delete(key);
}

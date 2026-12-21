import { APPS_ORIGIN, isFromAppFrame, replyToApp } from "../apps-origin.js";
import { hostInit } from "../app-assets.js";

// Installed revisions load a pinned document. Never fall back to srcdoc
// on the Studio origin when its separate origin is unavailable.
export const BOOT_PATH = "/installed/v1/";

/**
 * The caller binds its app-specific bridge to the same frame before
 * mounting. Dispose this listener before changing installations.
 * @param {HTMLIFrameElement} frame
 * @param {Parameters<typeof hostInit>[0]} page
 */
export function mountApp(frame, page) {
    if (APPS_ORIGIN === location.origin) throw new Error("Installed apps require a separate origin");
    /** @param {MessageEvent} event */
    function ready(event) {
        if (!isFromAppFrame(event, frame) || event.data?.type !== "agex-host-ready") return;
        replyToApp(frame, hostInit(page, event.data));
    }
    window.addEventListener("message", ready);
    frame.src = APPS_ORIGIN + BOOT_PATH;
    return () => window.removeEventListener("message", ready);
}

/**
 * A device's end of a Hub agent's `test_app` with `live`
 * (`headless/apps/live.mjs`): it says when the person is using this page, so
 * the Hub picks the device in their hands, and does what the agent asks in
 * the preview here.
 */

import { errorText } from "../errors.js";
import { HIDDEN_NOTE, watchHidden } from "../page-hidden.js";

/** The most often the Hub hears that the person is using the page. */
const USED_MS = 1000;

/**
 * Until the function returned is called.
 *
 * @param {MessagePort} port
 * @param {{
 *   act: (actions: object[], signal: AbortSignal) => Promise<import("@agex-ts/world").ToolOutput>,
 *   app: () => string,
 * }} preview `app` is the fingerprint of the app it shows (`appDigest`)
 */
export function serveLivePort(port, { act, app }) {
    /** @type {Map<string, AbortController>} */
    const running = new Map();
    let said = 0;
    function used() {
        said = Date.now();
        port.postMessage({ type: "used", visible: document.visibilityState === "visible" });
    }
    const touched = () => { if (Date.now() - said >= USED_MS) used(); };
    // A click in the app is in its own page: here the focus goes to its frame.
    const left = () => { if (document.activeElement instanceof HTMLIFrameElement) touched(); };
    const touches = ["pointerdown", "keydown", "focus"];
    for (const name of touches) window.addEventListener(name, touched, true);
    window.addEventListener("blur", left);
    document.addEventListener("visibilitychange", used);

    function close() {
        for (const name of touches) window.removeEventListener(name, touched, true);
        window.removeEventListener("blur", left);
        document.removeEventListener("visibilitychange", used);
        for (const stop of running.values()) stop.abort(new DOMException("The app was closed", "AbortError"));
        running.clear();
        port.onmessage = null;
        port.postMessage({ type: "disconnect" });
        port.close();
    }

    port.onmessage = async ({ data }) => {
        if (data?.closed || data?.type === "disconnect") return close();
        const { type, id, actions } = data ?? {};
        if (type === "stop") return running.get(id)?.abort(new DOMException("Stopped", "AbortError"));
        if (type === "here") return port.postMessage({ type: "answer", id });
        if (type !== "act" || !Array.isArray(actions)) return;
        const stop = new AbortController();
        running.set(id, stop);
        const wasHidden = watchHidden();
        try {
            const output = await act(actions, stop.signal)
                .catch((error) => ({ text: errorText(error), images: [], isError: true }));
            const text = wasHidden() ? `${output.text}\n${HIDDEN_NOTE}` : output.text;
            // Once stopped, the Hub has stopped waiting too.
            if (!stop.signal.aborted) port.postMessage({ type: "answer", id, app: app(), output: { ...output, text } });
        } finally {
            running.delete(id);
        }
    };
    used();
    return close;
}

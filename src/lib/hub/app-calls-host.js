import { HIDDEN, NOT_ALLOWED } from "../app-needs-ask.svelte.js";
import { appAgent } from "../app-tasks.svelte.js";
import { installedAppKey } from "./app-calls.js";

/**
 * Serve a dedicated trusted port for one published revision. The Hub
 * chooses the owning session (for metering and rate limits), checks its
 * grants on every call and only prompts if a host UI can take the answer.
 * Closing the port revokes this route and cancels outstanding work.
 *
 * @param {MessagePort} port
 * @param {import("./app-calls.js").InstalledRevision & {session: string, prompt?: boolean}} publication
 */
export function serveAppCalls(port, publication) {
    const { session, prompt = false } = publication;
    const appKey = installedAppKey(publication);
    const policy = { ask: true, prompt, appKey };
    /** @type {Map<number, AbortController>} */
    const running = new Map();
    let last = 0;
    let closed = false;

    function abortAll() {
        for (const stop of running.values()) stop.abort();
        running.clear();
    }

    function close() {
        if (closed) return;
        closed = true;
        port.onmessage = port.onmessageerror = null;
        port.removeEventListener("close", close);
        abortAll();
        port.postMessage({ type: "disconnect" });
        port.close();
    }

    port.addEventListener("close", close);
    port.onmessageerror = close;
    port.onmessage = async ({ data }) => {
        if (closed) return;
        if (data?.type === "disconnect" || data?.key !== appKey) return close();
        const { type, serial, args } = data;
        if (type === "reset") return abortAll();
        if (type === "cancel") {
            running.get(serial)?.abort();
            running.delete(serial);
            return;
        }
        // Ordered, non-retrying channel. Replaying an old request can
        // never start a second paid call, even after its reply was sent.
        if (!Number.isSafeInteger(serial) || serial <= last) return;
        if (type !== "agex-task" && type !== "agex-model") return close();
        last = serial;
        const stop = new AbortController();
        running.set(serial, stop);
        const signal = stop.signal;
        try {
            let value;
            if (type === "agex-task") {
                value = await appAgent.call(session, args, { ...policy, signal });
            } else {
                await appAgent.model(session, args, {
                    ...policy, signal,
                    onEvent(event) {
                        if (!signal.aborted) port.postMessage({ type: "event", serial, event });
                    },
                });
            }
            if (!signal.aborted) port.postMessage({ type: "end", serial, value: value ?? null, error: null });
        } catch (cause) {
            // Provider diagnostics can contain request details private to the Hub.
            const error = cause instanceof Error && (cause.message === HIDDEN || cause.message === NOT_ALLOWED)
                ? "The Hub owner hasn't allowed this app to use the model."
                : "The Hub could not complete this agent call.";
            if (!signal.aborted) port.postMessage({ type: "end", serial, error });
        } finally {
            running.delete(serial);
        }
    };
    return close;
}

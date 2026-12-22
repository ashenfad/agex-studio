/**
 * What a session's app asks of its Hub, over a port of its own
 * (`RemoteHub.appPort`). Each request gets an answer or an error, and some
 * send events first. The Hub can put a question to the person looking at
 * the app. None is sent again: a call may have cost something.
 */

/** @typedef {{ name: string, message: string, transient?: boolean, description?: string | null }} Failure */
/** @typedef {(args: any, options: { signal: AbortSignal, onEvent: (event: any) => void }) => Promise<unknown>} Handler */
/** The Hub's question about an app's agent calls: may an app from
 *  elsewhere use the model, or may one that calls often go on.
 *  `stopped`: the person said no, and can still let it go on.
 *  @typedef {{ kind: "allow" | "pause" | "stopped", calls: number, model: boolean }} AppQuestion */

export const LOST = "The Hub went offline. The call may have run, so it isn’t sent again.";

/** @param {unknown} error @returns {Failure} */
function failure(error) {
    const e = /** @type {any} */ (error);
    if (!(error instanceof Error)) return { name: "Error", message: String(error) };
    return { name: e.name, message: e.message, transient: e.transient === true, description: e.description ?? null };
}

/**
 * The Hub's end. Closing it stops what it was running.
 * @param {MessagePort} port @param {Record<string, Handler>} handlers
 * @param {{ onClose?: () => void }} [options]
 */
export function serveAppPort(port, handlers, { onClose } = {}) {
    /** @type {Map<number, AbortController>} */
    const running = new Map();
    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        port.onmessage = port.onmessageerror = null;
        for (const stop of running.values()) stop.abort(new DOMException("The app was closed", "AbortError"));
        running.clear();
        port.postMessage({ type: "disconnect" });
        port.close();
        onClose?.();
    }
    port.addEventListener("close", close, { once: true });
    port.onmessageerror = close;
    port.onmessage = async ({ data }) => {
        if (data?.type === "disconnect") return close();
        const { type, serial, args } = data ?? {};
        if (type === "cancel") return running.get(serial)?.abort(new DOMException("Cancelled", "AbortError"));
        if (!Number.isSafeInteger(serial) || running.has(serial)) return close();
        const stop = new AbortController();
        const { signal } = stop;
        running.set(serial, stop);
        /** @param {object} message */
        const post = (message) => { if (!closed) port.postMessage({ serial, ...message }); };
        try {
            if (typeof type !== "string" || !Object.hasOwn(handlers, type)) throw new Error("This Hub can’t do that for an app");
            const value = await handlers[type](args, { signal, onEvent: (event) => { if (!signal.aborted) post({ type: "event", event }); } });
            post({ type: "end", value: value ?? null });
        } catch (error) {
            post({ type: "end", error: failure(error) });
        } finally {
            running.delete(serial);
        }
    };
    return {
        close,
        /** @param {AppQuestion | null} question */
        ask(question) { if (!closed) port.postMessage({ type: "question", question }); },
    };
}

/**
 * The device's end.
 * @param {MessagePort} port
 * @param {{ onQuestion?: (question: AppQuestion | null) => void, onClose?: () => void }} [options]
 */
export function appPortClient(port, { onQuestion, onClose } = {}) {
    let closed = false;
    let next = 0;
    /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void, onEvent?: (event: any) => void }>} */
    const pending = new Map();
    function close() {
        if (closed) return;
        closed = true;
        port.onmessage = port.onmessageerror = null;
        for (const call of pending.values()) call.reject(new Error(LOST));
        pending.clear();
        port.postMessage({ type: "disconnect" });
        port.close();
        onQuestion?.(null);
        onClose?.();
    }
    port.addEventListener("close", close, { once: true });
    port.onmessageerror = close;
    port.onmessage = ({ data }) => {
        if (data?.type === "disconnect") return close();
        if (data?.type === "question") return onQuestion?.(data.question);
        const call = pending.get(data?.serial);
        if (!call) return;
        if (data.type === "event") return call.onEvent?.(data.event);
        pending.delete(data.serial);
        if (!data.error) return call.resolve(data.value);
        const { name, message, transient, description } = data.error;
        call.reject(Object.assign(new Error(message), { name, transient, description }));
    };
    return {
        close,
        /** @param {string} type @param {unknown} [args]
         *  @param {{ signal?: AbortSignal, onEvent?: (event: any) => void }} [options] @returns {Promise<any>} */
        request(type, args = null, { signal, onEvent } = {}) {
            return new Promise((resolve, reject) => {
                if (closed) throw new Error(LOST);
                signal?.throwIfAborted();
                const serial = ++next;
                const stop = () => {
                    pending.delete(serial);
                    if (!closed) port.postMessage({ type: "cancel", serial });
                    reject(signal?.reason);
                };
                const settled = () => signal?.removeEventListener("abort", stop);
                signal?.addEventListener("abort", stop, { once: true });
                port.postMessage({ type, serial, args });
                pending.set(serial, {
                    onEvent,
                    resolve: (value) => { settled(); resolve(value); },
                    reject: (error) => { settled(); reject(error); },
                });
            });
        },
    };
}

import { modelFailure } from "../app-model.js";
import { isFromAppFrame, replyToApp } from "../apps-origin.js";
import { identifier } from "./protocol.js";

/** @typedef {{ hubId: string, appId: string, revision: string }} InstalledRevision */

/** A grant for this published revision. A preview grant, a fork and
 *  another Hub's copy all have different keys.
 *  @param {InstalledRevision} revision */
export function installedAppKey({ hubId, appId, revision }) {
    if (![hubId, appId, revision].every(identifier)) throw new Error("Invalid installed app identity");
    return "installed:" + JSON.stringify([hubId, appId, revision]);
}

/** @typedef {{ id: string, model: boolean }} Pending */

/**
 * One Spoke iframe, pinned to one installation. Give handle the original
 * window events, including bootloader reloads. Only model and task calls
 * leave on the dedicated trusted port. The iframe never receives it.
 *
 * @param {HTMLIFrameElement} frame @param {InstalledRevision} revision
 */
export function appCalls(frame, revision) {
    const key = installedAppKey(revision);
    /** @type {MessagePort | null} */
    let port = null;
    let closed = false;
    let serial = 0;
    /** @type {Map<number, Pending>} */
    const pending = new Map();

    /** @param {Pending} call @param {string | null} error @param {unknown} [value] */
    function finish({ id, model }, error, value = null) {
        replyToApp(frame, model
            ? { type: "agex-model-end", id, error: error ? modelFailure(error) : null }
            : { type: "agex-task-result", id, error, value });
    }

    function disconnect() {
        if (!port) return;
        port.removeEventListener("close", disconnect);
        port.onmessage = port.onmessageerror = null;
        port.postMessage({ type: "disconnect" });
        port.close();
        port = null;
        for (const call of pending.values()) finish(call, "Hub unavailable. The call may have run. It won't be retried.");
        pending.clear();
    }

    return {
        /** @param {MessagePort} link */
        connect(link) {
            if (closed) throw new Error("App closed");
            disconnect();
            port = link;
            link.addEventListener("close", disconnect);
            link.onmessageerror = disconnect;
            link.onmessage = ({ data }) => {
                if (port !== link) return;
                if (data?.type === "disconnect") return disconnect();
                const call = pending.get(data?.serial);
                if (!call) return;
                if (data.type === "event" && call.model) {
                    replyToApp(frame, { type: "agex-model-event", id: call.id, event: data.event });
                } else if (data.type === "end") {
                    pending.delete(data.serial);
                    finish(call, data.error, data.value);
                }
            };
        },

        /** @param {MessageEvent} event */
        handle(event) {
            if (closed || !isFromAppFrame(event, frame)) return false;
            const data = event.data;
            if (data?.type === "agex-host-ready") {
                // Late replies to a replaced document must never reach its successor.
                if (pending.size) port?.postMessage({ type: "reset", key });
                pending.clear();
                return false;
            }
            if (!identifier(data?.id)) return false;
            const { type, id } = data;
            if (type === "agex-model-cancel") {
                for (const [serial, call] of pending) {
                    if (call.model && call.id === id) {
                        pending.delete(serial);
                        port?.postMessage({ type: "cancel", key, serial });
                    }
                }
                return true;
            }
            if (type !== "agex-task" && type !== "agex-model") return false;
            const model = type === "agex-model";
            const call = { id, model };
            if (!port) {
                finish(call, "Hub unavailable offline. Reconnect to use the model.");
                return true;
            }
            for (const other of pending.values()) if (other.id === id && other.model === model) return true;
            // The frame chooses only the call's inputs, never its authority or target.
            const args = model
                ? { messages: data.messages, tools: data.tools, settings: data.settings }
                : { spec: data.spec, inputs: data.inputs };
            try {
                port.postMessage({ type, key, serial: ++serial, args });
                pending.set(serial, call);
            } catch {
                finish(call, "Could not send this call to the Hub.");
            }
            return true;
        },

        disconnect,
        close() {
            closed = true;
            pending.clear();
            disconnect();
        },
    };
}

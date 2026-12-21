import { installedApps } from "../app-catalog.js";
import { answerDb, dbError, mayHaveWritten } from "../app-db-bridge.js";
import { reseedAppPage } from "../app-html.js";
import { checkBag } from "../app-storage.js";
import { isFromAppFrame, replyToApp } from "../apps-origin.js";
import { appCalls } from "./app-calls.js";
import { mountApp } from "./offline-frame.js";

/**
 * The Hub owns the schema. Permit a single read or data manipulation
 * statement per entry. Intentionally conservative even for a semicolon
 * inside a literal (bind values as parameters). The sync driver checks
 * actual changes independently of this early error.
 * @param {unknown} statement
 */
function permitted(statement) {
    const sql = Array.isArray(statement) ? statement[0] : statement;
    return typeof sql === "string" && /^(SELECT|VALUES|INSERT|UPDATE|DELETE|REPLACE|WITH)\b[^;\0]*;?$/i.test(sql.trim());
}

/** @typedef {{ id?: string, db: import("@agex-ts/kvsql/client").DatabaseClient, exclusive: <T>(fn: () => Promise<T>) => Promise<T> }} Replica */

/**
 * Use a fresh iframe per installation. Dispose before removing the
 * iframe. The caller owns the replica and shares its lock with sync.
 * @param {HTMLIFrameElement} frame
 * @param {{ hubId: string, appId: string }} identity
 * @param {Replica} handle
 * @param {{ onWrite?: () => void | Promise<void>, onError?: (error: unknown) => void, callsPort?: MessagePort }} [options]
 */
export async function playInstalled(frame, { hubId, appId }, handle, { onWrite, onError = console.error, callsPort } = {}) {
    const pkg = await installedApps.open(hubId, appId);
    if (!pkg) throw new Error("App is not installed");
    if (handle.id !== undefined && handle.id !== pkg.databaseId) throw new Error("Installed app database mismatch");
    let seed = await installedApps.preferences(hubId, appId);
    const page = reseedAppPage(pkg.page, { seed, writeable: true });
    const calls = appCalls(frame, pkg);
    let generation = 0;
    let closed = false;

    /** @param {Parameters<typeof answerDb>[0]} data */
    async function database(data) {
        const started = generation;
        try {
            const reply = await handle.exclusive(async () => {
                const result = await answerDb(data, async () => {
                    const first = Array.isArray(data.args) ? data.args[0] : null;
                    if ((data.op === "query" && (typeof first !== "string" || !permitted(first))) ||
                        (data.op === "transaction" && (!Array.isArray(first) || !first.every(permitted)))) {
                        throw new Error("Use single SQL statements. Schema changes belong on the Hub.");
                    }
                    // kvCall normally creates its table on first use.
                    // A replica can only use a table the Hub already made.
                    if (data.op === "kv") return new Proxy(handle.db, {
                        get(db, name) {
                            if (name === "query") throw new Error("Initialize the app’s KV store on the Hub first.");
                            if (name === "call") return db.call.bind(db);
                            return Reflect.get(db, name);
                        },
                    });
                    return handle.db;
                });
                if (mayHaveWritten(data, result)) {
                    // The write has committed. A failure recording it must
                    // not invite the app to repeat a successful insertion.
                    try { await onWrite?.(); } catch (error) { onError(error); }
                }
                return result;
            });
            if (!closed && generation === started) replyToApp(frame, reply);
        } catch (error) {
            if (!closed && generation === started) {
                replyToApp(frame, { type: "agex-db-result", id: data.id, value: null, error: dbError(error) });
            }
        }
    }

    /** @param {MessageEvent} event */
    function receive(event) {
        if (!frame.contentWindow || !isFromAppFrame(event, frame)) return;
        const data = event.data;
        if (data?.type === "agex-host-ready") {
            // mountApp's listener sends this page immediately after ours.
            // Reload from the last valid bag even while a save is pending.
            if (generation > 0) Object.assign(page, reseedAppPage(pkg.page, { seed, writeable: true }));
            generation++;
        }
        if (!generation || calls.handle(event)) return;
        switch (data?.type) {
            case "agex-app-storage": {
                const bag = checkBag(data.data);
                if (bag) {
                    seed = bag;
                    void installedApps.savePreferences(hubId, appId, bag).catch(onError);
                }
                break;
            }
            case "agex-db":
                void database(data);
                break;
            case "agex-cache-get":
                replyToApp(frame, { type: "agex-cache-get-result", id: data.id, data: null, error: "Workspace cache unavailable in installed apps" });
                break;
            case "agex-fetch":
                replyToApp(frame, { type: "agex-fetch-result", id: data.id, error: "Secret-backed fetch unavailable in installed apps" });
                break;
            case "agex-notify":
                replyToApp(frame, { type: "agex-notify-result", id: data.id, shown: false, error: "Notifications unavailable in installed apps" });
                break;
        }
    }

    let unmount = () => {};
    function dispose() {
        if (closed) return;
        closed = true;
        window.removeEventListener("message", receive);
        unmount();
        calls.close();
    }
    try {
        if (callsPort) calls.connect(callsPort);
        window.addEventListener("message", receive);
        unmount = mountApp(frame, page);
        // A new link only restores future calls. The live document and
        // its unsaved form state stay mounted across network changes.
        return Object.assign(dispose, { connect: calls.connect, disconnect: calls.disconnect });
    } catch (error) {
        dispose();
        throw error;
    }
}

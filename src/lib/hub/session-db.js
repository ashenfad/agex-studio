import { installedApps } from "../app-catalog.js";
import { answerDb, dbError, mayHaveWritten } from "../app-db-bridge.js";
import { errorText } from "../errors.js";
import { readLocalJson, writeLocalJson } from "../local.js";
import { appPortClient } from "./app-port.js";
import { openReplica } from "./device-replica.js";
import { onDevice } from "./device-sql.js";
import { followDatabase } from "./follow.js";

/** @typedef {import("./remote.js").RemoteHub} RemoteHub */
/** @typedef {ReturnType<typeof appPortClient>} Calls */
/** Which database a session's app uses, as last heard, and whether this
 *  device may have changes the Hub doesn't.
 *  @typedef {{ id: string, unsent?: boolean }} Known */

const PREFIX = "agex-hub-db:";
/** Rows an app writes together go together. */
const SEND_MS = 300;
/** The longest they wait for an app that doesn't pause. */
const MOST_MS = 2000;
/** The Hub's own writes can land while this device syncs. */
const TRIES = 5;
/** How long data that isn't here yet waits for a connection being made. */
const CONNECT_MS = 8000;

const NOT_HERE = "This app’s data isn’t on this device yet. Reconnect to the Hub to get it.";
const TABLES = "Changing the app’s tables needs the Hub. Reconnect and try again.";

/** @param {string} hubId @param {string} session */
const keyOf = (hubId, session) => PREFIX + JSON.stringify([hubId, session]);

/** @param {string} hubId @param {string} session @returns {Known | null} */
const known = (hubId, session) => readLocalJson(keyOf(hubId, session));

/** Whether session `session`'s app may have changes here that the Hub
 *  doesn't. One that keeps no data has none. This opens nothing.
 *  @param {string} hubId @param {string} session */
export const hasUnsent = (hubId, session) => known(hubId, session)?.unsent === true;

/** What this device knows of each of a Hub's sessions' databases.
 *  @param {string} hubId @returns {(Known & { session: string })[]} */
export function knownDbs(hubId) {
    const rows = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(PREFIX)) continue;
        const [hub, session] = JSON.parse(key.slice(PREFIX.length));
        const row = hub === hubId ? known(hubId, session) : null;
        if (row) rows.push({ ...row, session });
    }
    return rows;
}

/**
 * The database of a session's app, on this device. The app reads and
 * writes the copy here, with or without the Hub, and the two sync. What
 * only the Hub may do, changing the tables, goes there and comes back.
 */
export class SessionDb {
    #hubId;
    #session;
    #changed;
    #problem;
    /** @type {{ remote: RemoteHub, calls: Calls } | null} */
    #link = null;
    /** @type {Promise<Awaited<ReturnType<typeof openReplica>>> | null} */
    #opening = null;
    /** One made here rather than for a preview. @type {Calls | null} */
    #own = null;
    /** Settles once the copy has met the Hub's over this connection.
     *  @type {Promise<void> | null} */
    #met = null;
    #leave = () => {};
    /** Told when a connection comes. @type {(() => void)[]} */
    #hoping = [];
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    #timer;
    /** When the first of what waits was written, or 0. */
    #since = 0;
    /** The app has seen the data. */
    #seen = false;
    /** The Hub's revision that the app's data was last level with. */
    #level = "";
    /** The app may have written since. */
    #wrote = false;
    #closed = false;

    /** @param {string} hubId @param {string} session
     *  @param {{ changed?: () => void, problem?: (detail: string) => void }} [told]
     *   `changed`: data the app has read changed elsewhere. `problem`:
     *   why syncing stopped, or empty once it goes again. */
    constructor(hubId, session, { changed = () => {}, problem = () => {} } = {}) {
        this.#hubId = hubId;
        this.#session = session;
        this.#changed = changed;
        this.#problem = problem;
    }

    get #known() { return known(this.#hubId, this.#session); }
    /** @param {Partial<Known>} next */
    #note(next) {
        const now = { .../** @type {Known} */ (this.#known), ...next };
        if (now.id) writeLocalJson(keyOf(this.#hubId, this.#session), now);
    }

    /** Go on over a new connection. @param {RemoteHub} remote @param {Calls} calls */
    connect(remote, calls) {
        this.disconnect();
        this.#link = { remote, calls };
        for (const go of this.#hoping.splice(0)) go();
        // One the app has used here catches up without being asked for.
        if (this.#known || this.#opening) void this.#meet().catch((error) => console.warn("app data sync failed:", error));
    }

    /** @param {RemoteHub} remote */
    connectedTo(remote) { return this.#link?.remote === remote; }

    /** Connect without a preview. @param {RemoteHub} remote */
    async attach(remote) {
        this.#own = appPortClient(await remote.appPort(this.#session));
        this.connect(remote, this.#own);
    }

    disconnect() {
        this.#link = null;
        this.#met = null;
        this.#leave();
        this.#leave = () => {};
    }

    /** The copy here of database `id`. @param {string} id */
    #open(id) {
        this.#opening ??= openReplica({ hubId: this.#hubId, databaseId: id }).catch((error) => {
            this.#opening = null;
            throw error;
        });
        return this.#opening;
    }

    #meet() {
        return this.#met ??= this.#follow().catch((error) => {
            this.#met = null;
            throw error;
        });
    }

    async #follow() {
        const link = this.#link;
        if (!link) throw new Error(NOT_HERE);
        const id = await link.calls.request("database");
        if (this.#known && this.#known.id !== id) await this.#release();
        this.#note({ id });
        const replica = await this.#open(id);
        const port = await link.remote.appPort(this.#session, id);
        if (link !== this.#link || this.#closed) {
            port.close();
            throw new Error(NOT_HERE);
        }
        const first = Promise.withResolvers();
        first.promise.catch(() => {});
        const app = {
            connect: replica.connect,
            status: () => replica.exclusive(replica.state),
            sync: () => replica.exclusive(() => this.#reconcile(replica)),
        };
        const leave = followDatabase(app, port, (result) => {
            first.resolve(undefined);
            if (result.moved && this.#seen) this.#changed();
        }, (error) => {
            // A dropped connection ends every sync on it.
            if (link === this.#link) console.warn("app data sync failed:", error);
            first.reject(error);
        });
        this.#leave = () => {
            leave();
            first.reject(new Error(NOT_HERE));
        };
        const { warning } = await app.status();
        this.#problem(warning);
        // Nothing syncs until the person has seen why.
        if (!warning) await first.promise;
    }

    /** Sync until neither side has moved. Inside the copy's lock.
     *  @param {Awaited<ReturnType<typeof openReplica>>} replica */
    async #reconcile(replica) {
        let moved = false;
        for (let tries = 1; ; tries++) {
            const result = await replica.reconcile();
            moved ||= result.moved;
            if (result.state === "waiting" && tries < TRIES) continue;
            if (result.state === "synced") {
                this.#note({ unsent: false });
                // Another page here shares this copy. What it wrote is in it
                // already, so only the revision says so.
                moved ||= this.#level !== "" && result.head !== this.#level && !this.#wrote;
                this.#level = result.head;
                this.#wrote = false;
            }
            this.#problem(result.state === "blocked" || result.state === "rejected" ? result.detail : "");
            return { ...result, moved };
        }
    }

    async #replica() {
        if (this.#closed) throw new Error("The app was closed.");
        const row = this.#known;
        if (row) {
            const replica = await this.#open(row.id);
            // Data that has been here answers at once. What the Hub has
            // since reloads the app when it arrives.
            if ((await replica.exclusive(replica.state)).lastSync !== null) return replica;
        }
        if (!this.#link && navigator.onLine) {
            // The page opens before its connection does.
            await new Promise((resolve) => {
                this.#hoping.push(() => resolve(undefined));
                setTimeout(resolve, CONNECT_MS);
            });
        }
        await this.#meet();
        return this.#open(/** @type {Known} */ (this.#known).id);
    }

    /** Answer an app's `agex-db` message.
     *  @param {{ id?: unknown, op?: unknown, args?: unknown }} data */
    async answer(data) {
        let reply;
        try {
            const replica = await this.#replica();
            const first = await this.#run(replica, data, false);
            ({ reply } = first);
            if (first.waits) {
                await this.#meet().catch(() => {});
                ({ reply } = await this.#run(replica, data, true));
            }
        } catch (error) {
            // Not here yet, or the preview closed as the app asked.
            return { type: "agex-db-result", id: data.id, value: null, error: dbError(error) };
        }
        if (mayHaveWritten(data, reply)) this.#send();
        return reply;
    }

    /** `waits`: it changes the tables, and the copy has yet to meet the
     *  Hub's, which needs the lock this holds.
     *  @param {Awaited<ReturnType<typeof openReplica>>} replica
     *  @param {{ id?: unknown, op?: unknown, args?: unknown }} data @param {boolean} met */
    #run(replica, data, met) {
        const { db } = replica;
        return replica.exclusive(async () => {
            this.#seen = true;
            this.#level ||= (await replica.receipt()).head ?? "";
            let waits = false;
            /** @param {string} op @param {unknown[]} args */
            const onHub = (op, args) => {
                waits = !met;
                if (waits) throw new Error(TABLES);
                return this.#onHub(replica, op, args);
            };
            const reply = await answerDb(data, async () => /** @type {any} */ ({
                /** @param {string} sql @param {any} [params] */
                query: async (sql, params = null) => {
                    const plan = await onDevice([[sql, params]], db);
                    if (!plan) return onHub("query", [sql, params]);
                    const [[run, given]] = plan;
                    return db.query(run, /** @type {any} */ (given) ?? null);
                },
                /** @param {any} statements */
                transaction: async (statements) => {
                    const plan = Array.isArray(statements) ? await onDevice(statements, db) : statements;
                    return plan ? db.transaction(plan) : onHub("transaction", [statements]);
                },
                /** @param {string} name @param {unknown} args */
                call: (name, args) => db.call(name, args),
            }));
            this.#wrote ||= mayHaveWritten(data, reply);
            return { reply, waits };
        });
    }

    /** What changes the tables, once the Hub has this device's rows. The
     *  copy has the change before the app goes on.
     *  @param {Awaited<ReturnType<typeof openReplica>>} replica @param {string} op @param {unknown[]} args */
    async #onHub(replica, op, args) {
        const link = this.#link;
        if (!link || !this.#met) throw new Error(TABLES);
        const before = await this.#reconcile(replica);
        if (before.state !== "synced") throw new Error(before.detail);
        const reply = await link.calls.request("db", { op, args });
        if (reply.error) throw Object.assign(new Error(reply.error.message), reply.error);
        await this.#reconcile(replica);
        return reply.value;
    }

    /** Send what the app wrote, once it pauses or has gone on a while. */
    #send() {
        this.#note({ unsent: true });
        clearTimeout(this.#timer);
        this.#since ||= Date.now();
        const wait = Math.max(0, Math.min(SEND_MS, this.#since + MOST_MS - Date.now()));
        this.#timer = setTimeout(() => void this.sync().catch((error) => console.warn("app data sync failed:", error)), wait);
    }

    /** Sync now. Without a Hub, or while the person has yet to see why it
     *  stopped, what's here waits. */
    async sync() {
        clearTimeout(this.#timer);
        this.#since = 0;
        if (!this.#link || !this.#known) return;
        await this.#meet();
        const replica = await this.#open(this.#known.id);
        await replica.exclusive(async () => {
            if (!(await replica.state()).warning) await this.#reconcile(replica);
        });
    }

    /** The person has seen why syncing stopped, and goes on with the
     *  Hub's copy. What was here and not there goes. */
    async resume() {
        const row = this.#known;
        if (!row) return;
        if (!this.#link) throw new Error("Reconnect to the Hub first.");
        const replica = await this.#open(row.id);
        const { state } = await replica.exclusive(() => this.#reconcile(replica));
        // The follower stopped at the warning.
        this.#leave();
        this.#met = null;
        if (state === "blocked") {
            this.#opening = null;
            await replica.remove();
        }
        await this.#meet();
        this.#changed();
    }

    /** The data as SQLite: the edits last turned down, or if there are
     *  none, all of it. */
    async exportEdits() {
        const row = this.#known;
        if (!row) throw new Error(NOT_HERE);
        const replica = await this.#open(row.id);
        const { recoveries } = await replica.exclusive(replica.state);
        return replica.exportDatabase(recoveries.at(-1)?.id);
    }

    async #release() {
        clearTimeout(this.#timer);
        const opening = this.#opening;
        this.#opening = null;
        await (await opening?.catch(() => null))?.close();
    }

    async close() {
        if (this.#closed) return;
        // What the app wrote just before.
        if (this.#known?.unsent) await this.sync().catch(() => {});
        this.#closed = true;
        this.disconnect();
        this.#own?.close();
        await this.#release();
    }

    /** Whether the Hub has everything here. */
    async sent() {
        const row = this.#known;
        if (!row) return true;
        await this.sync();
        const replica = await this.#open(row.id);
        const { confirmed, lastSync } = await replica.exclusive(replica.state);
        return confirmed || lastSync === null;
    }

    /** Drop the copy here, with whatever the Hub doesn't have. Another
     *  session or an installed app may use the same one. */
    async remove() {
        const row = this.#known;
        this.disconnect();
        if (row) {
            const shared = knownDbs(this.#hubId).some((other) => other.id === row.id && other.session !== this.#session)
                || (await installedApps.list()).some((app) => app.hubId === this.#hubId && app.databaseId === row.id);
            if (!shared) {
                const replica = await this.#open(row.id);
                for (let tries = 1; ; tries++) {
                    try {
                        await replica.remove();
                        break;
                    } catch (error) {
                        // A preview that has just gone still holds it.
                        if (tries === 20 || !/is open/.test(errorText(error))) throw error;
                        await new Promise((resolve) => setTimeout(resolve, 150));
                    }
                }
                this.#opening = null;
            }
            localStorage.removeItem(keyOf(this.#hubId, this.#session));
        }
        await this.close();
    }
}

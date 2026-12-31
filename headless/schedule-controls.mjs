import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scheduleStatuses } from "@agex-ts/world";
import { MAIL_DEFAULT, isMailChoice } from "../src/lib/hub/mail.js";
import { scheduleView } from "../src/lib/hub/schedule-view.js";

/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** @typedef {import("@agex-ts/world").ScheduleSpec} ScheduleSpec */

/** @param {boolean} paused @param {boolean} held */
function reason(paused, held) {
    if (paused) return "Background work is paused on the Hub";
    return held ? "Paused on the Hub" : null;
}

// Outside the workspace, under the Hub's directory lock. A hold follows
// the session and schedule name through edits and undo. Empty names are
// invalid in World, so the empty pair represents the Hub-wide switch.
// How long mail waits is kept here too.
export class ScheduleHolds {
    #db;
    #find;

    /** @param {string} directory */
    constructor(directory) {
        this.#db = new DatabaseSync(join(directory, "schedules.sqlite"));
        try {
            this.#db.exec(`
                PRAGMA synchronous = FULL;
                CREATE TABLE IF NOT EXISTS holds (
                    session TEXT NOT NULL,
                    job TEXT NOT NULL,
                    PRIMARY KEY (session, job)
                ) STRICT;
                CREATE TABLE IF NOT EXISTS settings (
                    name TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                ) STRICT;
            `);
            this.#find = this.#db.prepare("SELECT 1 FROM holds WHERE session = ? AND job = ?");
        } catch (error) {
            this.#db.close();
            throw error;
        }
    }

    get paused() { return !!this.#find.get("", ""); }

    /** @returns {import("../src/lib/hub/mail.js").MailChoice} */
    get mail() {
        const kept = this.#db.prepare("SELECT value FROM settings WHERE name = 'mail'").get()?.value;
        return isMailChoice(kept) ? kept : MAIL_DEFAULT;
    }

    set mail(choice) {
        this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('mail', ?)").run(choice);
    }

    // Read synchronously at every admission. A storage error must never
    // turn into permission to dispatch.
    hold = (/** @type {string} */ name, /** @type {Pick<ScheduleSpec, "name">} */ spec) => reason(this.paused, !!this.#find.get(name, spec.name));

    /** @param {string} name */
    forget(name) {
        if (name) this.#db.prepare("DELETE FROM holds WHERE session = ?").run(name);
    }

    /** @param {string} name @param {string} job @param {boolean} paused */
    set(name, job, paused) {
        if (paused) this.#db.prepare("INSERT OR IGNORE INTO holds VALUES (?, ?)").run(name, job);
        else this.#db.prepare("DELETE FROM holds WHERE session = ? AND job = ?").run(name, job);
    }

    // Keep per-row status and the switches in agreement throughout the
    // asynchronous read. The clock always checks the live policy instead.
    /** @param {string} name */
    snapshot(name) {
        const paused = this.paused;
        const rows = this.#db.prepare("SELECT job FROM holds WHERE session = ?").all(name);
        const jobs = new Set(rows.map(row => row.job));
        return { paused, jobs, hold: (/** @type {string} */ _, /** @type {ScheduleSpec} */ spec) => reason(paused, jobs.has(spec.name)) };
    }

    close() { this.#db.close(); }
}

/** The schedules half of the port host's `Controls`.
 * @param {{
 *   holds: ScheduleHolds, chat: (name: string) => { ws: Workspace } | undefined,
 *   allowance: (name: string) => import("../src/lib/allowance.js").Allowance, clock: import("./clock.mjs").HubClock,
 * }} options */
export function scheduleControls({ holds, chat, allowance, clock }) {
    /** @param {string} name */
    function opened(name) {
        const ws = chat(name)?.ws;
        if (!ws || ws.closed || ws.session !== name || name.includes(".")) throw new Error("An open top-level chat is required.");
        return ws;
    }

    return {
        /** @param {string} name */
        async schedules(name) {
            const ws = opened(name);
            const policy = holds.snapshot(name);
            const snapshot = await scheduleStatuses(ws, { hold: policy.hold });
            if (opened(name) !== ws) throw new Error("The session has changed.");
            const view = scheduleView(snapshot, null);
            return {
                ...view,
                globalPaused: policy.paused,
                budget: allowance(name).status(),
                schedules: view.schedules.map(row => ({ ...row, held: policy.jobs.has(row.name) })),
            };
        },

        /** @param {string} name @param {boolean} paused @returns {Promise<null>} */
        async pauseBackground(name, paused) {
            opened(name);
            if (typeof paused !== "boolean") throw new Error("A pause requires a boolean.");
            holds.set("", "", paused);
            if (paused) await clock.cancelAll();
            return null;
        },

        async mail() { return holds.mail; },

        /** @param {import("../src/lib/hub/mail.js").MailChoice} choice @returns {Promise<null>} */
        async setMail(choice) {
            holds.mail = choice;
            return null;
        },

        /** @param {string} name @param {string} job @param {string} revision
         * @param {"pause" | "resume" | "run"} action */
        async controlSchedule(name, job, revision, action) {
            if (!["pause", "resume", "run"].includes(action)) throw new Error("Unsupported schedule control.");
            const ws = opened(name);
            const { specs, commit } = await ws.store.schedules(name, { root: ws.root });
            const spec = specs.get(job);
            if (!spec || spec.home !== name || !revision || spec.revision !== revision || ws.head !== commit || opened(name) !== ws) {
                throw new Error("The schedule changed. Check its definition and try again.");
            }
            if (action === "run") {
                const hold = holds.hold(name, spec);
                if (hold) throw new Error(hold);
                const { state, exit } = await clock.runNow(ws, spec);
                return { state, exit };
            }
            // Publish the hold before asking running calls to stop. A
            // cancellation failure must not undo the admission decision.
            holds.set(name, job, action === "pause");
            if (action === "pause") await clock.cancel(ws, spec);
            return null;
        },
    };
}

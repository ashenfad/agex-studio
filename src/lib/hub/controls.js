import { scheduleStatuses } from "@agex-ts/world";
import { asks } from "../asks.svelte.js";
import { canDelegate, scheduleHold } from "../schedules.js";

/** Show just the site. A tab URL can hold credentials, query tokens or private paths.
 * @param {unknown} url */
function site(url) {
    if (typeof url !== "string" || !URL.canParse(url)) return null;
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
}

/**
 * Keep the authority to answer a question or run a schedule here.
 * Only the host sees the live callback, schedule timing functions and logs.
 *
 * @param {import("../studio.svelte.js").Studio} studio
 */
export function controlActions(studio) {
    // Questions disappear on answer or abort. Identical wording on a new
    // question must never accept an answer still in flight for the old one.
    /** @type {WeakMap<import("../asks.svelte.js").Ask, string>} */
    const ids = new WeakMap();

    /** @param {string} name */
    function opened(name) {
        const chat = studio.opened(name);
        if (!chat?.ws || chat.readonly || studio.beingDeleted(name)) throw new Error("An open top-level chat is required.");
        return chat;
    }

    return {
        /** @param {string} name */
        async approvals(name) {
            opened(name);
            const ask = asks.asking[name];
            if (!ask) return [];
            const id = ids.get(ask) ?? crypto.randomUUID();
            ids.set(ask, id);
            if (ask.kind === "confirm") {
                return [{ id, kind: ask.kind, hostOnly: false, step: String(ask.step), origin: site(ask.url) }];
            }
            // Keys, site grants, hands-on browser handoffs and any new
            // question kind require the person at the host.
            return [{ id, kind: ask.kind, hostOnly: true }];
        },

        /** @param {string} name @param {string} approvalId @param {boolean} allowed */
        async answer(name, approvalId, allowed) {
            opened(name);
            if (typeof allowed !== "boolean") throw new Error("An approval requires a boolean answer.");
            const ask = asks.of(name, "confirm");
            if (!ask || typeof approvalId !== "string" || ids.get(ask) !== approvalId) {
                throw new Error("No matching browser confirmation.");
            }
            ask.answer(allowed);
            return null;
        },

        /** @param {string} name */
        async schedules(name) {
            const chat = opened(name);
            const issue = chat.scheduleIssue;
            const snapshot = await scheduleStatuses(chat.ws, { hold: issue ? () => issue : scheduleHold });
            if (opened(name) !== chat) throw new Error("The session has changed.");
            return {
                commit: snapshot.commit,
                issue,
                schedules: Array.from(snapshot.schedules.values(), ({ spec, state, nextDue, hold, running, last }) => ({
                    name: spec.name,
                    path: spec.path,
                    home: spec.home,
                    revision: spec.revision,
                    when: spec.when,
                    tz: spec.tz,
                    until: spec.until,
                    paused: spec.paused,
                    canWrite: spec.canWrite,
                    canDelegate: canDelegate(name, spec),
                    state,
                    nextDue,
                    hold,
                    running: running && { due: running.due, started: running.started },
                    last: last && { state: last.state, due: last.due, finished: last.finished, exit: last.exit },
                })),
                errors: Array.from(snapshot.errors.values(), ({ name, path, revision }) => ({ name, path, revision })),
            };
        },

        /**
         * Re-read the host's committed spec. SessionClock checks it again
         * under its own admission rules. Delegation grants stay on the host.
         * @param {string} name @param {string} scheduleName @param {string} revision
         * @param {"pause" | "resume" | "run"} action
         */
        async controlSchedule(name, scheduleName, revision, action) {
            const chat = opened(name);
            if (action !== "pause" && action !== "resume" && action !== "run") throw new Error("Unsupported schedule control.");
            const ws = chat.ws;
            const { specs } = await ws.store.schedules(name, { root: ws.root });
            const spec = specs.get(scheduleName);
            if (!spec || spec.home !== name || !revision || spec.revision !== revision) throw new Error("The schedule changed.");
            if (opened(name) !== chat) throw new Error("The session has changed.");
            const result = await chat.controlSchedule(spec, action);
            return result ? { state: result.state, exit: result.exit } : null;
        },
    };
}

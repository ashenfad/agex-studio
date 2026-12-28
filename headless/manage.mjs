// What an owner does to whole sessions from any device: create, rename,
// fork, trash and restore. Everything kept outside a session's workspace
// moves with it here, so no caller has to remember which stores there are.
import { SWEEP_EVERY, sweepStore } from "../src/lib/retention.js";
import { DEFAULTS } from "../src/lib/settings.js";
import { Sweeper } from "../src/lib/store-sweep.js";
import { sessionSize } from "./sizes.mjs";

/**
 * The port host's `Manage`, and `close`, which waits for what's under way.
 *
 * @param {{
 *   store: import("@agex-ts/world").Store,
 *   studio: import("./sessions.mjs").HubSessions,
 *   trash: import("./trash.mjs").Trash,
 *   apps: import("./apps/databases.mjs").HubDatabases,
 *   previews: import("./apps/previews.mjs").HubPreviews,
 *   holds: import("./schedule-controls.mjs").ScheduleHolds,
 *   approvals: import("./approvals.mjs").SiteApprovals,
 *   clock: import("./clock.mjs").HubClock,
 *   choices?: import("./providers/choices.mjs").Choices,
 *   budgets: Map<string, import("../src/lib/allowance.js").Allowance>,
 * }} options
 */
export function manageSessions({ store, studio, trash, apps, previews, holds, approvals, clock, choices, budgets }) {
    // One change to the trash at a time. It settles before the next reads it.
    /** @type {Promise<unknown>} */
    let tail = Promise.resolve();
    /** @template T @param {() => T | Promise<T>} work @returns {Promise<T>} */
    function queued(work) {
        const done = tail.then(work);
        tail = done.catch(() => {});
        return done;
    }

    // Deleted sessions leave commits nothing names. Collecting them holds
    // up every commit, so wait until nothing is running.
    const sweeper = new Sweeper(() => store.clean(), { idle: async () => !clock.busy && await studio.idle() });

    // A delegate left idle goes, as in local Studio. What the trash holds
    // stays whole until it's emptied.
    const retention = setInterval(() => void queued(retain), SWEEP_EVERY);
    retention.unref();
    async function retain() {
        try {
            const binned = trash.names();
            const open = (await store.sessions()).filter(name => binned.includes(name.split(".")[0]));
            const gone = await sweepStore(store, { idle: DEFAULTS.retentionHours * 3_600_000, open });
            if (gone.length) sweeper.request();
        } catch (error) {
            console.warn("The Hub's retention sweep failed. The next one tries again.", error);
        }
    }

    /** @type {import("../src/lib/hub/port-host.js").Manage} */
    const manage = {
        createSession: () => studio.start(),
        renameSession: (name, title) => studio.rename(name, title),
        forkSession: (name, inherit) => studio.fork(name, inherit, async to => {
            const discard = await apps.copyTo(name, to);
            choices?.copyChoice(name, to);
            return async () => {
                choices?.forgetChoice(to);
                await discard();
            };
        }),
        async sessionSize(name) {
            await studio.known(name);
            return sessionSize(store, name);
        },
        redo: (name, head) => {
            const chat = studio.opened(name);
            if (!chat) throw new Error("Session unavailable");
            return chat.redo(head);
        },

        /** Newest first, and the names of those deleted for good. */
        async trash() {
            const sessions = await Promise.all(trash.names().map(async name =>
                ({ ...await studio.summary(name), trashedAt: trash.at(name) })));
            return { sessions: sessions.sort((a, b) => b.trashedAt - a.trashedAt), gone: await trash.gone() };
        },

        trashSession: name => queued(async () => {
            await studio.known(name);
            // From here on nothing opens it, wakes it or starts a schedule,
            // even after a crash. Then stop what's already running.
            await trash.put(name);
            apps.disconnect(name);
            previews.disconnect(name);
            await studio.retire(name, ws => clock.retire(ws));
            approvals.forget(name);
        }),

        restoreSession: name => queued(async () => {
            if (!trash.has(name)) throw new Error("This session is no longer in the trash.");
            await trash.restore(name);
        }),

        // Only what the owner was shown. Another device may have put more there.
        emptyTrash: names => queued(async () => {
            for (const name of names) {
                if (!trash.has(name)) continue;
                await apps.forget(name);
                await studio.erase(name);
                holds.forget(name);
                choices?.forgetChoice(name);
                budgets.delete(name);
                await trash.bury(name);
                sweeper.request();
            }
        }),
    };
    return { manage, async close() { clearInterval(retention); sweeper.clear(); await tail; } };
}

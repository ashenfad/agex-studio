import { readRuns } from "agex-ts";
import { metaOf, openStore } from "../store.js";
import { sessionSummary } from "./contract.js";

/**
 * The person's sessions, in Studio's order. Only openSession starts a
 * chat (and its clock). History is read from a pinned branch head, so
 * it can't include live events or hand out a chat's reactive records.
 *
 * @param {import("../studio.svelte.js").Studio} studio
 * @returns {Pick<import("./contract.js").Hub, "listSessions" | "openSession" | "getRuns">}
 */
export function sessionDirectory(studio) {
    // Store.open creates a missing branch. Store.resolve also accepts
    // revisions. Neither is a valid way to address a directory entry.
    /** @param {string} name */
    async function existing(name) {
        const store = await openStore();
        if (name.includes(".") || !(await store.exists(name)) || studio.beingDeleted(name)) {
            throw new Error("No such session: " + name);
        }
        return store;
    }

    return {
        async listSessions() {
            await studio.refresh();
            return studio.sessions.map(sessionSummary);
        },
        async openSession(name) {
            await existing(name);
            const session = await studio.ensureOpen(name);
            if (!session.ws) throw new Error("Session closed: " + name);
            return sessionSummary(await metaOf(session.ws));
        },
        async getRuns(name) {
            const store = await existing(name);
            const view = await store.resolve(name);
            try {
                return await readRuns(view);
            } finally {
                await view.close();
            }
        },
    };
}

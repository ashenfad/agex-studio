import { Workspace } from "@agex-ts/world";
import { readRuns } from "agex-ts";
import { profileFor } from "../profile.js";
import { metaOf, openStore } from "../store.js";
import { sessionSummary } from "./contract.js";

/**
 * Store.open always creates missing branches. Until world exposes an
 * existing-only open, use its validated settings and open the worktree
 * without creation, even if another tab deleted it after the lookup.
 * @param {import("@agex-ts/world").Store} store
 * @param {string} name
 */
async function openExisting(store, name) {
    const view = await store.resolve(name, { profile: profileFor(name) });
    const settings = { ...view.settings, autocommit: true };
    await view.close();
    const worktree = await store.repo.worktree(name, { create: false });
    return Workspace._live(store, name, settings, worktree);
}

/**
 * The person's sessions, in Studio's order. Only openSession starts a
 * chat (and its clock). History is read from a pinned branch head, so
 * it can't include live events or hand out a chat's reactive records.
 *
 * @param {import("../studio.svelte.js").Studio} studio
 * @param {(session: import("../session.svelte.js").ChatSession) => void} [onOpen]
 * @returns {Pick<import("./contract.js").Hub, "listSessions" | "openSession" | "getRuns">}
 */
export function sessionDirectory(studio, onOpen) {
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
            const store = await existing(name);
            const session = await studio.ensureOpen(name, () => openExisting(store, name));
            if (!session.ws) throw new Error("Session closed: " + name);
            onOpen?.(session);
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

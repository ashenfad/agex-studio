/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** An open session, as its host keeps it: local Studio's `ChatSession`,
 * or a Hub's (`headless/sessions.mjs`).
 * @typedef {Pick<import("../session.svelte.js").ChatSession, "undo" | "importFiles" | "removeFile">
 *   & { ws: Workspace | null, readonly?: boolean }} OpenChat */
/** @typedef {{ opened(name: string): OpenChat | undefined, beingDeleted(name: string): boolean }} OpenStudio */

/** A commit that only made thumbnails of pictures, which nobody asked for. */
export const THUMBNAILS = "studio.thumbnails";

/** Where a workspace-relative path is. @param {string} path */
export function workspacePath(path) {
    if (typeof path !== "string" || /[\\\0]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")) {
        throw new Error("Expected a workspace-relative file path");
    }
    return `/workspace/${path}`;
}

/**
 * Workspace operations for a Spoke that has opened a top-level session.
 * Reads see committed files, independently of a running turn or selection.
 * @param {OpenStudio} studio
 */
export function workspaceActions(studio) {
    /** @param {string} name */
    function opened(name) {
        const chat = studio.opened(name);
        if (!chat?.ws || chat.readonly || studio.beingDeleted(name)) throw new Error("Session not open");
        return chat;
    }

    /**
     * @template T
     * @param {string} name
     * @param {(view: Workspace) => Promise<T>} fn
     */
    async function read(name, fn) {
        const view = await opened(name).ws.store.resolve(name);
        try {
            return await fn(view);
        } finally {
            await view.close();
        }
    }

    /** `commit`, or the one before it that did more than make thumbnails.
     * @param {Workspace} ws @param {string} commit @param {string} until  no further than this */
    async function beforeThumbnails(ws, commit, until) {
        for (let at = commit; ;) {
            if (at === until) return at;
            const { info, parents } = await ws.store.repo.getCommit(at);
            if (info?.tool !== THUMBNAILS) return at;
            [at] = parents;
        }
    }

    /** Called only with both the session gate and turn lock held. A page may
     * not have heard of the thumbnails yet, which take nothing from an undo.
     * @param {Workspace} ws @param {string} expectedHead */
    async function check(ws, expectedHead) {
        const tip = await ws.store.repo.branches.get(ws.session);
        if (!expectedHead || tip !== ws.head || ws.uncommitted || opened(ws.session).ws !== ws
            || await beforeThumbnails(ws, tip, expectedHead) !== expectedHead) {
            throw new Error("Stale workspace head");
        }
    }

    return {
        /** @param {string} name */
        head: (name) => read(name, async (view) => view.head),
        /** @param {string} name */
        files: (name) => read(name, (view) => view.files.list("/workspace", { recursive: true })),
        /** @param {string} name @param {string} path */
        async readFile(name, path) {
            const at = workspacePath(path);
            return read(name, (view) => view.files.read(at));
        },
        /** @param {string} name @param {string} runId @param {string} expectedHead */
        async undo(name, runId, expectedHead) {
            if (typeof runId !== "string" || !runId) throw new Error("Missing run ID");
            return opened(name).undo(runId, (ws) => check(ws, expectedHead));
        },
        /** Under uploads/, as local Studio adds them. Their paths.
         * @param {string} name @param {{ name: string, bytes: Uint8Array }[]} files */
        importFiles: async (name, files) => opened(name).importFiles(files),
        /** One the files list shows. @param {string} name @param {string} path */
        async removeFile(name, path) {
            workspacePath(path);
            if (path === "skills" || path.startsWith("skills/")) throw new Error("Skills are the Hub’s own and can’t be deleted.");
            await opened(name).removeFile(path);
        },
    };
}

import { beforeEach, describe, expect, it, vi } from "vitest";

// a store of sessions in memory: each session's record by name
const { infos } = vi.hoisted(() => ({ infos: /** @type {Map<string, any>} */ (new Map()) }));
// what a session's opening waits on, by name: none, it opens at once
const { opening } = vi.hoisted(() => ({ opening: /** @type {Map<string, Promise<unknown>>} */ (new Map()) }));

vi.mock("./store.js", () => {
    let n = 0;
    const ws = (/** @type {string} */ session) => ({
        session,
        close: async () => {},
        fork: async (/** @type {string} */ as) => ws(as),
    });
    const store = {
        sessions: async () => [...infos.keys()],
        inbox: () => ({ pending: async () => [], close: () => {} }),
        resolve: async (/** @type {string} */ name) => ({ ...ws(name), info: infos.get(name) }),
        open: async (/** @type {string} */ name) => ws(name),
        delete: async (/** @type {string | string[]} */ names) => {
            for (const name of [names].flat()) infos.delete(name);
        },
        repo: { branches: { has: async () => false } },
    };
    return {
        PLANE: "studio",
        newName: () => `s-new${++n}`,
        openStore: async () => store,
        metaOf: async (/** @type {any} */ view) => view.info,
        settleFork: async (/** @type {any} */ child, /** @type {any} */ meta, /** @type {any} */ source) => {
            infos.set(child.session, { name: child.session, title: meta.title, createdAt: 0, updatedAt: 0, ...(source && { source }) });
        },
    };
});
// This store double has no worktrees. Exercise the real Studio opening
// and deletion races under the directory's top-level entry point.
vi.mock("./hub/directory.js", () => ({
    sessionDirectory: (studio) => ({
        openSession: (name) => studio.ensureOpen(name),
    }),
}));
vi.mock("./app-db-clients.js", () => ({
    appDbs: { share: async () => {}, copyTo: async () => false, forget: async () => {}, release: async () => {} },
}));
vi.mock("./session.svelte.js", () => ({
    // a session as the page holds it: read-only, idle, opening when let
    ChatSession: class {
        readonly = true;
        busy = false;
        folding = false;
        /** @type {unknown[]} */
        jobs = [];
        /** @param {string} name */
        constructor(name) {
            this.name = name;
        }
        async open() {
            await opening.get(this.name);
        }
        async close() {}
        seen() {}
        wakeForPeer() {
            return "waking";
        }
    },
}));
vi.mock("./profile.js", () => ({ PROFILE: {}, profileFor: () => ({}) }));
vi.mock("./snapshot.js", () => ({ snapshotBranch: async () => {} }));
vi.mock("./app-tasks.svelte.js", () => ({ appAgent: { forget: () => {} } }));
vi.mock("./app-storage.js", () => ({ copy: () => {}, remove: () => {} }));

const { Studio } = await import("./studio.svelte.js");
const { grants } = await import("./grants.svelte.js");

const gist = { owner: "ann", id: "abc123", slug: "prices", revision: "f".repeat(40), pinned: false };

beforeEach(() => {
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ k) => items.get(k) ?? null,
        setItem: (/** @type {string} */ k, /** @type {string} */ v) => items.set(k, String(v)),
        removeItem: (/** @type {string} */ k) => items.delete(k),
    });
    grants.models = {};
    grants.agentSites = {};
    infos.clear();
    opening.clear();
});

/** Fork session `name` as if it were looked at; the fork's name.
 *  @param {InstanceType<typeof Studio>} studio @param {string} name */
async function forkOf(studio, name) {
    /** @type {(as: string) => Promise<unknown>} */
    const fork = async (as) => ({ session: as, close: async () => {} });
    studio.current = /** @type {any} */ ({ name, title: name, edit: async (/** @type {any} */ fn) => fn({ fork }) });
    const looked = vi.spyOn(studio, "switchTo").mockResolvedValue(undefined);
    await studio.fork("full", { ownDb: true });
    return looked.mock.calls[0][0];
}

describe("the studio's sessions and what the person allowed", () => {
    it("give a fork its parent's grants, as an app of its own", async () => {
        infos.set("s-imp", { name: "s-imp", title: "Prices", createdAt: 0, updatedAt: 0, source: { head: "h1", gist } });
        const studio = new Studio();
        await studio.refresh();
        grants.allowModel("gist:ann/abc123");
        const child = await forkOf(studio, "s-imp");
        expect(studio.appKey(child)).toBe(`session:${child}`);
        expect(grants.models).toEqual({ "gist:ann/abc123": true, [`session:${child}`]: true });
    });

    it("forget a removed session's grants, unless another session is the same app", async () => {
        infos.set("s-a", { name: "s-a", title: "Prices", createdAt: 0, updatedAt: 0, source: { head: "h1", gist } });
        infos.set("s-b", { name: "s-b", title: "Prices v2", createdAt: 0, updatedAt: 0, source: { head: "h2", gist } });
        infos.set("s-own", { name: "s-own", title: "Mine", createdAt: 0, updatedAt: 0 });
        const studio = new Studio();
        await studio.refresh();
        grants.allowModel("gist:ann/abc123");
        grants.allowModel("session:s-own");
        // keep a session looked at, so removing others doesn't open one
        studio.current = /** @type {any} */ ({ name: "s-own" });
        await studio.remove("s-a");
        expect(grants.modelAllowed("gist:ann/abc123")).toBe(true);
        await studio.remove("s-b");
        expect(grants.modelAllowed("gist:ann/abc123")).toBe(false);
        studio.current = /** @type {any} */ ({ name: "elsewhere" });
        await studio.remove("s-own");
        expect(grants.models).toEqual({});
    });

    it("give a fork's agent its parent's agent's sites", async () => {
        infos.set("s-own", { name: "s-own", title: "Mine", createdAt: 0, updatedAt: 0 });
        const studio = new Studio();
        await studio.refresh();
        grants.grantSites("s-own", ["marriott.com"]);
        const child = await forkOf(studio, "s-own");
        expect(grants.sitesOf(child)).toEqual(["marriott.com"]);
        grants.revokeSites(child);
        expect(grants.sitesOf("s-own")).toEqual(["marriott.com"]);
    });

    it("forget a removed session's agent's sites, but not for a delegate's removal", async () => {
        infos.set("s-own", { name: "s-own", title: "Mine", createdAt: 0, updatedAt: 0 });
        infos.set("s-own.helper", { name: "s-own.helper", title: "", createdAt: 0, updatedAt: 0 });
        const studio = new Studio();
        await studio.refresh();
        grants.grantSites("s-own", ["marriott.com"]);
        studio.current = /** @type {any} */ ({ name: "elsewhere" });
        await studio.remove("s-own.helper");
        expect(grants.sitesOf("s-own")).toEqual(["marriott.com"]);
        await studio.remove("s-own");
        expect(grants.agentSites).toEqual({});
    });

    it("remove a session's delegates and calls' forks with it, and no other's", async () => {
        for (const name of ["s-own", "s-own.helper", "s-own.helper.scout", "s-own.call-t1", "s-ownx", "s-ownx.helper"]) {
            infos.set(name, { name, title: "", createdAt: 0, updatedAt: 0 });
        }
        const studio = new Studio();
        await studio.refresh();
        studio.current = /** @type {any} */ ({ name: "elsewhere" });
        await studio.remove("s-own");
        expect([...infos.keys()].sort()).toEqual(["s-ownx", "s-ownx.helper"]);
    });

    it("asks for a sweep of the store after a removal, rather than waiting for one", async () => {
        infos.set("s-own", { name: "s-own", title: "", createdAt: 0, updatedAt: 0 });
        const studio = new Studio();
        await studio.refresh();
        studio.current = /** @type {any} */ ({ name: "elsewhere" });
        const request = vi.spyOn(studio.storeSweep, "request").mockImplementation(() => {});
        await studio.remove("s-own");
        expect(request).toHaveBeenCalledOnce();
        expect(infos.has("s-own")).toBe(false);
    });

    it("sweeps the store only while nothing in the page runs", async () => {
        const studio = new Studio();
        expect(await studio.storeSweep.idle()).toBe(true);
        vi.spyOn(studio, "working").mockReturnValue(true);
        expect(await studio.storeSweep.idle()).toBe(false);
    });

    it("look at another session when the one looked at is a delegate of a session removed", async () => {
        for (const name of ["s-own", "s-own.helper", "s-other"]) infos.set(name, { name, title: "", createdAt: 0, updatedAt: 0 });
        const studio = new Studio();
        await studio.refresh();
        studio.current = /** @type {any} */ ({ name: "s-own.helper" });
        const switchTo = vi.spyOn(studio, "switchTo").mockResolvedValue(undefined);
        await studio.remove("s-own");
        expect(studio.current).toBeNull();
        expect(switchTo).toHaveBeenCalledWith("s-other");
    });
});

describe("deleting a session in the background", () => {
    /** Sessions s-a, s-b and s-c, newest first, and the page's looking
     *  at one stubbed to take effect at once. */
    async function three() {
        for (const [i, name] of ["s-a", "s-b", "s-c"].entries()) {
            infos.set(name, { name, title: name.toUpperCase(), createdAt: 0, updatedAt: 10 - i });
        }
        const studio = new Studio();
        await studio.refresh();
        const looked = vi.spyOn(studio, "switchTo").mockImplementation(async (name) => {
            studio.current = /** @type {any} */ ({ name });
        });
        return { studio, looked };
    }

    it("leaves the session looked at at once, and marks its row until the delete is done", async () => {
        const { studio, looked } = await three();
        studio.current = /** @type {any} */ ({ name: "s-a" });
        const done = studio.deleteInBackground("s-a", () => studio.remove("s-a"), "Deleting…");
        expect(studio.current?.name).toBe("s-b");
        expect(studio.deleting.get("s-a")).toBe("Deleting…");
        expect(studio.working()).toBe(true);
        await done;
        expect(looked).toHaveBeenCalledOnce();
        expect(studio.deleting.size).toBe(0);
        expect(studio.working()).toBe(false);
        expect(studio.sessions.map((s) => s.name)).toEqual(["s-b", "s-c"]);
        expect(studio.deleteFailures).toEqual([]);
    });

    it("stays on a session other than the one deleted", async () => {
        const { studio, looked } = await three();
        studio.current = /** @type {any} */ ({ name: "s-c" });
        await studio.deleteInBackground("s-a", () => studio.remove("s-a"), "Deleting…");
        expect(looked).not.toHaveBeenCalled();
        expect(studio.current?.name).toBe("s-c");
    });

    it("keeps a failed delete for the list, which shows the sessions the store still has", async () => {
        const { studio } = await three();
        studio.current = /** @type {any} */ ({ name: "s-c" });
        const work = async () => {
            infos.delete("s-b");
            throw new Error("the store couldn't be written");
        };
        await studio.deleteInBackground("s-b", work, "Deleting…");
        expect(studio.deleting.size).toBe(0);
        expect(studio.sessions.map((s) => s.name)).toEqual(["s-a", "s-c"]);
        expect(studio.deleteFailures).toEqual([{ id: expect.any(Number), title: "S-B", error: "the store couldn't be written" }]);
        studio.dismissDeleteFailure(studio.deleteFailures[0].id);
        expect(studio.deleteFailures).toEqual([]);
    });

    it("looks past a session another delete is taking", async () => {
        const { studio, looked } = await three();
        studio.current = /** @type {any} */ ({ name: "s-a" });
        /** @type {(value?: unknown) => void} */
        let finish = () => {};
        const first = studio.deleteInBackground("s-b", () => new Promise((resolve) => (finish = resolve)), "Deleting…");
        await studio.deleteInBackground("s-a", () => studio.remove("s-a"), "Deleting…");
        expect(looked.mock.calls).toEqual([["s-c"]]);
        finish();
        await first;
    });

    it("starts a new session when the one deleted was the last", async () => {
        infos.set("s-a", { name: "s-a", title: "", createdAt: 0, updatedAt: 0 });
        const studio = new Studio();
        await studio.refresh();
        studio.current = /** @type {any} */ ({ name: "s-a" });
        const create = vi.spyOn(studio, "create").mockImplementation(async () => {
            studio.current = /** @type {any} */ ({ name: "s-new" });
        });
        await studio.deleteInBackground("s-a", () => studio.remove("s-a"), "Deleting…");
        expect(create).toHaveBeenCalledOnce();
        expect(studio.current?.name).toBe("s-new");
    });

    it("looks past a session deleted while it opened in place of another", async () => {
        const { studio, looked } = await three();
        studio.current = /** @type {any} */ ({ name: "s-a" });
        /** @type {(value?: unknown) => void} */
        let opened = () => {};
        looked.mockImplementation(async (name) => {
            if (name === "s-b") await new Promise((resolve) => (opened = resolve));
            studio.current = /** @type {any} */ ({ name });
        });
        const first = studio.deleteInBackground("s-a", () => studio.remove("s-a"), "Deleting…");
        // s-b opening in s-a's place, the person deletes s-b
        const second = studio.deleteInBackground("s-b", () => studio.remove("s-b"), "Deleting…");
        await vi.waitFor(() => expect(infos.has("s-b")).toBe(false));
        opened();
        await Promise.all([first, second]);
        expect(studio.current?.name).toBe("s-c");
        expect([...infos.keys()]).toEqual(["s-c"]);
    });

    it("won't look at a session being deleted, or a delegate's below it, however asked", async () => {
        for (const name of ["s-a", "s-b"]) infos.set(name, { name, title: name, createdAt: 0, updatedAt: 0 });
        const studio = new Studio();
        await studio.refresh();
        await studio.switchTo("s-b");
        let finish = () => {};
        const deleted = studio.deleteInBackground("s-a", () => new Promise((resolve) => (finish = () => resolve(undefined))), "Deleting…");
        // a call's Back to it, a notification about it
        await expect(studio.switchTo("s-a")).rejects.toThrow("being deleted");
        await expect(studio.switchTo("s-a.d1")).rejects.toThrow("being deleted");
        expect(studio.beingDeleted("s-ab")).toBe(false);
        expect(studio.current?.name).toBe("s-b");
        finish();
        await deleted;
    });

    it("gives up a look at a session whose delete began while it opened", async () => {
        for (const name of ["s-a", "s-b"]) infos.set(name, { name, title: name, createdAt: 0, updatedAt: 1 - Number(name === "s-a") });
        const studio = new Studio();
        await studio.refresh();
        /** @type {(value?: unknown) => void} */
        let open = () => {};
        opening.set("s-a", new Promise((resolve) => (open = resolve)));
        const looking = studio.switchTo("s-a");
        await studio.deleteInBackground("s-a", () => studio.remove("s-a"), "Deleting…");
        expect(studio.current?.name).toBe("s-b");
        open();
        await expect(looking).rejects.toThrow("deleted while it opened");
        expect(studio.current?.name).toBe("s-b");
    });

    it("tries once more, the delete done, when no other session would open first", async () => {
        const { studio, looked } = await three();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        studio.current = /** @type {any} */ ({ name: "s-a" });
        looked.mockRejectedValueOnce(new Error("it won't open"));
        await studio.deleteInBackground("s-a", () => studio.remove("s-a"), "Deleting…");
        expect(looked).toHaveBeenCalledTimes(2);
        expect(studio.current?.name).toBe("s-b");
        expect(infos.has("s-a")).toBe(false);
        expect(studio.deleteFailures).toEqual([]);
    });
});

it("opens a session another one wakes, without showing it", async () => {
    for (const name of ["s-a", "s-b"]) infos.set(name, { name, title: name, createdAt: 0, updatedAt: 0 });
    const studio = new Studio();
    await studio.switchTo("s-a");
    expect(await studio.wakePeer("s-b")).toBe("waking");
    expect(studio.opened("s-b")).toBeDefined();
    expect(studio.current?.name).toBe("s-a");
});

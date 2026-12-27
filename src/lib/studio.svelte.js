/**
 * The studio's sessions: the list of them, the ones this page has open,
 * and the one the person is looking at. Each is a branch of the store
 * (`store.js`), opened as a `ChatSession` (`session.svelte.js`).
 */

import { SvelteMap } from "svelte/reactivity";
import { forgetAllowance } from "./allowance.js";
import { appDbs } from "./app-db-clients.js";
import { appAgent } from "./app-tasks.svelte.js";
import { LocalHub } from "./hub/local.js";
import { copy as copyAppStorage, remove as removeAppStorage } from "./app-storage.js";
import { readLocal, writeLocal } from "./local.js";
import { PROFILE, profileFor } from "./profile.js";
import { ChatSession } from "./session.svelte.js";
import { snapshotBranch } from "./snapshot.js";
import { onScreen } from "./status.js";
import { hasPeerNotes } from "./peers.js";
import { PLANE, metaOf, newName, openStore, settleFork } from "./store.js";
import { forgetLiveVariables } from "./variables.js";
import { appKeyOf, grants } from "./grants.svelte.js";
import { errorText } from "./errors.js";
import { browserExtension } from "./browser-extension.svelte.js";
import { watchSites } from "./site-sync.js";
import { browser } from "./browser.js";
import { SharedTabs } from "./shared-tabs.svelte.js";
import { MediaSweeper, horizonOf } from "./media-sweep.js";
import { RetentionSweeper, holdOpen } from "./retention.js";
import { Sweeper, noTurnsRunning } from "./store-sweep.js";
import { IMAGES_BY_REFERENCE } from "./image-compact.js";
import { getSettings } from "./settings.js";

/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** @typedef {import("./store.js").SessionInfo} SessionInfo */
/** @typedef {import("./store.js").SessionSource} SessionSource */

/** Where the session last looked at is remembered. */
const CURRENT_KEY = "agex-studio-current";

/** Each failed delete's own id, for the list to key and dismiss it by. */
let failureIds = 0;

/**
 * A fork of session `from`, made by `make` under a new name, sharing
 * `from`'s app database, or with `ownDb`, taking a copy of it of its
 * own (see `app-db-clients.js`). The fork names it before it exists, so
 * no tab can open the fork's app first and name a database of its own.
 * A fork not made (`make` gives null) drops the entry again, and the
 * copy made for it; one that failed partway may exist, so keeps both.
 *
 * @template T
 * @param {string} from @param {(name: string) => Promise<T | null>} make
 * @param {{ ownDb?: boolean }} [options]
 * @returns {Promise<T | null>}
 */
async function forkSharing(from, make, { ownDb = false } = {}) {
    const name = await newName(await openStore());
    let copied = false;
    // with nothing to copy, the fork names a database of its own on first use
    if (ownDb) copied = await appDbs.copyTo(from, name);
    else await appDbs.share(from, name);
    const made = await make(name);
    if (made === null) await appDbs.forget(name, { drop: copied });
    return made;
}

/** The sessions, and the one being looked at. */
export class Studio {
    /** One local host shared by all views of this Studio. */
    hub = new LocalHub(this);
    /** @type {SessionInfo[]} */
    sessions = $state([]);
    /** The sessions another session's note waits in, as last read.
     *  @type {ReadonlySet<string>} */
    noted = $state.raw(new Set());
    /** @type {ChatSession | null} */
    current = $state(null);
    /** The person is looking at their Hub's sessions instead. */
    away = $state(false);
    /** Sessions being deleted (`deleteInBackground`), each with what is
     *  under way, for the list to show on its row.
     *  @type {SvelteMap<string, string>} */
    deleting = new SvelteMap();
    /** Deletes that failed after the person moved on, oldest first: the
     *  session's title and what went wrong, kept until dismissed.
     *  @type {{ id: number, title: string, error: string }[]} */
    deleteFailures = $state([]);
    /** Sessions opened in this page, each kept open once opened, so a
     *  turn goes on while another session is looked at. Reactive, so
     *  what reads every open session's status follows new ones. */
    /** @type {SvelteMap<string, ChatSession>} */
    #open = new SvelteMap();
    /** A concurrent reader must wait for the session's first reload.
     *  @type {WeakMap<ChatSession, Promise<void>>} */
    #opening = new WeakMap();
    /** @type {Map<string, Promise<void>>} */
    #retiring = new Map();
    /** For each session open here, or opening, the lock that keeps the
     *  retention sweep from it in every page (`retention.js`).
     *  @type {Map<string, import("./retention.js").Hold>} */
    #held = new Map();
    /** The agents' sites, kept given to the browser extension.
     *  @type {ReturnType<typeof watchSites> | null} */
    #sites = null;
    /** Tabs the person shares from the extension's toolbar, waiting for a
     *  session: one given to a session opens it, and its agent is told. */
    shares = new SharedTabs({
        browser,
        tell: async (name) => {
            await this.#sites?.tell(name);
        },
        given: async (name) => {
            await this.switchTo(name);
            const session = this.#open.get(name);
            if (session !== undefined) await this.shares.remind(session);
        },
        changed: () => this.#remindShares(),
    });
    /** @type {(() => void) | null} */
    #watchingShares = null;
    /** The media store's sweep: after a turn or a fold, once nothing in
     *  the page runs. It keeps what every session needs, and the redo
     *  point an undo left in a session open here. */
    #mediaSweep = new MediaSweeper({
        store: openStore,
        idle: () => !this.working(),
        runs: () => horizonOf(getSettings().mediaRuns),
        extra: () => [...this.#open.values()].flatMap((s) => (s.redoHead !== null ? [`${s.name}@${s.redoHead}`] : [])),
    });
    /** Sweeps of the store (`store.clean()`), which take the commits
     *  nothing keeps once something went: a session deleted, what the
     *  retention sweep deleted, a database's older epochs. One starts
     *  only while nothing in this page runs and no page holds a turn
     *  lock, since every commit to the store waits for it. */
    storeSweep = new Sweeper(async () => (await openStore()).clean(), {
        idle: async () => !this.working() && (await noTurnsRunning()),
    });
    /** Another session being opened for the page to look at, while one
     *  is (`#lookAtFirst`). @type {Promise<void> | null} */
    #looking = null;
    /** The retention sweep: delegates left idle, and changes calls held
     *  that never landed, deleted after the `retentionHours` setting. */
    #retention = new RetentionSweeper({ store: openStore, open: () => this.#open.keys(), swept: () => this.storeSweep.request() });

    /** Open the store, list the sessions, and open the one last looked
     *  at; with none, a new one, unless `empty` (a published session is
     *  about to open, and is the first). */
    async init({ empty = false } = {}) {
        const sessions = await this.hub.listSessions();
        // the agents' sites, kept given to the browser extension
        this.#sites ??= watchSites({ grants, extension: browserExtension, titleOf: (name) => this.sessions.find((s) => s.name === name)?.title || "Your agent" });
        // and the tabs the person shares from its toolbar, taken as they come
        this.#watchingShares ??= this.#watchShares();
        const last = readLocal(CURRENT_KEY);
        const target = sessions.find((s) => s.name === last) ?? sessions[0];
        if (target) await this.switchTo(target.name);
        else if (!empty) await this.create();
        // what turns in earlier visits left to let go
        this.#mediaSweep.soon();
        // and the delegates and held changes left idle long enough
        this.#retention.start();
    }

    /** The sessions the person made, newest first: a delegate's or a
     *  task's branch (a dotted name) isn't one. */
    async refresh() {
        const store = await openStore();
        const names = (await store.sessions()).filter((n) => !n.includes("."));
        const infos = await Promise.all(
            names.map(async (name) => {
                const view = await store.resolve(name);
                try {
                    return await metaOf(view);
                } finally {
                    await view.close();
                }
            }),
        );
        const notes = await Promise.all(names.map((name) => hasPeerNotes(store, name)));
        this.sessions = infos.sort((a, b) => b.updatedAt - a.updatedAt);
        this.noted = new Set(names.filter((_, i) => notes[i]));
        // a renamed session's tab group follows
        this.#sites?.sync();
    }

    /** Shares from the toolbar taken as they come, and the open sessions
     *  reminded of the tabs shared with them each time the extension's
     *  port opens. Returns the stopping. */
    #watchShares() {
        const stopWatch = this.shares.watch(browserExtension);
        const stopRemind = browserExtension.onOpen(() => this.#remindShares());
        // shared, stopped or changed from the extension's toolbar: looked at again at once
        const stopEvents = browserExtension.onEvent((event) => {
            if (event !== "shares") return;
            void this.shares.refresh();
            this.#remindShares();
        });
        return () => {
            stopWatch();
            stopRemind();
            stopEvents();
        };
    }

    /** Each open session told of the tabs shared with it, as they are now. */
    #remindShares() {
        for (const s of this.openSessions()) void this.shares.remind(s);
    }

    /** Called with a session's name when its content changed here (a
     *  turn, an undo, a rename, files added): sync pushes it. */
    /** @type {(name: string) => void} */
    onChanged = () => {};

    /** @param {string} name @param {Workspace | Promise<Workspace>} [ws] */
    async #start(name, ws) {
        const session = new ChatSession(name, this);
        session.onMeta = () => {
            void this.refresh();
            this.onChanged(session.name);
            // after a turn, a fold, an undo: what the session no longer needs
            this.#mediaSweep.soon();
        };
        this.#open.set(session.name, session);
        this.#hold(session.name);
        const ready = ws instanceof Promise ? ws.then((workspace) => session.open(workspace)) : session.open(ws);
        this.#opening.set(session, ready);
        try {
            await ready;
            return session;
        } catch (e) {
            if (this.opened(name) === session) await this.#closeHere(name);
            throw e;
        } finally {
            this.#opening.delete(session);
        }
    }

    /** Hold session `name` open from the sweep, once; the hold.
     *  @param {string} name */
    #hold(name) {
        let hold = this.#held.get(name);
        if (hold === undefined) {
            hold = holdOpen(name);
            this.#held.set(name, hold);
        }
        return hold;
    }

    /** Stop holding session `name` open. @param {string} name */
    #letGo(name) {
        this.#held.get(name)?.release();
        this.#held.delete(name);
    }

    /** Close session `name` if it's open here, and stop holding it open.
     *  @param {string} name @param {boolean} [drain] */
    async #closeHere(name, drain = false) {
        const retiring = this.#retiring.get(name);
        if (retiring) return retiring;
        const session = this.#open.get(name);
        if (!session) return this.#letGo(name);
        const done = drain ? session.retire() : session.close();
        this.#retiring.set(name, done);
        try {
            await done;
            if (this.opened(name) === session) {
                this.#open.delete(name);
                this.#letGo(name);
            }
        } finally {
            this.#retiring.delete(name);
        }
    }

    /** Release an open chat without deleting its branch or selecting
     *  another. A stale owner must never close its replacement.
     *  @param {ChatSession} session */
    async retire(session) {
        const { name } = session;
        if (this.opened(name) !== session) return;
        await this.#closeHere(name, true);
        if (this.current === session) this.current = null;
    }

    /** Whether work would be lost by leaving the page: a turn running,
     *  a delegate (both run in the page), or a delete part way. */
    working() {
        if (this.deleting.size > 0) return true;
        for (const s of this.#open.values()) {
            if (s.busy || s.folding || s.jobs.some((j) => j.status === "running")) return true;
        }
        return false;
    }

    /** Who session `name`'s app is to the person's grants (see
     *  `appKeyOf`), as the list knows it. @param {string} name */
    appKey(name) {
        return appKeyOf(this.sessions.find((s) => s.name === name) ?? { name });
    }

    /** A fork's app starts as its parent's (its saved data, and its
     *  use of the model), and its agent with its parent's agent's
     *  sites. @param {string} from @param {string} to */
    #copyApp(from, to) {
        copyAppStorage(from, to);
        grants.copyApp(this.appKey(from), appKeyOf({ name: to }));
        grants.copySites(from, to);
    }

    /** The session `name`, if this page has it open. @param {string} name */
    opened(name) {
        return this.#open.get(name);
    }

    /** Start a turn in session `name` for the note another session just
     *  left there, opening it in the page if it isn't.
     *  @param {string} name @returns {Promise<import("@agex-ts/world").PeerWake>} */
    async wakePeer(name) {
        await this.hub.openSession(name);
        return await this.opened(name)?.wakeForPeer() ?? "waiting";
    }

    /** The person's sessions open in this page (not delegates'). */
    openSessions() {
        return [...this.#open.values()].filter((s) => !s.readonly);
    }

    /** The page came back on screen: the session shown is seen. */
    backOnScreen() {
        if (!this.away && onScreen()) this.current?.seen();
    }

    /**
     * Point session `name` at `commit`, which needn't descend from where
     * it is (a sync's resolution): its workspace, if open, is closed and
     * opened again there.
     *
     * @param {string} name @param {string} commit
     */
    async moveTo(name, commit) {
        const session = this.#open.get(name);
        if (session?.busy || session?.folding) throw new Error("a turn is running in that session; stop it first");
        await session?.close();
        const repo = (await openStore()).repo;
        await repo.branches.delete(name);
        await repo.branches.create(name, commit);
        if (session !== undefined) {
            session.redoHead = null;
            await session.open();
        }
        await this.refresh();
    }

    /**
     * A full fork of session `name`, open or not, titled `title`; its
     * name. Not looked at.
     *
     * @param {string} name @param {string} title
     */
    async forkAs(name, title) {
        const child = /** @type {Workspace} */ (await forkSharing(name, (as) => this.withWorkspace(name, (ws) => ws.fork(as, { inherit: "full" }))));
        const now = Date.now();
        await settleFork(child, { title, createdAt: now, updatedAt: now }, undefined, "studio.fork");
        this.#copyApp(name, child.session);
        await child.close();
        await this.refresh();
        return child.session;
    }

    /**
     * `fn` on session `name`'s workspace: the one open here, else one
     * opened for it and closed after.
     *
     * @template T
     * @param {string} name @param {(ws: Workspace) => Promise<T>} fn
     */
    async withWorkspace(name, fn) {
        const open = this.#open.get(name)?.ws ?? null;
        const ws = open ?? (await (await openStore()).open(name, { profile: profileFor(name) }));
        try {
            return await fn(ws);
        } finally {
            if (open === null) await ws.close();
        }
    }

    /** Keep a session open without selecting it or marking it seen.
     *  Only the first reader needs to supply a workspace.
     *  @param {string} name
     *  @param {() => Promise<Workspace>} [openWorkspace] */
    async ensureOpen(name, openWorkspace) {
        if (this.#retiring.has(name)) throw new Error("that session is closing");
        // a session being deleted isn't looked at again, however asked for
        if (this.beingDeleted(name)) throw new Error("that session is being deleted");
        let session = this.#open.get(name);
        if (session === undefined) {
            // held first, so a sweep can't take it between the look and the open
            const hold = this.#hold(name);
            await hold.ready;
            // opening a name makes the session: a delegate's or a call's
            // that is gone (swept, or deleted with its parent) stays gone
            if (name.includes(".") && !(await (await openStore()).exists(name))) {
                if (!this.#open.has(name)) this.#letGo(name);
                throw new Error(`${name} was deleted, so there's nothing to open`);
            }
            // A delete can release this hold while we wait, even before
            // a ChatSession exists. Don't recreate the branch on its way out.
            if (this.#held.get(name) !== hold || this.beingDeleted(name)) throw new Error("that session was deleted while it opened");
            session = this.#open.get(name);
        }
        if (session === undefined) {
            session = await this.#start(name, openWorkspace?.());
            if (!session.readonly) void this.shares.remind(session);
        } else {
            const opening = this.#opening.get(session);
            if (opening) await opening;
        }
        // nor one whose delete began, or that closed, while it opened
        if (this.#retiring.has(name)) throw new Error("that session is closing");
        if (this.beingDeleted(name) || this.#open.get(name) !== session) throw new Error("that session was deleted while it opened");
        return session;
    }

    #selection = 0;

    /** @param {string} name */
    async switchTo(name) {
        if (this.beingDeleted(name)) throw new Error("that session is being deleted");
        const choice = ++this.#selection;
        // Read-only delegate views belong to their runner. For a person's
        // chat the Hub owns opening. Studio still supplies local UI state.
        if (name.includes(".")) await this.ensureOpen(name);
        else await this.hub.openSession(name);
        const session = this.opened(name);
        if (!session || this.beingDeleted(name) || this.#retiring.has(name)) throw new Error("that session was deleted while it opened");
        if (choice !== this.#selection) throw new Error("another session was selected");
        this.current = session;
        if (!this.away && onScreen()) session.seen();
        writeLocal(CURRENT_KEY, name);
    }

    /** A new, empty session, looked at. */
    async create() {
        const store = await openStore();
        const name = await newName(store);
        const ws = await store.open(name, { profile: profileFor(name) });
        const now = Date.now();
        ws.plane(PLANE).set("meta", { title: "", createdAt: now, updatedAt: now });
        await ws.autoCommit({ tool: "studio.create" });
        const session = await this.#start(ws.session, ws);
        await this.refresh();
        await this.switchTo(session.name);
    }

    /**
     * Fork the session being looked at: `full` carries its conversation,
     * `fresh` only its files, `compact` everything as it is now without
     * the history behind it (much smaller; its earlier turns can't be
     * undone), its images by reference once `IMAGES_BY_REFERENCE`: how
     * an old session moves over, the old one deleted after. The fork is
     * looked at next.
     *
     * With `ownDb`, the fork takes a copy of the app's database of its
     * own, rather than sharing it.
     *
     * @param {"full" | "fresh" | "compact"} inherit
     * @param {{ ownDb?: boolean }} [options]
     */
    async fork(inherit, { ownDb = false } = {}) {
        const from = this.current;
        if (from === null) return;
        if (inherit === "compact") {
            const store = await openStore();
            const snap = `${from.name}.snapshot-${Math.random().toString(36).slice(2, 8)}`;
            const name = await forkSharing(from.name, async (as) => {
                const made = await from.edit(async (ws) => {
                    if (ws.uncommitted) await ws.commit({ tool: "studio.fork" });
                    // its images by reference, once sessions keep them that way: the
                    // full images in the media store before the fork's commit lands
                    await snapshotBranch(store, ws.head, snap, { session: from.name }, IMAGES_BY_REFERENCE ? { media: { store: store.media } } : {});
                    return true;
                });
                return made === null ? null : this.adopt(snap, { title: `${from.title || "Untitled"} (compact)` }, as);
            }, { ownDb });
            if (name === null) return;
            this.#copyApp(from.name, name);
            await this.switchTo(name);
            return;
        }
        const child = await forkSharing(from.name, (as) => from.edit((ws) => ws.fork(as, { inherit })), { ownDb });
        if (child === null) return;
        const now = Date.now();
        const base = from.title || "Untitled";
        // a fork of an imported session isn't that import, nor what it published
        await settleFork(child, { title: inherit === "full" ? `${base} (fork)` : `${base} (files)`, createdAt: now, updatedAt: now }, undefined, "studio.fork");
        // the app's saved data and grants go with its files, on either kind of fork
        this.#copyApp(from.name, child.session);
        // opened again with its own profile: a fork opens with its parent's
        await child.close();
        const session = await this.#start(child.session);
        await this.refresh();
        await this.switchTo(session.name);
    }

    /**
     * A new session made from branch `branch` (a bundle's commits, or a
     * snapshot): a full fork of it, so the conversation is the new
     * session's own, with `meta` its record, named `name`, or a new name.
     * `branch` goes. Its name.
     *
     * @param {string} branch @param {Record<string, unknown>} meta
     * @param {string} [name]
     */
    async adopt(branch, meta, name) {
        const store = await openStore();
        const from = await store.open(branch, { profile: PROFILE });
        /** @type {Workspace} */
        let child;
        try {
            child = await from.fork(name ?? await newName(store), { inherit: "full" });
        } finally {
            await from.close();
            await store.repo.branches.delete(branch);
        }
        const now = Date.now();
        const { source, ...rest } = meta;
        // a snapshot or bundle carries the source session's own record
        await settleFork(child, { title: "", createdAt: now, updatedAt: now, ...rest }, /** @type {SessionSource | undefined} */ (source), "studio.adopt");
        // opened again with its own profile: a fork opens with its parent's
        await child.close();
        await this.#start(child.session);
        await this.refresh();
        return child.session;
    }

    /**
     * Delete session `name` with `work` (`remove`, or sync's move to its
     * trash), the person not waiting on it: the page leaves it at once if
     * it was looking at it, for another session, the list shows `doing`
     * on its row meanwhile, and a failure goes to `deleteFailures`.
     * Throws, starting nothing, while a turn runs in it. Settles once the
     * delete has, and never rejects.
     *
     * @param {string} name @param {() => Promise<unknown>} work @param {string} doing
     * @returns {Promise<void>}
     */
    deleteInBackground(name, work, doing) {
        const session = this.#open.get(name);
        if (session?.busy || session?.folding) throw new Error("a turn is running in that session; stop it first");
        if (this.deleting.has(name)) return Promise.resolve();
        const title = this.sessions.find((s) => s.name === name)?.title || "New session";
        this.deleting.set(name, doing);
        /** @param {unknown} e */
        const unopened = (e) => console.warn(`opening another session while deleting ${name} failed:`, e);
        return (async () => {
            try {
                // a session that won't open doesn't stop the delete
                await this.#lookAway(name).catch(unopened);
                await work();
            } catch (e) {
                this.deleteFailures = [...this.deleteFailures, { id: ++failureIds, title, error: errorText(e) }];
                // the list as the store has it, part of the delete done or none
                await this.refresh().catch(() => {});
            } finally {
                this.deleting.delete(name);
            }
            // left looking at nothing, no other session having opened: once more
            if (this.current === null) await this.#lookAtFirst(name).catch(unopened);
        })();
    }

    /** Whether session `name` is being deleted, or is a delegate's or a
     *  call's below one that is: it isn't looked at, and starts no turn.
     *  @param {string} name */
    beingDeleted(name) {
        for (const going of this.deleting.keys()) {
            if (name === going || name.startsWith(`${going}.`)) return true;
        }
        return false;
    }

    /** Take a failed delete off the list. @param {number} id */
    dismissDeleteFailure(id) {
        this.deleteFailures = this.deleteFailures.filter((f) => f.id !== id);
    }

    /** If the session looked at is `name`, or a delegate's below it,
     *  leave it at once (the page says another is opening) for the first
     *  other session (`#lookAtFirst`). @param {string} name */
    async #lookAway(name) {
        const looked = this.current?.name;
        if (looked !== name && !looked?.startsWith(`${name}.`)) return;
        this.current = null;
        await this.#lookAtFirst(name);
    }

    /** Look at the first session that isn't `skip` and isn't being
     *  deleted, else a new one; one at a time. One deleted while it
     *  opened is left again for the next. @param {string} skip */
    #lookAtFirst(skip) {
        /** @param {string} name */
        const going = (name) => name === skip || this.deleting.has(name) || !this.sessions.some((s) => s.name === name);
        this.#looking ??= (async () => {
            try {
                for (;;) {
                    const next = this.sessions.find((s) => !going(s.name));
                    if (next === undefined) return await this.create();
                    try {
                        await this.switchTo(next.name);
                    } catch (e) {
                        if (!going(next.name)) throw e;
                    }
                    if (!going(next.name)) return;
                    this.current = null;
                }
            } finally {
                this.#looking = null;
            }
        })();
        return this.#looking;
    }

    /**
     * Delete session `name` for good.
     *
     * @param {string} name
     * @param {{ keepDb?: boolean }} [options] `keepDb`: the session stays
     *   in the sync repo (on other devices, or in its trash), so its
     *   database's registry entry stays, for it to come back to
     */
    async remove(name, { keepDb = false } = {}) {
        const session = this.#open.get(name);
        if (session?.busy || session?.folding) throw new Error("a turn is running in that session; stop it first");
        // closing it stops its delegates; its delegates' and its calls'
        // sessions (dotted below it) go with it
        await this.#closeHere(name);
        const appKey = this.appKey(name);
        const store = await openStore();
        const below = (await store.sessions()).filter((other) => other.startsWith(`${name}.`));
        for (const other of below) await this.#closeHere(other);
        await store.delete([name, ...below]);
        removeAppStorage(name);
        appAgent.forget(name);
        // its app data's branch (see app-data.js) goes with it
        const appData = `appdata/${name}`;
        if (await store.repo.branches.has(appData)) await store.repo.branches.delete(appData);
        // what only they kept goes at a sweep later, while nothing runs
        this.storeSweep.request();
        // its app database's entry goes, unless the session lives on
        // elsewhere; the database stays while another session names it,
        // and for a sweep after
        if (keepDb) await appDbs.release(name);
        else await appDbs.forget(name);
        await this.refresh();
        // its grants go, unless another session is the same app (another
        // copy of one gist, say); its agent's go with it
        if (!this.sessions.some((s) => appKeyOf(s) === appKey)) grants.revokeModel(appKey);
        grants.forgetAgent(name);
        forgetLiveVariables(name);
        forgetAllowance(name);
        // the session looked at goes, or a delegate's below it
        const looked = this.current?.name;
        if (looked === name || below.includes(looked ?? "")) {
            this.current = null;
            const next = this.sessions.find((s) => !this.deleting.has(s.name));
            if (next) await this.switchTo(next.name);
            else await this.create();
        }
    }
}

/** The studio this page runs. */
export const studio = new Studio();

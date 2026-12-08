/**
 * Session sync: each session a branch of a GitHub repo of the person's
 * own, one pack per push (kvgit's `PackRemote`).
 *
 * - **When:** a session is pushed a few seconds after it changes here
 *   (a turn, an undo, a rename, files added), and every session is
 *   compared with the repo on arrival and when the page comes back into
 *   view (at most every few minutes): one query for all of them, then a
 *   sync of each that differs.
 * - **Fast-forward only.** A sync pulls, then pushes. When both sides
 *   moved, the session is marked diverged and nothing moves until the
 *   person picks a side: the synced version (this device's is kept as a
 *   session of its own), or this device's (written on top of the synced
 *   one, so the other device's work stays in its history).
 * - **The repo's other sessions** show as cloud sessions to download,
 *   and its archived ones as the trash, restorable until emptied.
 *   Deleting a synced session asks whether to remove it here only or
 *   everywhere (into the trash). What this device moves to or from the
 *   trash, or empties from it, shows at once and stays so while the
 *   repo's list of branches catches up (`sync-recent.js`).
 * - **What syncs:** sessions with a title (a new, untouched session
 *   stays local until its first turn), not a delegate's or a task's
 *   branch; and with each, its app's saved data, on a branch of its own
 *   (`app-data.js`: never in the session's history, so never in what it
 *   bundles or publishes), the later of two devices' writes winning.
 * - **Apps' databases** (`app-db.js`, `db-sync.js`): the registry naming
 *   them (`dbs/registry`), and the database each synced session names,
 *   its log's current epoch, after the session, and after an app writes
 *   to it. Two devices' changes rebase; a conflict waits for the person
 *   to pick a side (`resolveDb`); a database over the cap stays here
 *   until allowed (`allowLarge`). They never show as sessions.
 * - **Full images** (a tool's image kept by reference: `media-sync.js`),
 *   on a branch of their own (`media/store`): those a session's head
 *   uses go up before its push, so the repo never holds a reference
 *   without its image; a session whose images can't go up yet waits.
 *   Emptying the trash lets go of its sessions' images.
 */

import { MergeChoice, clearSyncHead, deleteRemoteBranch, getSyncHead, pullBranch, syncBranch } from "@agex-ts/kvgit";
import { GithubClient, PackRemote } from "@agex-ts/kvgit/github";
import { mediaInUse } from "agex-ts";
import { readLocal, writeLocal } from "./local.js";
import { getSettings, settingsStore } from "./settings.js";
import { openStore } from "./store.js";
import { studio } from "./studio.svelte.js";
import { RateHold, describe, heldRemote } from "./sync-connect.js";
import { RecentChanges } from "./sync-recent.js";
import { SessionBusy, withoutTurns } from "./gate.js";
import { APP_DATA, appBranch, commitAppData, moveAppData, readAppData } from "./app-data.js";
import { read as readAppStorage, write as writeAppStorage } from "./app-storage.js";
import { adoptRepo, endState, localNote, nextState } from "./sync-state.js";
import { dbOf, unlinkDb } from "./app-db.js";
import { appDbs, dbOwner } from "./app-db-clients.js";
import { dbRestores } from "./db-restore.svelte.js";
import { dbLog, syncDb, syncRegistry } from "./db-sync.js";
import { Debouncer } from "./debounce.js";
import { Sweeper } from "./store-sweep.js";
import { IMAGES_BY_REFERENCE } from "./image-compact.js";
import { horizonOf } from "./media-sweep.js";
import { MediaBranchRemote, dropSessionMedia, syncSession } from "./media-sync.js";
import { fullImages } from "./media-read.js";

/** How long after a change a session is pushed. */
const PUSH_DELAY = 4000;
/** How long after an app writes its data it is pushed. */
const APP_DATA_DELAY = 10_000;
/** How long after a database's sync found the repo moving it tries again. */
const DB_RETRY_DELAY = 15_000;
/** How long an app that keeps writing puts off its data's and database's sync, at most. */
const APP_MAX_WAIT = 60_000;
/** How long after the media branch kept moving a session's sync tries again. */
const MEDIA_RETRY_DELAY = 15_000;
/** How many heads' images in use are kept. */
const IN_USE_KEPT = 50;

/** Whether database `id` may sync past the cap. @param {string} id */
function largeAllowed(id) {
    return readLocal(`agex-db-large:${id}`) === "1";
}

/** When session `name`'s app last wrote its data here. @param {string} name */
function appWrittenAt(name) {
    return Number(readLocal(`agex-app-at:${name}`) ?? 0);
}

/** @param {string} name @param {number} at */
function setAppWrittenAt(name, at) {
    writeLocal(`agex-app-at:${name}`, String(at));
}

/** Where the repo this device's sync heads were recorded against is
 *  noted. */
const notedRepo = localNote("agex-sync-repo");

/** Where the deadline a rate limit named is kept, for every tab. */
const HOLD_KEY = "agex-sync-hold";

/** How often, at most, the page compares every session with the repo. */
const SWEEP_EVERY = 5 * 60 * 1000;

/**
 * @typedef {import("./sync-state.js").SyncState} SyncState
 * @typedef {{ name: string, title: string, updatedAt: number }} RemoteSession
 */

/** Whether the settings connect sync. */
function syncConnected(s = getSettings()) {
    return s.syncRepo.trim() !== "" && s.syncToken.trim() !== "";
}

/** One sync at a time per browser, across tabs where the browser can. @param {() => Promise<void>} fn */
async function exclusively(fn) {
    if (typeof navigator !== "undefined" && navigator.locks) {
        await navigator.locks.request("agex-studio-sync", fn);
    } else {
        await fn();
    }
}

export class Sync {
    /** @type {Record<string, SyncState>} */
    status = $state({});
    /** Sessions in the repo and not here. @type {RemoteSession[]} */
    cloud = $state([]);
    /** Sessions archived in the repo. @type {RemoteSession[]} */
    trash = $state([]);
    /** What went wrong with sync as a whole (the repo or the token). */
    /** @type {string | null} */
    problem = $state(null);
    /**
     * Where each app database's sync stands, by its id: an error's too,
     * as `{ state: "error", detail }`, and a change here not synced yet,
     * as `{ state: "pending" }`.
     * @type {Record<string, import("./db-sync.js").DbSyncState | { state: "error" | "pending", detail: string, moved: false, conflict?: undefined }>}
     */
    dbs = $state({});
    /** The id of the database each session names, as the last sync of it found. @type {Record<string, string>} */
    dbIds = $state({});

    /** @type {Map<string, ReturnType<typeof setTimeout>>} */
    #timers = new Map();
    #lastSweep = 0;
    /** What this device just moved to or from the trash, or emptied, in
     *  the repo `#recentRepo` names. */
    #recent = new RecentChanges();
    #recentRepo = "";
    /** @type {Promise<PackRemote> | null} */
    #remote = null;
    #remoteKey = "";
    /** The wait a rate limit named, which holds every sync, in every tab. */
    #hold = new RateHold({ read: () => Number(readLocal(HOLD_KEY) ?? 0), write: (until) => writeLocal(HOLD_KEY, String(until)) });
    /** The sweep at the hold's end. @type {ReturnType<typeof setTimeout> | undefined} */
    #holdTimer = undefined;
    /** The media branch beside each remote. @type {WeakMap<PackRemote, MediaBranchRemote>} */
    #medias = new WeakMap();
    /** The full images each head uses, by `<head>:<runs>`: a commit's runs never change. @type {Map<string, ReadonlySet<string>>} */
    #inUse = new Map();
    /** Sessions pushed ahead of their head's images (the media branch
     *  kept moving): their next sync puts them up. @type {Set<string>} */
    #mediaOwed = new Set();

    /** Whether the settings connect sync: following them, so connecting
     *  sweeps at once and disconnecting forgets this device's state. */
    connected = $state(false);

    /** @param {import("./studio.svelte.js").Studio} studio */
    constructor(studio) {
        this.studio = studio;
        settingsStore.subscribe((s) => {
            const was = this.connected;
            this.connected = syncConnected(s);
            if (this.connected && !was && studio.sessions.length > 0) void this.sweep({ force: true });
            if (was && !this.connected) this.disconnect();
        });
        // full images not here are read from the repo's media branch
        if (IMAGES_BY_REFERENCE) fullImages.reach(() => this.#mediaBranchNow());
    }

    /** The media branch full images are read from: none while sync isn't
     *  connected; refused while a rate limit holds sync. */
    async #mediaBranchNow() {
        if (!this.connected) return null;
        return this.#mediaOf(await this.#remoteNow());
    }

    /** The remote for the settings now, made once for them; refused
     *  while a rate limit holds sync, and every call on it kept to the
     *  hold (`heldRemote`), so nothing reaches GitHub then. */
    #remoteNow() {
        if (this.#hold.left() > 0) return Promise.reject(this.#hold.error());
        const s = getSettings();
        const key = `${s.syncRepo}|${s.syncToken}|${s.syncApi}`;
        if (this.#remote === null || key !== this.#remoteKey) {
            // what this device just did was to the repo it used then: another repo's sessions owe it nothing
            const repo = `${s.syncApi.trim()} ${s.syncRepo.trim()}`;
            if (repo !== this.#recentRepo) {
                this.#recent = new RecentChanges();
                this.#recentRepo = repo;
            }
            const remote = this.#connect(s.syncRepo.trim(), s.syncToken.trim(), s.syncApi.trim());
            // one that failed to open is tried afresh next time
            remote.catch(() => {
                if (this.#remote === remote) this.#remote = null;
            });
            this.#remote = remote;
            this.#remoteKey = key;
        }
        return this.#remote;
    }

    /** A remote on `repo`, noted as the one connected (the sync heads
     *  kept under no repo go if another was), through the API at `api`
     *  (GitHub's when empty: a stand-in's in tests). @param {string} repo
     *  @param {string} token @param {string} api */
    async #connect(repo, token, api) {
        const store = await openStore();
        await adoptRepo(store.repo, api === "" ? repo : `${api} ${repo}`, notedRepo);
        const client = new GithubClient({ token, repo, writeIntervalMs: 0, ...(api !== "" && { apiBase: api }) });
        const remote = new PackRemote(client, store.repo.store, { meta: (branch) => this.#meta(branch) });
        return heldRemote(remote, this.#hold, (e) => this.#noteHold(e));
    }

    /** The media branch of `remote`'s repo, on its client and kept to
     *  the same hold. @param {PackRemote} remote */
    #mediaOf(remote) {
        let media = this.#medias.get(remote);
        if (media === undefined) {
            media = heldRemote(new MediaBranchRemote(remote.client), this.#hold, (e) => this.#noteHold(e));
            this.#medias.set(remote, media);
        }
        return media;
    }

    /** The full images session `name`'s head `head` uses, as agex's
     *  `mediaInUse` names them with the horizon setting.
     *  @param {string} name @param {string} head */
    async #mediaInUseAt(name, head) {
        const runs = horizonOf(getSettings().mediaRuns);
        const key = `${head}:${runs}`;
        const known = this.#inUse.get(key);
        if (known !== undefined) return known;
        const ws = await (await openStore()).resolve(`${name}@${head}`);
        /** @type {ReadonlySet<string>} */
        let inUse;
        try {
            inUse = await mediaInUse(ws, { runs });
        } finally {
            await ws.close();
        }
        this.#inUse.set(key, inUse);
        for (const old of this.#inUse.keys()) {
            if (this.#inUse.size <= IN_USE_KEPT) break;
            this.#inUse.delete(old);
        }
        return inUse;
    }

    /** A sync that failed with `e`: when it is a rate limit naming its
     *  wait, every sync holds until then, and a sweep runs at its end.
     *  @param {unknown} e */
    #noteHold(e) {
        if (!this.#hold.note(e)) return;
        clearTimeout(this.#holdTimer);
        this.#holdTimer = setTimeout(() => {
            this.#holdTimer = undefined;
            void this.sweep({ force: true });
        }, this.#hold.left());
    }

    /** A sync failure as the person reads it, held for if it says to
     *  wait (`#noteHold`). @param {unknown} e */
    #failure(e) {
        this.#noteHold(e);
        return describe(e);
    }

    /** What the repo's roster shows of a session. @param {string} name */
    #meta(name) {
        const info = this.studio.sessions.find((s) => s.name === name);
        return { title: info?.title ?? "", updatedAt: info?.updatedAt ?? Date.now() };
    }

    /** @param {string} name @param {SyncState["state"]} state @param {string} [detail] */
    #mark(name, state, detail = "") {
        this.status[name] = nextState(this.status[name], state, detail);
    }

    /** Whether session `name` syncs: it has been used (it has a title),
     *  and it is the person's (no dot). @param {string} name */
    #syncs(name) {
        if (name.includes(".")) return false;
        return (this.studio.sessions.find((s) => s.name === name)?.title ?? "") !== "";
    }

    /** Session `name`'s app wrote its data here: noted, and pushed a
     *  little later. @param {string} name */
    appChanged(name) {
        setAppWrittenAt(name, Date.now());
        if (!this.connected || !this.#syncs(name)) return;
        this.#appTimers.schedule(name, APP_DATA_DELAY, () => {
            void exclusively(() => this.#syncApp(name).catch((e) => this.#noteHold(e)));
        });
    }

    #appTimers = new Debouncer(APP_MAX_WAIT);

    /**
     * Session `name`'s database changed here (an app wrote to it, or it
     * was restored): marked not synced, and synced a little later.
     * @param {string} name
     */
    dbChanged(name) {
        const owner = dbOwner(name);
        if (!this.connected || !this.#syncs(owner)) return;
        const id = this.dbIds[owner];
        const now = id === undefined ? undefined : this.dbs[id]?.state;
        // a choice or a cap waiting on the person stays shown
        if (id !== undefined && now !== "conflict" && now !== "too-large") {
            this.dbs[id] = { state: "pending", detail: "Changed here; it syncs in a moment.", moved: false };
        }
        this.#scheduleDb(owner, APP_DATA_DELAY);
    }

    /** Sync session `owner`'s database after `delay`. @param {string} owner @param {number} delay */
    #scheduleDb(owner, delay) {
        this.#dbTimers.schedule(owner, delay, () => {
            void exclusively(() => this.#syncDbsOf([owner]).catch((e) => this.#noteHold(e)));
        });
    }

    #dbTimers = new Debouncer(APP_MAX_WAIT);

    /** Sweeps of the store, after a sync deleted a database's older epochs here. */
    #storeSweeper = new Sweeper(async () => (await openStore()).clean());

    /**
     * Sync the registry, then the databases sessions `names` name, each
     * once: against the repo's branches as `heads` gives them (read now
     * if not given). Settles a conflict on the side `keep` names.
     *
     * @param {string[]} names
     * @param {{ heads?: Map<string, string>, keep?: "mine" | "theirs" }} [opts]
     */
    async #syncDbsOf(names, { heads, keep } = {}) {
        const store = await openStore();
        const remote = await this.#remoteNow();
        const sessions = (await store.sessions()).filter((n) => !n.includes("."));
        await syncRegistry({ repo: store.repo, remote, sessions });
        /** @type {Map<string, string>} */
        const ids = new Map();
        for (const name of names) {
            const ref = await dbOf(store, name);
            if (ref === null) continue;
            this.dbIds[name] = ref.id;
            if (!ids.has(ref.id)) ids.set(ref.id, name);
        }
        if (ids.size === 0) return;
        heads ??= new Map((await remote.listRefs()).map((r) => [r.branch, r.head]));
        for (const [id, name] of ids) {
            const user = `sync:${name}`;
            try {
                const state = await syncDb({
                    kv: store.repo.store,
                    repo: store.repo,
                    remote,
                    id,
                    heads,
                    db: () => appDbs.dbFor(name, user),
                    large: largeAllowed(id),
                    ...(keep !== undefined && { keep }),
                });
                this.dbs[id] = state;
                // what its apps here show is from before
                if (state.moved) dbRestores.announce(id, "sync");
                if (state.pruned) this.#storeSweeper.request();
                // the repo moved meanwhile: again shortly
                if (state.state === "waiting") this.#scheduleDb(name, DB_RETRY_DELAY);
            } catch (e) {
                this.dbs[id] = { state: "error", detail: this.#failure(e), moved: false };
            } finally {
                await appDbs.release(user);
            }
        }
    }

    /**
     * Delete the databases no session names (`appDbs.sweepUnnamed`), here
     * and in the repo: each of its epochs there at the head `heads` gives
     * (read now if not given), so one pushed meanwhile stays for a later
     * sweep.
     *
     * @param {Map<string, string>} [heads]
     */
    async #sweepUnnamedDbs(heads) {
        const kv = (await openStore()).repo.store;
        const remote = await this.#remoteNow();
        await appDbs.sweepUnnamed({
            remote: async (ref) => {
                heads ??= new Map((await remote.listRefs()).map((r) => [r.branch, r.head]));
                let gone = true;
                for (const [branch, head] of heads) {
                    if (!branch.startsWith(`${dbLog(ref.id)}/`)) continue;
                    const deleted = await deleteRemoteBranch(kv, remote, branch, { expected: head });
                    if (deleted.status === "moved") gone = false;
                }
                return gone;
            },
        });
    }

    /**
     * Settle session `name`'s database's conflict on side `keep`: this
     * device's changes, or the synced ones; the other is kept as a
     * checkpoint.
     *
     * @param {string} name @param {"mine" | "theirs"} keep
     */
    async resolveDb(name, keep) {
        await exclusively(() => this.#syncDbsOf([dbOwner(name)], { keep }));
    }

    /** Whether session `name` syncs (with its app's database). @param {string} name */
    syncs(name) {
        return this.connected && this.#syncs(dbOwner(name));
    }

    /** Sync session `name`'s database now (a retry). @param {string} name */
    async syncDbNow(name) {
        await exclusively(() => this.#syncDbsOf([dbOwner(name)]));
    }

    /**
     * Where session `name`'s database's sync stands, if it has synced on
     * this page.
     * @param {string} name
     */
    dbState(name) {
        const id = this.dbIds[dbOwner(name)];
        return id === undefined ? undefined : this.dbs[id];
    }

    /** Let database `id` sync past the cap. @param {string} id @param {string} name a session naming it */
    async allowLarge(id, name) {
        writeLocal(`agex-db-large:${id}`, "1");
        await exclusively(() => this.#syncDbsOf([dbOwner(name)]));
    }

    /**
     * Sync session `name`'s app data: what the app wrote here is
     * committed, then pulled and pushed; pulled data replaces what is
     * here, and two devices' writes settle on the later. An app showing
     * is told, not reloaded under the person. An app that wrote again
     * while this ran keeps its write: what was pulled isn't taken, and
     * the sync the write scheduled commits it over that.
     *
     * @param {string} name
     */
    async #syncApp(name) {
        const store = await openStore();
        const kv = store.repo.store;
        const remote = await this.#remoteNow();
        const branch = appBranch(name);
        const bag = readAppStorage(name);
        const at = appWrittenAt(name);
        await commitAppData(store, name, { bag, at });
        const kept = JSON.stringify(bag);
        const wroteSince = () => appWrittenAt(name) !== at || JSON.stringify(readAppStorage(name)) !== kept;
        /** Take the app data `branch` holds, unless the app wrote since. */
        const take = async () => {
            if (!wroteSince()) await this.#takeAppData(name, { branch });
        };
        const here = await store.repo.branches.has(branch);
        if (!here) {
            // nothing written here: take what another device wrote, if any
            const pulled = await pullBranch(kv, remote, branch);
            if (pulled.status === "created") await take();
            return;
        }
        let out = await syncBranch(kv, remote, branch);
        if (out.pull.status === "fast-forwarded" || out.pull.status === "created") await take();
        if (out.status === "diverged" && out.pull.remoteHead !== null) {
            // both wrote: the later wins, on top of the other's, so the push is a fast-forward
            const theirs = await readAppData(store, { commit: out.pull.remoteHead });
            const mine = await readAppData(store, { branch });
            await moveAppData(store, name, out.pull.remoteHead);
            if (theirs !== null && (mine === null || theirs.at >= mine.at)) await take();
            else if (mine !== null) await commitAppData(store, name, mine);
            out = await syncBranch(kv, remote, branch);
        }
    }

    /**
     * Whether session `name`'s app data here holds what `remote`'s repo
     * doesn't: a write not committed yet, or a commit not pushed.
     *
     * @param {string} name
     * @param {import("@agex-ts/kvgit").Remote} remote
     */
    async #appDataUnpushed(name, remote) {
        const store = await openStore();
        const branch = appBranch(name);
        const held = await readAppData(store, { branch });
        const bag = readAppStorage(name);
        const written = held === null ? Object.keys(bag).length > 0 : JSON.stringify(held.bag) !== JSON.stringify(bag);
        if (written) return true;
        if (held === null) return false;
        return (await getSyncHead(store.repo.store, branch, remote)) !== (await store.repo.branches.get(branch));
    }

    /** Put the app data `ref` holds into the app's storage here, and tell
     *  a preview showing it. @param {string} name @param {{ branch: string }} ref */
    async #takeAppData(name, ref) {
        const data = await readAppData(await openStore(), ref);
        if (data === null) return;
        writeAppStorage(name, data.bag);
        setAppWrittenAt(name, data.at);
        const open = this.studio.opened(name);
        if (open !== undefined) open.appDataStamp += 1;
    }

    /** Push session `name` once it has been still for a moment.
     *  @param {string} name @param {number} [delay] */
    schedule(name, delay = PUSH_DELAY) {
        if (!this.connected || !this.#syncs(name)) return;
        clearTimeout(this.#timers.get(name));
        this.#mark(name, "pending");
        this.#timers.set(
            name,
            setTimeout(() => {
                this.#timers.delete(name);
                void this.syncNow(name);
            }, delay),
        );
    }

    /**
     * Pull session `name`, then push it, the full images its head uses
     * going up first (`syncSession`). A session with a turn running
     * waits for the turn to end; one open here takes in what was pulled.
     * Only the pull holds the session: a message sent while the images
     * and the push go starts its turn at once, and what that turn
     * commits is pushed by the sync its end asks for. One whose images
     * can't go up yet (the media branch kept moving)
     * tries again a little later. Its app's data and database sync after
     * it (the database unless `dbs` is false: a sweep syncs every
     * database at its end).
     *
     * @param {string} name
     * @param {{ dbs?: boolean }} [opts]
     */
    async syncNow(name, { dbs = true } = {}) {
        if (!this.connected) return;
        let moved = false;
        await exclusively(async () => {
            const session = this.studio.opened(name);
            if (session?.busy || session?.folding) {
                // its turn's (or fold's) end schedules it again
                this.#mark(name, "pending", "after the turn");
                return;
            }
            this.#mark(name, "syncing");
            try {
                const remote = await this.#remoteNow();
                const store = await openStore();
                const kv = store.repo.store;
                /** The pull, and taking in what it brought, with the session to
                 *  itself; the images and the push go after, a turn free to
                 *  start meanwhile. @param {() => Promise<import("@agex-ts/kvgit").SyncResult>} pullStep */
                const hold = (pullStep) => {
                    const run = async () => {
                        const pull = await pullStep();
                        if (pull.status === "fast-forwarded" || pull.status === "created") {
                            moved = true;
                            // its head may name images the media branch got since it was listed
                            fullImages.refresh();
                            await session?.adoptPulled();
                        }
                        return pull;
                    };
                    return session === undefined ? withoutTurns(name, run) : session.hold(run);
                };
                let out;
                try {
                    out = await syncSession({
                        kv,
                        remote,
                        media: IMAGES_BY_REFERENCE ? this.#mediaOf(remote) : null,
                        name,
                        head: async () => ((await store.repo.branches.has(name)) ? store.repo.branches.get(name) : null),
                        inUse: (head) => this.#mediaInUseAt(name, head),
                        images: (sha256) => store.media.get(sha256),
                        owed: this.#mediaOwed.has(name),
                        hold,
                    });
                } catch (e) {
                    if (!(e instanceof SessionBusy)) throw e;
                    // a turn started while the remote was reached
                    this.#mark(name, "pending", "after the turn");
                    return;
                }
                if (out.media === "moving") {
                    // another device kept writing the media branch: the push waits for its images,
                    // or, gone ahead with a head another tab committed, owes them
                    if (out.push !== null) this.#mediaOwed.add(name);
                    this.schedule(name, MEDIA_RETRY_DELAY);
                    this.#mark(name, "pending", "waiting to upload its images");
                    return;
                }
                if (out.media !== null) this.#mediaOwed.delete(name);
                if (out.unavailable.length > 0) {
                    console.warn(`session ${name} synced without ${out.unavailable.length} full image(s) no device has any more: they show as their smaller copies`);
                }
                // its app's data and database beside it (a failure there isn't the session's)
                await this.#syncApp(name).catch((e) => this.#noteHold(e));
                if (dbs) await this.#syncDbsOf([name]).catch((e) => this.#noteHold(e));
                // a turn may have started while the images and the push went
                this.status[name] = endState(this.status[name], out.status, {
                    scheduled: this.#timers.has(name),
                    busy: session?.busy === true || session?.folding === true,
                });
                this.problem = null;
            } catch (e) {
                this.#mark(name, "error", this.#failure(e));
            }
        });
        if (moved) await this.studio.refresh();
    }

    /**
     * Compare every session with the repo: one query, then a sync of
     * each that differs. Also lists the repo's other sessions and its
     * trash, and takes away here a session archived elsewhere that
     * hasn't changed here since it last synced.
     *
     * @param {{ force?: boolean }} [opts]
     */
    async sweep({ force = false } = {}) {
        if (!this.connected) return;
        if (!force && Date.now() - this.#lastSweep < SWEEP_EVERY) return;
        this.#lastSweep = Date.now();
        try {
            const remote = await this.#remoteNow();
            const roster = await remote.roster();
            this.problem = null;
            await this.studio.refresh();
            const store = await openStore();
            const kv = store.repo.store;
            /** @type {Map<string, import("@agex-ts/kvgit/github").RosterEntry>} */
            const live = new Map();
            /** @type {Map<string, import("@agex-ts/kvgit/github").RosterEntry>} */
            const archived = new Map();
            /** App-data heads in the repo, by session. @type {Map<string, string>} */
            const appHeads = new Map();
            for (const r of roster) {
                if (r.branch.startsWith(APP_DATA)) {
                    if (!r.archived) appHeads.set(r.branch.slice(APP_DATA.length), r.head);
                    continue;
                }
                // a delegate's or a task's, or an app database's or the registry
                if (r.branch.includes(".") || r.branch.includes("/")) continue;
                (r.archived ? archived : live).set(r.branch, r);
            }
            // the repo's list can lag behind what this device just did
            this.#recent.apply(live, archived);
            const here = new Set(this.studio.sessions.map((s) => s.name));
            /** @param {import("@agex-ts/kvgit/github").RosterEntry} r */
            const shown = (r) => {
                const meta = /** @type {{ title?: string, updatedAt?: number } | null} */ (r.meta);
                return { name: r.branch, title: meta?.title ?? "", updatedAt: meta?.updatedAt ?? 0 };
            };
            this.cloud = [...live.values()].filter((r) => !here.has(r.branch)).map(shown).sort((a, b) => b.updatedAt - a.updatedAt);
            this.trash = [...archived.values()].filter((r) => !live.has(r.branch)).map(shown);

            for (const info of [...this.studio.sessions]) {
                const name = info.name;
                const head = await store.repo.branches.get(name);
                const r = live.get(name);
                if (r?.head === head) {
                    this.#mark(name, "synced");
                    // the session is level; its app's data may not be
                    const appHead = (await store.repo.branches.has(appBranch(name))) ? await store.repo.branches.get(appBranch(name)) : null;
                    const written = appWrittenAt(name) > (appHead === null ? 0 : ((await readAppData(store, { commit: appHead }))?.at ?? 0));
                    if (this.#syncs(name) && ((appHeads.get(name) ?? null) !== appHead || written)) {
                        await exclusively(() => this.#syncApp(name).catch((e) => this.#noteHold(e)));
                    }
                    continue;
                }
                if (r === undefined && archived.has(name)) {
                    const synced = await getSyncHead(kv, name, remote);
                    if (synced !== null) {
                        // archived elsewhere: unchanged here since, it goes
                        // (it's in the trash); changed here, the person decides
                        // ...and its app data unchanged too: a write not yet pushed keeps it here
                        if (synced === head && this.studio.current?.name !== name && !(await this.#appDataUnpushed(name, remote))) await this.studio.remove(name, { keepDb: true });
                        else this.#mark(name, "remote-gone", "It was moved to the trash on another device.");
                        continue;
                    }
                }
                if (this.#syncs(name)) await this.syncNow(name, { dbs: false });
            }
            // every synced session's database, against the roster read above
            const heads = new Map(roster.filter((r) => !r.archived).map((r) => [r.branch, r.head]));
            const names = this.studio.sessions.map((s) => s.name).filter((n) => this.#syncs(n));
            await exclusively(async () => {
                await this.#syncDbsOf(names, { heads });
                await this.#sweepUnnamedDbs(heads);
            });
        } catch (e) {
            this.problem = this.#failure(e);
        }
    }

    /** Bring a cloud session here; it leaves the cloud list once it is
     *  here, and stays there to retry when it isn't. @param {string} name */
    async download(name) {
        await this.syncNow(name);
        await this.studio.refresh();
        if (!this.studio.sessions.some((s) => s.name === name)) {
            throw new Error(this.status[name]?.detail || "the download didn't finish; try again");
        }
        this.cloud = this.cloud.filter((c) => c.name !== name);
    }

    /**
     * Settle a diverged session on the synced version: this device's is
     * kept as a session of its own ("… (this device)"), and the session
     * moves to the synced head.
     *
     * @param {string} name
     */
    async useSynced(name) {
        const remoteHead = await this.#remoteHead(name);
        const session = this.studio.opened(name);
        const settle = async () => {
            const title = this.studio.sessions.find((s) => s.name === name)?.title || "Untitled";
            await this.studio.forkAs(name, `${title} (this device)`);
            await this.studio.moveTo(name, remoteHead);
            // the synced head may name images the media branch got since it was listed
            fullImages.refresh();
        };
        // held, it's refused (SessionBusy) before the fork while a turn
        // runs, so a refusal leaves no copy behind, and no turn starts
        // until it has moved
        await (session === undefined ? withoutTurns(name, settle) : session.hold(settle));
        await this.syncNow(name);
    }

    /**
     * Settle a diverged session on this device's version: the synced
     * head is merged in, this side taking every key either changed, and
     * this device's commit is checked out on top, exactly. The session
     * then descends from the synced head, so the push is a fast-forward
     * and the other device's work stays in the history.
     *
     * @param {string} name
     */
    async keepMine(name) {
        const remoteHead = await this.#remoteHead(name);
        const store = await openStore();
        const session = this.studio.opened(name);
        const settle = async () => {
            // read once held: a turn's commits since are this device's too
            const mine = await store.repo.branches.get(name);
            const ws = session?.ws ?? (await store.open(name));
            try {
                await ws.exclusive(async () => {
                    const wt = await store.repo.worktree(name);
                    await wt.merge({ commit: remoteHead }, {
                        defaultMerge: MergeChoice.OURS,
                        fastForward: false,
                        info: { tool: "studio.sync", kept: "this device" },
                    });
                });
                await ws.refresh();
                await ws.checkout(mine);
            } finally {
                if (session === undefined) await ws.close();
            }
            await session?.reload();
        };
        // held, so no turn runs beside the merge and the checkout
        await (session === undefined ? withoutTurns(name, settle) : session.hold(settle));
        await this.syncNow(name);
    }

    /** Push a session the repo lost (archived or deleted elsewhere) as a
     *  new one. @param {string} name */
    async syncAgain(name) {
        const remote = await this.#remoteNow();
        const kv = (await openStore()).repo.store;
        await clearSyncHead(kv, name, remote);
        // its app data is pushed again with it
        await clearSyncHead(kv, appBranch(name), remote);
        await this.syncNow(name);
    }

    /** Move a session to the repo's trash, and remove it here.
     *  @param {string} name */
    async deleteEverywhere(name) {
        const remote = await this.#remoteNow();
        const roster = await remote.roster();
        const app = appBranch(name);
        const has = roster.some((r) => r.branch === name && !r.archived);
        const hasApp = roster.some((r) => r.branch === app && !r.archived);
        // the trash holds one of each name: an earlier copy there blocks this one
        if ((has && roster.some((r) => r.branch === name && r.archived)) || (hasApp && roster.some((r) => r.branch === app && r.archived))) {
            throw new Error("an earlier copy of this session is in the sync repo's trash: empty the trash, then delete again");
        }
        // its app data first, so a failure changes nothing; then the session,
        // whose failure puts the app data back. A session the repo no longer
        // holds (gone elsewhere since) is only removed here.
        if (hasApp && !(await remote.archiveBranch(app))) {
            throw new Error("the session's app data changed in the sync repo meanwhile; sync, then delete again");
        }
        if (has && !(await remote.archiveBranch(name))) {
            if (hasApp) await remote.restoreBranch(app).catch(() => false);
            throw new Error("the session changed in the sync repo meanwhile; sync, then delete again");
        }
        const info = this.studio.sessions.find((s) => s.name === name);
        // restorable from the trash, so its database stays named
        await this.studio.remove(name, { keepDb: true });
        if (has) {
            // in the trash at once, and kept there while the repo's list catches up
            this.#recent.note(name, "trash");
            this.cloud = this.cloud.filter((c) => c.name !== name);
            this.trash = [{ name, title: info?.title ?? "", updatedAt: info?.updatedAt ?? Date.now() }, ...this.trash.filter((t) => t.name !== name)];
        }
        // the rest checked against the repo in the background: the person needn't wait on it
        void this.sweep({ force: true });
    }

    /** Bring a session back from the trash, here and in the repo.
     *  @param {string} name */
    async restore(name) {
        const remote = await this.#remoteNow();
        if (!(await remote.restoreBranch(name))) throw new Error("it couldn't be restored: is a session of that name back already?");
        this.#recent.note(name, "live");
        await remote.restoreBranch(appBranch(name)).catch(() => false);
        const kv = (await openStore()).repo.store;
        await clearSyncHead(kv, name, remote);
        await clearSyncHead(kv, appBranch(name), remote);
        // out of the trash now, whatever the download does: a failed one
        // leaves it among the cloud sessions, to retry
        const shown = this.trash.find((t) => t.name === name) ?? { name, title: "", updatedAt: Date.now() };
        this.trash = this.trash.filter((t) => t.name !== name);
        if (!this.cloud.some((c) => c.name === name)) this.cloud = [shown, ...this.cloud];
        await this.download(name);
    }

    /** Delete every session in the repo's trash for good. Rejects, the
     *  trash shown as the repo has it, when another device changed the
     *  trash meanwhile and nothing was deleted. */
    async emptyTrash() {
        const remote = await this.#remoteNow();
        const gone = this.trash.map((t) => t.name);
        // the head each archived session goes at, which its images are let go by
        const deleted = IMAGES_BY_REFERENCE ? new Map((await remote.roster()).filter((r) => r.archived).map((r) => [r.branch, r.head])) : null;
        if ((await remote.emptyTrash()) === 0) {
            // nothing deleted: the trash was empty already, or it changed meanwhile
            await this.sweep({ force: true });
            if (this.trash.length > 0) throw new Error("the trash changed on another device meanwhile: look it over, then empty it again");
            return;
        }
        for (const name of gone) this.#recent.note(name, "gone");
        this.trash = [];
        // the rest in the background: the person needn't wait on it
        void this.#forgetDbs(gone);
        if (deleted !== null) void this.#forgetMedia(remote, deleted);
    }

    /**
     * The full images of sessions emptied from the trash, let go from the
     * media branch: their entries go, and the images no other entry names
     * with them. A session the repo holds again (restored elsewhere
     * meanwhile) keeps its entry, and so does one whose entry is for
     * another head than it was deleted at (pushed again since).
     *
     * @param {PackRemote} remote
     * @param {Map<string, string>} deleted each session's head when emptied, by name
     */
    async #forgetMedia(remote, deleted) {
        try {
            const live = new Set((await remote.roster()).filter((r) => !r.archived).map((r) => r.branch));
            await dropSessionMedia(this.#mediaOf(remote), new Map([...deleted].filter(([name]) => !live.has(name))));
        } catch (e) {
            this.#noteHold(e);
            console.warn("couldn't let go of the emptied sessions' images:", e);
        }
    }

    /**
     * The databases sessions emptied from the trash named, let go: gone
     * for good, they are no longer theirs (one a session here still
     * names stays named by it).
     *
     * @param {string[]} gone
     */
    async #forgetDbs(gone) {
        try {
            const store = await openStore();
            const here = new Set(this.studio.sessions.map((s) => s.name));
            for (const name of gone) if (!here.has(name)) await unlinkDb(store, name);
            await exclusively(async () => {
                await this.#syncDbsOf([]).catch((e) => this.#noteHold(e));
                await this.#sweepUnnamedDbs().catch((e) => this.#noteHold(e));
            });
        } catch (e) {
            console.warn("couldn't let go of the emptied sessions' databases:", e);
        }
    }

    /** Whether the repo holds session `name`, as last seen (what
     *  "delete" asks about). @param {string} name */
    synced(name) {
        return this.connected && this.status[name]?.held === true;
    }

    /** @param {string} name */
    async #remoteHead(name) {
        const remote = await this.#remoteNow();
        const ref = (await remote.listRefs()).find((r) => r.branch === name);
        if (ref === undefined) throw new Error("the session isn't in the sync repo any more");
        return ref.head;
    }

    /** Forget this device's link to the repo (the repo is untouched). */
    disconnect() {
        for (const t of this.#timers.values()) clearTimeout(t);
        // the hold stays: GitHub's limit is the account's, whichever repo connects next
        clearTimeout(this.#holdTimer);
        this.#holdTimer = undefined;
        this.#timers.clear();
        this.#mediaOwed.clear();
        this.#appTimers.clear();
        this.#dbTimers.clear();
        this.dbs = {};
        this.dbIds = {};
        this.status = {};
        this.cloud = [];
        this.trash = [];
        this.problem = null;
        this.#remote = null;
        fullImages.refresh();
        this.#recent = new RecentChanges();
        this.#recentRepo = "";
    }
}

/** This page's sync: a session that changed here is pushed. */
export const sync = new Sync(studio);
studio.onChanged = (name) => sync.schedule(name);

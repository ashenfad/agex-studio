import { untrack } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { remove as removeAppStorage } from "../app-storage.js";
import { errorText } from "../errors.js";
import { readLocal, writeLocal } from "../local.js";
import { lastReply, notifyTurnEnded } from "../notify.js";
import { looking, statusOf } from "../status.js";
import { HubDrafts } from "./drafts.svelte.js";
import { appStorageName } from "./hub-app.svelte.js";
import { HubSession } from "./hub-session.svelte.js";
import { ReplicaSync, rememberedHub } from "./replica-sync.svelte.js";
import { SessionDb, hasUnsent, knownDbs } from "./session-db.js";
import { titleOf } from "./title.js";

/** What a session's row says while it's forked, which leaves it as it is. */
export const FORKING = "Creating fork…";

/**
 * A Hub's sessions as the list shows them: those downloaded to this
 * device, newest first, and the rest, which stay on the Hub until asked
 * for. One stays open for the life of the page, so a message refused after
 * the person looked away still goes back to its own composer.
 */
export class HubSessions {
    sync;
    #drafts = new HubDrafts();
    /** @type {Map<string, HubSession>} */
    #open = new Map();
    #selected = $state("");
    /** The person is looking at this browser's sessions instead. */
    away = $state(false);
    /** The last download asked for opens when it's done, unless the
     *  person has gone to another session since. */
    #opening = "";

    /** What's under way on a session, by name, for its row to show.
     *  @type {SvelteMap<string, string>} */
    doing = new SvelteMap();
    /** Being made or restored here, so it opens rather than waiting to be
     *  downloaded. @type {SvelteSet<string>} */
    #arriving = new SvelteSet();
    /** Sent to the trash from here, so its going is no news. */
    #trashed = new Set();
    /** What the person should hear about above the list: what failed, and
     *  sessions that went from another device.
     *  @type {{ id: number, text: string, failed: boolean }[]} */
    notices = $state([]);
    #nextNotice = 0;

    constructor(sync = new ReplicaSync()) {
        this.sync = sync;
        sync.onDrop = (rows) => this.#dropped(rows);
    }

    /** The connection, when sessions can be made and deleted over it. */
    get manage() {
        const { remote } = this.sync;
        return remote?.capabilities.includes("manage") ? remote : null;
    }

    /** The connection, when its Hub publishes sessions. */
    get publishing() {
        const { remote } = this.sync;
        return remote?.capabilities.includes("publish") ? remote : null;
    }

    /** Why they can't. */
    get unmanaged() {
        return this.sync.remote ? `Restart ${this.name} on the latest version to rename, fork or delete sessions from here.`
            : "Reconnect to rename, fork or delete it.";
    }

    get #hub() {
        const { manage } = this;
        if (!manage) throw new Error(this.sync.remote ? this.unmanaged : "Reconnect to the Hub first.");
        return manage;
    }

    /** @param {string} text @param {boolean} [failed] */
    #tell(text, failed = false) {
        this.notices.push({ id: this.#nextNotice++, text, failed });
    }

    /** @param {number} id */
    dismiss(id) {
        this.notices = this.notices.filter((n) => n.id !== id);
    }

    /** @param {{ name: string, title: string }[]} rows */
    #dropped(rows) {
        for (const row of rows) {
            const { name } = row;
            if (!this.#trashed.delete(name)) this.#tell(`“${titleOf(row)}” was deleted from another device.`);
            this.#leave(name);
            // Edits it never sent stay, should the session be restored.
            const db = new SessionDb(this.id, name);
            void db.sent().then((sent) => (sent ? this.#forgetApp(name, db) : db.close()))
                .catch((error) => console.warn("dropping an app's data failed:", error));
        }
        this.restore();
    }

    /** Which Hub: the same however often its roster is read again, so what
     *  is made for it (an app's connection) isn't made over. */
    id = $derived.by(() => this.sync.roster?.id ?? "");

    /** What session `name`'s app kept on this device.
     *  @param {string} name @param {SessionDb} db @param {string} [hubId] */
    async #forgetApp(name, db, hubId = this.id) {
        removeAppStorage(appStorageName(hubId, name));
        await db.remove();
    }

    /** How many sessions' apps have changes here that the Hub doesn't. */
    unsent() { return knownDbs(this.id).filter((row) => row.unsent).length; }

    /** @type {Map<string, { remote: import("./remote.js").RemoteHub, work: Promise<void> }>} */
    #sending = new Map();

    /** Selection can outlive a preview, for example while reading a
     *  delegate or working in This browser. Check every app on reconnect.
     *  @param {import("./remote.js").RemoteHub} remote */
    async sendUnsent(remote) {
        if (!remote.capabilities.includes("apps")) return;
        for (const { session, unsent } of knownDbs(this.id)) {
            if (remote !== this.sync.remote) break;
            if (!unsent || !hasUnsent(this.id, session)) continue;
            if (!this.sync.roster?.sessions.some((row) => row.name === session)) continue;
            await this.flushEdits(session, remote).catch((error) => console.warn(`sending ${session}'s app data failed:`, error));
        }
    }

    /** A preview opening while the session is sending joins that work.
     *  @param {string} name @param {import("./remote.js").RemoteHub} remote */
    pendingEdits(name, remote) {
        const sending = this.#sending.get(name);
        return sending?.remote === remote ? sending.work : undefined;
    }

    /** A prompt and a reconnect may ask at once.
     *  @param {string} name @param {import("./remote.js").RemoteHub} remote */
    flushEdits(name, remote) {
        const pending = this.pendingEdits(name, remote);
        if (pending) return pending;
        const work = this.#deliver(name, remote).finally(() => {
            if (this.#sending.get(name)?.work === work) this.#sending.delete(name);
        });
        this.#sending.set(name, { remote, work });
        return work;
    }

    /** Only an attached preview can take responsibility. If its port
     *  fails or it closes during sync, finish on a dedicated port.
     *  @param {string} name @param {import("./remote.js").RemoteHub} remote */
    async #deliver(name, remote) {
        const sending = this.#open.get(name)?.showing?.sendEdits(remote);
        if (sending) {
            try {
                await sending;
                return;
            } catch {
                if (remote !== this.sync.remote || !hasUnsent(this.id, name)) return;
            }
        }
        await this.sendEdits(name, remote);
    }

    /** Send what session `name`'s app wrote, while no preview shows it.
     *  @param {string} name @param {import("./remote.js").RemoteHub} remote */
    async sendEdits(name, remote) {
        const db = new SessionDb(this.id, name);
        try {
            await db.attach(remote);
            await db.sync();
        } finally {
            await db.close();
        }
    }

    /** The head each copy was last looked over at, and when the last turn
     *  known to have ended in it did (by the Hub's clock): at first, the
     *  last it came with. @type {Map<string, { head: string, ended: number }>} */
    #looked = new Map();
    #looking = Promise.resolve();
    /** Those a turn ended in while the person wasn't looking, and whether
     *  it went wrong. @type {SvelteMap<string, boolean>} */
    #unseen = new SvelteMap();

    /** Notice turns that end in any downloaded session, whoever started
     *  them. Call from an effect. */
    followEndings() {
        $effect(() => {
            const { copies, library } = this.sync;
            untrack(() => {
                if (!library) return;
                for (const { name, head } of copies) {
                    const before = this.#looked.get(name);
                    if (before?.head === head) continue;
                    this.#looked.set(name, { head, ended: before?.ended ?? 0 });
                    this.#looking = this.#looking.then(() => this.#lookOver(library, name, !before)).catch((error) => console.warn(`${name}: looking for a turn's end failed`, error));
                }
            });
        });
        $effect(() => {
            void this.#showing;
            untrack(() => this.seen());
        });
    }

    /** Watch the turn of every downloaded session at work, so its chat has
     *  all of it whenever it's shown. Call from an effect. */
    followBusy() {
        /** @type {Map<string, () => void>} */
        const held = new Map();
        $effect(() => {
            const { running, copies } = this.sync;
            const busy = new Set(copies.map((copy) => copy.name).filter((name) => running.has(name)));
            untrack(() => {
                for (const [name, release] of held) {
                    if (busy.has(name)) continue;
                    held.delete(name);
                    release();
                }
                for (const name of busy) if (!held.has(name)) held.set(name, this.#session(name).attend());
            });
        });
        $effect(() => () => {
            held.clear();
            for (const session of this.#open.values()) session.unattend();
        });
    }

    /** @param {NonNullable<ReplicaSync["library"]>} library @param {string} name @param {boolean} first */
    async #lookOver(library, name, first) {
        // One still running reads as interrupted. An undo brings back one that ended before.
        const run = (await library.runs(name)).findLast((r) => r.status && r.status !== "interrupted");
        const looked = this.#looked.get(name);
        if (!run?.endedAt || !looked || run.endedAt <= looked.ended) return;
        looked.ended = run.endedAt;
        if (first || looking(this.#showing === name)) return;
        this.#unseen.set(name, run.status === "failed");
        const title = titleOf(this.sync.roster?.sessions.find((s) => s.name === name) ?? { name });
        notifyTurnEnded({ place: "hub", session: name, title, status: run.status ?? "", reply: lastReply(run), error: null });
    }

    /** The session whose chat is shown: none while a delegate's is, or
     *  while the Hub's aren't. */
    get #showing() { return this.away || this.current?.delegate ? undefined : this.current?.name; }

    /** The person is looking at the session shown, if the page is. */
    seen() {
        const name = this.#showing;
        if (name !== undefined && looking(true)) this.#unseen.delete(name);
    }

    /** What a session's row says of it. @param {string} name */
    statusOf(name) { return statusOf(this.#stateOf(name)); }

    /** Whether another session's note waits in one. The session on screen
     *  knows first. @param {string} name */
    noted(name) {
        return this.#open.get(name)?.noted ?? this.sync.noted.has(name);
    }

    /** Every session's, for the tab's icon. */
    get states() { return this.sessions.map(({ name }) => this.#stateOf(name)); }

    /** @param {string} name */
    #stateOf(name) {
        const wrong = this.#unseen.get(name);
        // One that's watched here is known sooner. The Hub says for the rest.
        return { working: this.#open.get(name)?.working ?? this.sync.running.has(name), attention: wrong === true, unseen: wrong !== undefined };
    }

    /** @param {string} name */
    #leave(name) {
        this.#open.get(name)?.unattend();
        this.#open.delete(name);
        this.#looked.delete(name);
        this.#unseen.delete(name);
        if (this.#selected === name) this.#selected = "";
    }

    get name() { return this.sync.roster?.name || "the Hub"; }

    sessions = $derived.by(() => this.sync.copies.map((copy) => {
        const row = this.sync.roster?.sessions.find((s) => s.name === copy.name);
        return { name: copy.name, title: titleOf(row ?? copy), updatedAt: row?.updatedAt || copy.syncedAt };
    }).sort((a, b) => b.updatedAt - a.updatedAt));

    cloud = $derived.by(() => (this.sync.roster?.sessions ?? [])
        .filter((s) => !this.#arriving.has(s.name) && !this.sync.copies.some((c) => c.name === s.name))
        .map(({ name, title, updatedAt }) => ({ name, title: titleOf({ name, title }), updatedAt }))
        .sort((a, b) => b.updatedAt - a.updatedAt));

    /** On their way here to be opened, once the Hub lists them. */
    arriving = $derived.by(() => (this.sync.roster?.sessions ?? [])
        .filter((s) => this.#arriving.has(s.name) && !this.sync.copies.some((c) => c.name === s.name))
        .map(({ name, title }) => ({ name, title: titleOf({ name, title }) })));

    /** The session looked at. */
    get current() {
        return this.sync.copies.some((c) => c.name === this.#selected) ? this.#session(this.#selected) : null;
    }

    /** @param {string} name */
    #session(name) {
        let session = this.#open.get(name);
        if (!session) {
            session = new HubSession(this, name, this.#drafts.get(this.sync.roster?.id ?? "", name));
            this.#open.set(name, session);
        }
        return session;
    }

    /** One looked at since the page loaded. @param {string} name */
    opened(name) { return this.#open.get(name); }

    get #lastKey() { return "agex-hub-session:" + this.sync.roster?.id; }

    /** @param {string} name */
    switchTo(name) {
        this.#opening = "";
        this.#selected = name;
        this.#open.get(name)?.closeDelegate();
        writeLocal(this.#lastKey, name);
    }

    /** The session looked at last time, or the newest. */
    restore() {
        if (this.current || !this.sessions.length) return;
        const last = readLocal(this.#lastKey);
        this.switchTo(this.sessions.find((s) => s.name === last)?.name ?? this.sessions[0].name);
    }

    /** Whether it opened, as the last one asked for.
     *  @param {string} name @param {string} [forkOf] the session it was just forked from */
    async download(name, forkOf) {
        this.#opening = name;
        try {
            await this.sync.download(name, forkOf);
        } catch (error) {
            const title = this.cloud.find((s) => s.name === name)?.title ?? name;
            throw new Error(`Couldn’t download ${title}. ${errorText(error)}`);
        }
        if (this.#opening !== name) return false;
        this.switchTo(name);
        return true;
    }

    /** Bring a session just made or restored here, and open it.
     *  @param {string} name @param {string} [forkOf] */
    async #arrive(name, forkOf) {
        this.#arriving.add(name);
        try {
            await this.sync.refresh();
            await this.download(name, forkOf);
        } finally {
            this.#arriving.delete(name);
        }
    }

    /** A new, empty session, opened. */
    async create() {
        await this.#arrive(await this.#hub.createSession());
    }

    /** @param {string} name @param {string} title */
    async rename(name, title) {
        await this.#hub.renameSession(name, title);
        await this.sync.refresh();
    }

    /** Publish a session as a gist (`headless/publish.mjs`).
     *  @param {string} name @param {import("../publishing.js").Shape} shape @param {boolean} fresh */
    async publish(name, shape, fresh) {
        const { publishing } = this;
        if (!publishing) throw new Error("Reconnect to the Hub first.");
        const made = await publishing.publishSession(name, shape, fresh);
        // The links are what the person waits for, not the list.
        void this.sync.refresh();
        return made;
    }

    /** Fork a session, and open the fork.
     *  @param {string} name @param {"full" | "compact" | "fresh"} inherit */
    async fork(name, inherit) {
        await this.#arrive(await this.#hub.forkSession(name, inherit), name);
    }

    /** `work` on a session, its row saying what's under way. What fails is
     *  told above the list. @param {string} name @param {string} doing
     *  @param {string} failure @param {() => Promise<unknown>} work */
    async #background(name, doing, failure, work) {
        this.doing.set(name, doing);
        try {
            await work();
        } catch (error) {
            this.#tell(`${failure} ${errorText(error)}`, true);
        } finally {
            this.doing.delete(name);
        }
    }

    /** Move a session to the Hub's trash, off every device.
     *  @param {string} name */
    trash(name) {
        const title = this.sessions.find((s) => s.name === name)?.title ?? name;
        return this.#background(name, "Moving to trash…", `Couldn’t delete “${title}”.`, async () => {
            this.#trashed.add(name);
            try {
                await this.#hub.trashSession(name);
            } catch (error) {
                this.#trashed.delete(name);
                throw error;
            }
            await this.sync.refresh();
        });
    }

    /** Take a session out of the trash, back to this device.
     *  @param {string} name */
    untrash(name) {
        const title = titleOf(this.sync.trash.find((s) => s.name === name) ?? { name });
        return this.#background(name, "Restoring…", `Couldn’t restore “${title}”.`, async () => {
            await this.#hub.restoreSession(name);
            await this.#arrive(name);
        });
    }

    /** Delete what the trash shows here, for good. */
    async emptyTrash() {
        try {
            await this.#hub.emptyTrash(this.sync.trash.map((s) => s.name));
        } catch (error) {
            this.#tell(`Couldn’t empty the trash. ${errorText(error)}`, true);
        }
        await this.sync.refresh();
    }

    /** Whether it's on its way out of the list. @param {string} name */
    leaving(name) {
        const doing = this.doing.get(name);
        return doing !== undefined && doing !== FORKING;
    }

    /** What a download's row says. @param {string} name */
    progress(name) {
        const done = this.sync.downloading[name];
        if (done === undefined) return undefined;
        return done === null ? "Waiting…" : `${Math.floor(done * 100)}%`;
    }

    /** Forget the Hub, with everything of its sessions here. An installed
     *  app keeps its own. @param {import("./link.svelte.js").HubLink} link */
    async forget(link) {
        const id = this.id || rememberedHub() || "";
        const names = new Set([...this.sync.copies.map((copy) => copy.name), ...knownDbs(id).map((row) => row.session)]);
        await link.forget();
        this.#clear();
        for (const name of names) {
            await this.#forgetApp(name, new SessionDb(id, name), id)
                .catch((error) => console.warn("removing an app's data failed:", error));
        }
    }

    /** Another Hub's session may share a name. */
    #clear() {
        this.#open.clear();
        this.#looked.clear();
        this.#unseen.clear();
        this.notices = [];
        this.#selected = this.#opening = "";
    }

    /** Drop the copy here, once the Hub has what its app wrote. The Hub
     *  keeps the session. @param {string} name */
    async remove(name) {
        const db = new SessionDb(this.id, name);
        const { remote } = this.sync;
        const onHub = this.sync.roster?.sessions.some((row) => row.name === name);
        try {
            if (onHub) {
                if (remote?.capabilities.includes("apps") && knownDbs(this.id).some((row) => row.session === name)) await db.attach(remote);
                if (!await db.sent()) throw new Error("Its app has changes here that the Hub doesn’t have. Reconnect so they can be sent, then try again.");
            }
            await this.sync.remove(name);
            this.#leave(name);
            this.restore();
            await this.#forgetApp(name, db);
        } finally {
            await db.close();
        }
    }

    /** The same, its row saying so meanwhile. @param {string} name */
    removeHere(name) {
        return this.#background(name, "Removing…", "Couldn’t remove the copy.", () => this.remove(name));
    }
}

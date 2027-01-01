import { untrack } from "svelte";
import { startsLeft } from "../allowance.js";
import { Replaced, artifactsOf } from "../artifacts.js";
import { errorText } from "../errors.js";
import { gathered } from "../notes.js";
import { leftRunning } from "../status.js";
import { sendFailure } from "./contract.js";
import { HubApp } from "./hub-app.svelte.js";
import { Spoke } from "./spoke.svelte.js";
import { hasUnsent } from "./session-db.js";
import { SessionModel } from "./session-model.svelte.js";
import { titleOf } from "./title.js";
import { uploadProblem } from "./uploads.js";

/** @typedef {import("../session-view.js").SessionView} SessionView */
/** @typedef {import("../session-view.js").ChatView} ChatView */
/** @typedef {import("../session-view.js").ScheduleReport} ScheduleReport */
/** @typedef {import("./remote.js").RemoteHub} RemoteHub */

/** What a Hub that doesn't say otherwise can't do for a device.
 *  @type {Readonly<import("../session-view.js").Abilities>} */
const CAN = Object.freeze({ undo: false, attach: false, queue: false, deleteFiles: false, fold: false });
/** How often a session's activity is read: while something goes on, and
 *  for what may start. */
const ACTIVE_MS = 1000;
const QUIET_MS = 10_000;
/** The longest a message waits for what the app wrote to go first. */
const EDITS_MS = 1500;
/** @type {import("./port-host.js").ActivityReport} */
const NO_ACTIVITY = { delegates: [], background: [], queued: [] };

/** `now`, or `before` while they say the same, so nothing redraws.
 *  @param {Readonly<import("../session-view.js").Abilities>} before @param {import("../session-view.js").Abilities} now */
function sameAbilities(before, now) {
    return before.undo === now.undo && before.queue === now.queue && before.attach === now.attach && before.fold === now.fold ? before : Object.freeze(now);
}

/**
 * A downloaded session as the chat and the workbench show it. What it
 * reads comes from the copy on this device, so it opens offline. What the
 * person does goes to the Hub, and only while it's connected.
 *
 * @implements {SessionView}
 */
export class HubSession {
    name;
    replica = true;
    readonly = false;
    historyStamp = 0;
    appStamp = 0;
    get interruption() {
        const reason = this.turn.recovery || "The last turn was interrupted.";
        return reason + " Things it did outside the session may have gone through, so check before resuming.";
    }
    /** @type {string | null} */
    error = $state(null);
    /** @type {string | null} */
    notice = $state(null);
    composerProblem = $state("");
    /** Uploads under way, which the next message waits for. */
    attaching = $state(0);
    /** @type {import("../notes.js").SharedTab[]} */
    sharedTabs = $state([]);
    /** @type {readonly import("./contract.js").StoredRun[]} */
    runs = $state.raw([]);
    /** @type {readonly import("@agex-ts/world").Fold[]} */
    folds = $state.raw([]);
    /** @type {string[]} */
    files = $state.raw([]);
    /** Whether the saved history has been read. */
    loaded = $state(false);
    /** A message is on its way, not yet taken or refused. */
    sending = $state(false);
    /** Its turn, watched while its chat shows or it's at work (`attend`).
     *  What it last showed stays, over a lost connection too. */
    turn;

    /** What the copy here was last read at. An open file follows it. */
    head = $state("");

    /** What goes on beside its turn, as last read.
     *  @type {import("./port-host.js").ActivityReport} */
    #activity = $state.raw(NO_ACTIVITY);
    /** Whether that was read on this connection, since it was opened. */
    #current = $state(false);
    #reading = 0;
    /** How big the next request is and when the Hub folds, once it says.
     *  `live`: what the turn followed here had said by then.
     *  @type {import("./port-host.js").ContextReport & { live: number | null } | null} */
    #context = $state.raw(null);
    #measuring = 0;
    /** Asked to fold from here, and not yet done. */
    #folding = $state(false);
    /** The delegate looked at in its place. @type {HubDelegate | null} */
    delegate = $state.raw(null);
    /** Its app, while a preview shows it. @type {HubApp | null} */
    showing = null;

    #can = CAN;
    #hub;
    #draft;
    #read = 0;
    #acting = false;
    /** How many want its turn watched, and what ends that. */
    #wanted = 0;
    /** @type {(() => void) | null} */
    #unattend = null;
    /** Whether its chat shows. */
    #shown = false;
    /** Where the last undo from here left the session. */
    #undone = $state("");
    /** The connection the session was opened on. @type {RemoteHub | null} */
    #opened = $state.raw(null);
    #openError = $state("");

    /** @param {import("./hub-sessions.svelte.js").HubSessions} hub @param {string} name
     *  @param {ReturnType<import("./drafts.svelte.js").HubDrafts["get"]>} draft */
    constructor(hub, name, draft) {
        this.#hub = hub;
        this.name = name;
        this.#draft = draft;
        this.model = new SessionModel(this, hub);
        // The connection of the moment, as each one is a new object.
        const now = () => {
            const { remote } = this;
            if (!remote) throw new Error("Reconnect to the Hub first.");
            return remote;
        };
        this.turn = new Spoke({
            getRuns: (session) => now().getRuns(session),
            watch: (session, listener, resume) => now().watch(session, listener, resume),
            send: (session, message) => now().send(session, message),
            stop: (session) => now().stop(session),
        }, name, () => this.refresh());
    }

    get #row() { return this.#hub.sync.roster?.sessions.find((s) => s.name === this.name); }
    get #copy() { return this.#hub.sync.copies.find((c) => c.name === this.name); }

    get title() { return titleOf(this.#row ?? { name: this.name }); }
    /** Whether the Hub still has it. */
    get onHub() { return this.#row !== undefined; }
    get syncedAt() { return this.#copy?.syncedAt ?? 0; }

    /** The connection, once the session is open on it. */
    get remote() {
        const { remote } = this.#hub.sync;
        return remote !== null && remote === this.#opened ? remote : null;
    }

    /** Why nothing can be asked of the Hub, or empty. */
    get offline() {
        if (!this.#hub.sync.remote) return "Offline";
        if (!this.onHub) return "This session is no longer on the Hub.";
        return this.#openError;
    }

    /** Without a connection, what needs one has no control. */
    get can() {
        const { remote } = this;
        const has = remote?.capabilities ?? [];
        return this.#can = sameAbilities(this.#can, { ...CAN, undo: has.includes("undo") && has.includes("manage"), queue: has.includes("activity"),
            attach: has.includes("edits"), deleteFiles: has.includes("edits"), fold: has.includes("fold") });
    }

    /** An undo from here that nothing has followed yet. */
    get redoHead() { return this.can.undo && this.#undone && this.#undone === this.#copy?.head ? this.#undone : null; }

    get busy() { return this.turn.busy; }
    /** Whether it's at work, as its row says (see `status.js`), or null
     *  while the Hub's list knows better than what is watched here. */
    get working() {
        if (!this.turn.heard) return null;
        return this.busy || this.folding || (this.#current ? leftRunning(this) : null);
    }
    get configured() { return this.model.available; }
    get draft() { return this.#draft.text; }
    set draft(text) { this.#draft.text = text; }
    get attached() { return this.#draft.attached; }
    set attached(paths) { this.#draft.attached = paths; }

    /** As last measured, or as the turn has said since. */
    get context() {
        if (!this.remote || !this.#context) return null;
        const live = this.turn.context;
        return live !== null && (this.busy || live !== this.#context.live) ? live : this.#context.tokens;
    }
    get foldBudget() { return this.model.folding?.effective ?? this.#context?.budget ?? 0; }
    get foldable() { return this.#context?.foldable ?? false; }
    /** Whether it's being folded, from here or another device. */
    get folding() { return this.remote !== null && (this.#folding || (this.#current && (this.#activity.folding ?? false))); }

    get jobs() { return this.#activity.delegates; }
    get unread() { return this.jobs.filter((job) => job.unread).map((job) => job.name); }
    get doing() { return Object.fromEntries(this.jobs.flatMap(({ name, doing }) => (doing ? [[name, doing]] : []))); }
    get background() { return this.#activity.background; }
    /** Messages the agent hasn't read. One the turn just took is out
     *  before the Hub says so. */
    get queued() {
        const { queued } = this.#activity;
        const delivered = this.turn.delivered;
        return delivered.length ? queued.filter((note) => !delivered.includes(note.id)) : queued;
    }

    /** Notes other sessions left for its next turn. */
    get notes() {
        const { notes = [] } = this.#activity;
        const delivered = this.turn.delivered;
        return delivered.length ? notes.filter((note) => !delivered.includes(note.id)) : notes;
    }
    /** Whether one waits, or null while the Hub's list knows better. */
    get noted() { return this.remote && this.#current ? this.notes.length > 0 : null; }
    /** @param {string} name */
    titleOf(name) { return titleOf(this.#hub.sync.roster?.sessions.find((s) => s.name === name) ?? { name }); }

    /** Read what goes on again. The last read asked for wins. */
    async readActivity() {
        const { remote } = this;
        if (!remote?.capabilities.includes("activity")) {
            this.#activity = NO_ACTIVITY;
            this.#current = !!remote;
            return;
        }
        const reading = ++this.#reading;
        try {
            const activity = await remote.activity(this.name);
            if (reading !== this.#reading || remote !== this.remote) return;
            this.#activity = activity;
            this.#current = true;
        } catch {
            // The next read tries again, or the connection says it's gone.
        }
    }

    /** Measure the next request again. During a turn its own say theirs. */
    async readContext() {
        const { remote } = this;
        const measuring = ++this.#measuring;
        if (!remote?.capabilities.includes("context")) {
            this.#context = null;
            return;
        }
        try {
            const read = await remote.context(this.name);
            if (measuring !== this.#measuring) return;
            if (this.model.folding && this.model.folding.effective !== read.budget) this.checkModel();
            this.#context = { ...read, tokens: read.tokens ?? (this.busy ? this.context : null), live: this.turn.context };
        } catch {
            // The next turn's end tries again.
        }
    }

    /** Fold the conversation so far into a summary, on the Hub. */
    async foldNow() {
        const { remote } = this;
        if (!remote || this.folding || this.busy || !this.foldable) return;
        this.#folding = true;
        this.error = null;
        try {
            await remote.foldNow(this.name);
            await this.refresh();
        } catch (error) {
            // Cut off, it goes on there, and shows once this is back.
            if (remote === this.remote) this.error = `couldn’t fold: ${errorText(error)}`;
        } finally {
            await Promise.all([this.readActivity(), this.readContext()]);
            this.#folding = false;
        }
    }

    stopFold() { return this.#onHub((remote) => remote.stopFold(this.name)); }

    /** A message queued from here, shown at once. @param {string} id @param {string} text */
    showQueued(id, text) {
        this.#reading++;
        if (!this.#activity.queued.some((note) => note.id === id)) {
            this.#activity = { ...this.#activity, queued: [...this.#activity.queued, { id, text }] };
        }
    }

    /** @template T @param {(remote: RemoteHub) => Promise<T>} act */
    async #onHub(act) {
        const { remote } = this;
        if (!remote) throw new Error("Reconnect to the Hub first.");
        try {
            return await act(remote);
        } finally {
            await this.readActivity();
        }
    }

    /** @param {string} id */
    withdraw(id) { return this.#onHub((remote) => remote.withdraw(this.name, id)); }
    /** @param {string} id */
    stopCall(id) { return this.#onHub((remote) => remote.stopCall(this.name, id)); }

    /** @param {string} name */
    openDelegate(name) { this.delegate = new HubDelegate(this, name); }
    closeDelegate() { this.delegate = null; }

    /** A message the Hub refused goes back before what was typed since.
     *  @param {string} message */
    unsend(message) {
        const { words, paths, shares } = gathered([message]);
        this.sharedTabs = [...shares, ...this.sharedTabs.filter((s) => !shares.some((t) => t.tab === s.tab))];
        this.draft = [...words, ...(this.draft ? [this.draft] : [])].join("\n\n");
        this.attached = [...new Set([...paths, ...this.attached])];
    }

    /** Keep up with the copy and the connection. Call from an effect, for
     *  as long as the session shows. */
    follow() {
        const head = $derived(this.#copy?.head ?? "");
        $effect(() => {
            this.#shown = true;
            const release = untrack(() => this.attend());
            return () => {
                // The list goes on showing how it stood.
                const { working } = this;
                if (working !== null) this.#hub.sync.ran(this.name, working);
                this.#shown = this.#current = false;
                release();
            };
        });
        $effect(() => {
            this.head = head;
            void untrack(() => this.load());
            return () => { this.#read++; };
        });
        const watched = $derived(this.remote);
        $effect(() => {
            if (watched) untrack(() => this.checkModel());
        });
        const lively = $derived(this.busy || this.folding || this.queued.length > 0 || this.background.length > 0 || this.jobs.some((job) => job.status === "running"));
        $effect(() => {
            void watched;
            const every = lively ? ACTIVE_MS : QUIET_MS;
            untrack(() => void this.readActivity());
            const timer = setInterval(() => {
                if (!globalThis.document?.hidden) void this.readActivity();
            }, every);
            return () => clearInterval(timer);
        });
        $effect(() => {
            void [watched, head, this.busy];
            untrack(() => void this.readContext());
        });
    }

    /** Open it on the Hub and watch its turn, on every connection, until
     *  what this returns is called. A turn running then is watched to its
     *  end, so nothing of it is missing when its chat shows again. */
    attend() {
        this.#wanted++;
        this.#unattend ??= $effect.root(() => this.#attend());
        let held = true;
        return () => {
            if (!held) return;
            held = false;
            this.#wanted--;
            this.#rest();
        };
    }

    /** Stop watching, once nobody wants it and nothing runs. */
    #rest() {
        // Another may want it as the last lets go.
        queueMicrotask(() => { if (!this.#wanted && !this.turn.busy) this.unattend(); });
    }

    /** Stop watching, whatever runs. */
    unattend() {
        this.#unattend?.();
        this.#unattend = null;
        this.#opened = null;
    }

    #attend() {
        const onHub = $derived(this.onHub);
        $effect(() => {
            const { remote } = this.#hub.sync;
            this.#opened = null;
            this.#openError = "";
            if (!remote) return;
            // Not to be heard of again.
            if (!onHub) return untrack(() => this.turn.clear());
            let active = true;
            remote.openSession(this.name).then(() => {
                if (active) this.#opened = remote;
            }).catch((error) => {
                if (active) this.#openError = errorText(error);
            });
            return () => { active = false; };
        });
        const remote = $derived(this.remote);
        $effect(() => {
            if (!remote?.capabilities.includes("turns")) return;
            return untrack(() => {
                const leave = this.turn.watch();
                // Its copy may be behind, whether or not a turn runs.
                void this.turn.refresh();
                return leave;
            });
        });
        $effect(() => { if (!this.busy) this.#rest(); });
    }

    /** Read the copy on this device. */
    async load() {
        const { library } = this.#hub.sync;
        if (!library) return;
        const read = ++this.#read;
        try {
            const [runs, folds, files] = await Promise.all([library.runs(this.name), library.folds(this.name), library.files(this.name)]);
            if (read !== this.#read) return;
            this.runs = runs;
            this.folds = folds;
            this.files = files.filter((path) => path !== "skills" && !path.startsWith("skills/"));
            this.loaded = true;
        } catch (error) {
            if (read === this.#read) this.error = `This copy couldn’t be read. ${errorText(error)}`;
        }
    }

    /** Bring the copy up to date, then read it. */
    async refresh() {
        await this.#hub.sync.bring(this.name);
        // One never shown is read when it is.
        if (this.#shown || this.loaded) await this.load();
        this.checkModel();
    }

    /** What model it runs on now, and whether the Hub still can. */
    checkModel() {
        // A turn says so if it really can't run.
        this.model.refresh().catch((error) => console.warn(`${this.name}: checking its model failed:`, error));
    }

    /** Its turn, as its chat shows it. @returns {HubView} */
    view() { return new HubView(this); }

    /** What its app runs on, while a preview shows it. */
    app() { return new HubApp(this, this.#hub.id, () => this.#hub.sync.library); }

    /** @param {RemoteHub} remote */
    pendingEdits(remote) { return this.#hub.pendingEdits(this.name, remote); }

    /** Send what its app wrote here, so that a turn starts with it. The
     *  turn doesn't wait long for it, or fail with it. */
    async sendEdits() {
        const { remote } = this;
        if (!remote?.capabilities.includes("apps") || !hasUnsent(this.#hub.id, this.name)) return;
        const sent = this.#hub.flushEdits(this.name, remote)
            .catch((error) => console.warn(`sending ${this.name}'s app data failed:`, error));
        await Promise.race([sent, new Promise((resolve) => setTimeout(resolve, EDITS_MS))]);
    }

    /** @param {(remote: RemoteHub, runId: string) => Promise<void>} act */
    async #settle(act) {
        const { remote } = this;
        const last = this.runs.at(-1);
        if (this.#acting || last?.status !== "interrupted") return;
        if (!remote) throw new Error("Reconnect to the Hub first.");
        if (!remote.capabilities.includes("recovery")) throw new Error("This Hub can’t resume a turn from here.");
        this.#acting = true;
        this.error = null;
        try {
            await act(remote, last.runId);
        } finally {
            this.#acting = false;
        }
    }

    resume() {
        return this.#settle(async (remote, runId) => {
            const result = await remote.resume(this.name, runId);
            if (result.type === "error" || result.type === "not-sent") throw new Error(result.message);
        });
    }

    abandon() {
        return this.#settle(async (remote, runId) => {
            await remote.abandon(this.name, runId);
            await this.refresh();
        });
    }

    /** Back to where run `runId` began. Refused when the Hub has moved
     *  past what shows here, so nothing unseen is undone.
     *  @param {string} runId */
    undo(runId) {
        return this.#rewind((remote) => remote.undo(this.name, runId, this.head)).then((head) => { this.#undone = head; });
    }

    async redo() {
        const head = this.redoHead;
        if (head !== null) await this.#rewind((remote) => remote.redo(this.name, head));
    }

    /** @param {(remote: RemoteHub) => Promise<string>} move */
    async #rewind(move) {
        const { remote } = this;
        if (!remote) throw new Error("Reconnect to the Hub first.");
        this.error = null;
        try {
            return await move(remote);
        } catch (error) {
            if (/Stale workspace head/.test(errorText(error))) throw new Error("This session has changed on the Hub. Look over the latest, then try again.");
            throw error;
        } finally {
            await this.refresh();
        }
    }

    async refreshFiles() {
        await this.load();
    }

    /** A file as it is now. The copy gets what a turn writes once it
     *  ends, so while one runs the Hub is asked first.
     *  @param {string} path  under /workspace */
    async readFile(path) {
        void this.head;
        const { remote } = this;
        if (this.busy && remote?.capabilities.includes("files")) return remote.readFile(this.name, path).catch(() => this.#copied(path));
        return this.#copied(path);
    }

    /** @param {string} path  under /workspace */
    async #copied(path) {
        const { library } = this.#hub.sync;
        if (!library) throw new Error("The copy on this device isn’t open.");
        return library.readFile(this.name, path);
    }

    /** A reply's part. The copy has the files only as they are now, so one
     *  that a run after `at` wrote again isn't that reply's any more. The
     *  copy gets what a turn writes once it ends, so until then its reply's
     *  come from the Hub.
     *  @param {string} path @param {string | null} at  the reply's run, null for the turn running */
    readPart(path, at) {
        void this.head;
        const { remote } = this;
        const file = path.replace(/^\/workspace\//, "");
        if (at === null && remote?.capabilities.includes("files")) return remote.readFile(this.name, file).catch(() => this.#readCopied(file));
        if (!this.#hub.sync.library) return null;
        const since = at === null ? [] : this.runs.slice(this.runs.findIndex((run) => run.runId === at) + 1);
        const results = since.flatMap((run) => run.messages).flatMap((message) => message.parts).filter((part) => part.kind === "tool_result");
        if (artifactsOf(results).some((part) => part.path === path)) return Promise.reject(new Replaced());
        return this.#readCopied(file);
    }

    /** @param {string} file  under /workspace */
    #readCopied(file) {
        return this.#copied(file).catch((error) => {
            // The turn that wrote it is still running. It comes with the copy.
            if (this.busy) return /** @type {Promise<never>} */ (new Promise(() => {}));
            throw error;
        });
    }

    refuses = uploadProblem;

    /** Add files under uploads/ on the Hub: all of them, or none.
     *  @param {{ name: string, bytes: Uint8Array }[]} files */
    async importFiles(files) {
        if (files.length === 0) return [];
        const problem = this.refuses(files.map(({ name, bytes }) => ({ name, size: bytes.length })));
        if (problem) throw new Error(problem);
        const paths = await this.#edit((remote) => remote.importFiles(this.name, files));
        // The message can go before the copy here has them.
        void this.refresh();
        return paths;
    }

    /** @param {string} path  under /workspace */
    async removeFile(path) {
        await this.#edit((remote) => remote.removeFile(this.name, path));
        await this.refresh();
    }

    /** @template T @param {(remote: RemoteHub) => Promise<T>} change */
    async #edit(change) {
        const { remote } = this;
        if (!remote) throw new Error("Reconnect to the Hub first.");
        // The Hub refuses it too, but only once it has the files.
        if (this.busy) throw new Error("A turn is running. Change files once it ends.");
        try {
            return await change(remote);
        } catch (error) {
            if (/Hub disconnected/.test(errorText(error))) throw new Error("The connection to the Hub was lost. Try again once it’s back.");
            throw error;
        }
    }

    /** @returns {Promise<ScheduleReport>} */
    async readSchedules() {
        const { remote } = this;
        const none = { commit: null, issue: null, unknown: true, schedules: new Map(), errors: new Map() };
        if (!remote) return { ...none, note: this.offline ? "Schedules run on the Hub. Reconnect to see them." : "Connecting to the Hub…" };
        if (!remote.capabilities.includes("schedules")) return { ...none, note: "This Hub doesn’t share its schedules." };
        const report = await remote.schedules(this.name);
        const note = [report.globalPaused
            ? "All background work on the Hub is paused. Resume it in Settings."
            : `Schedules run on ${this.#hub.name}, whether or not Studio is open here.`];
        const left = startsLeft(report.budget);
        if (left) note.push(left);
        return {
            commit: report.commit,
            issue: report.issue,
            note: note.join(" "),
            schedules: new Map(report.schedules.map((row) => [row.name, {
                spec: row, state: row.state, nextDue: row.nextDue, hold: row.hold, held: row.held,
                running: row.running, last: row.last,
            }])),
            errors: new Map(report.errors.map(({ name, path }) => [name ?? path, { path, message: "This schedule file isn’t valid. Ask the agent to fix it." }])),
        };
    }

    /** From the copy here, which may be a moment behind.
     *  @param {string} _commit @param {string} path */
    async readDefinition(_commit, path) {
        return new TextDecoder().decode(await this.readFile(path.replace(/^\/workspace\//, "")));
    }

    /** @param {import("../session-view.js").ScheduleSpec} spec
     *  @param {"pause" | "resume" | "run"} action */
    async controlSchedule(spec, action) {
        const { remote } = this;
        if (!remote) throw new Error("Reconnect to the Hub first.");
        const result = await remote.controlSchedule(this.name, spec.name, spec.revision ?? "", action);
        return result && result.state !== "ok" ? { error: `manual run ${result.state}` } : null;
    }
}

/**
 * The turn a Hub runs, over the history saved here. Without a connection
 * both stay as they were last seen.
 *
 * @implements {ChatView}
 */
export class HubView {
    #session;
    #turn;

    /** @param {HubSession} session */
    constructor(session) {
        this.#session = session;
        this.#turn = session.turn;
    }

    get runs() { return /** @type {import("./contract.js").StoredRun[]} */ (this.#turn.visible(this.#session.runs)); }
    get ready() { return this.#session.loaded; }
    get problem() { return this.#turn.problem; }
    get busy() { return this.#turn.busy; }
    get prompt() { return this.#turn.prompt; }
    get live() { return this.#turn.live; }

    get hold() {
        const session = this.#session;
        if (session.offline) return session.offline;
        if (session.sending) return "Sending…";
        if (!this.#turn.ready) return "Connecting…";
        if (!this.busy && session.runs.at(-1)?.status === "interrupted") return "Resume the last turn or set it aside first.";
        return "";
    }

    /** The session watches it, shown or not (`HubSession.attend`). */
    watch() { return () => {}; }

    async refresh() {
        if (untrack(() => this.#session.remote)) await this.#turn.refresh();
    }

    /** @param {string} message */
    async send(message) {
        const session = this.#session;
        if (this.hold) return sendFailure("not-sent", new Error(this.hold || "Reconnect to the Hub first."));
        session.sending = true;
        session.error = null;
        try {
            await session.sendEdits();
            // The connection may have gone meanwhile.
            if (!session.remote) return sendFailure("not-sent", new Error(session.offline || "Reconnect to the Hub first."));
            const result = await this.#turn.send(message);
            // It may have started a turn, so it isn't put back to send again.
            if (result.type === "queued") session.showQueued(result.id, message);
            if (result.type === "error") return { ...result, message: result.message + " Check the history before sending again." };
            return result;
        } finally {
            session.sending = false;
        }
    }

    async stop() {
        if (this.#session.folding && !this.busy) return this.#session.stopFold();
        await this.#turn.stop();
    }
}

/**
 * One of a session's delegates, to read: its transcript, live while it
 * works. It isn't copied to this device, so it needs the Hub.
 *
 * @implements {SessionView}
 */
export class HubDelegate {
    name;
    replica = true;
    readonly = true;
    folding = false;
    historyStamp = 0;
    appStamp = 0;
    can = CAN;
    redoHead = null;
    busy = false;
    draft = "";
    composerProblem = "";
    /** @type {string[]} */
    attached = [];
    attaching = 0;
    /** @type {import("../notes.js").SharedTab[]} */
    sharedTabs = [];
    /** @type {string[]} */
    files = [];
    /** @type {never[]} */
    jobs = [];
    /** @type {string[]} */
    unread = [];
    /** @type {never[]} */
    background = [];
    /** @type {never[]} */
    queued = [];
    /** @type {never[]} */
    notes = [];
    /** @type {string | null} */
    error = $state(null);
    /** @type {string | null} */
    notice = null;

    #parent;

    /** @param {HubSession} parent @param {string} name */
    constructor(parent, name) {
        this.#parent = parent;
        this.name = name;
    }

    get title() { return this.name.slice(this.name.lastIndexOf(".") + 1); }
    get offline() { return this.#parent.offline; }
    get back() { return { title: this.#parent.title, open: () => this.#parent.closeDelegate() }; }
    get configured() { return true; }

    /** @returns {ChatView} */
    view() {
        const { remote } = this.#parent;
        return remote ? new Spoke(remote.delegatesOf(this.#parent.name), this.name) : new Unreachable(this.#parent);
    }

    /** @param {string} path  under /workspace */
    async readFile(path) {
        const { remote } = this.#parent;
        if (!remote) throw new Error("Reconnect to the Hub to see this.");
        return remote.delegateFile(this.#parent.name, this.name, path);
    }

    /** @param {string} path */
    readPart(path) { return this.readFile(path.replace(/^\/workspace\//, "")); }

    unsend() {}
    async refreshFiles() {}
    /** @returns {Promise<never>} */
    async #refuse() { throw new Error("A delegate’s session can only be read."); }
    resume() { return this.#refuse(); }
    abandon() { return this.#refuse(); }
    undo() { return this.#refuse(); }
    redo() { return this.#refuse(); }
    withdraw() { return this.#refuse(); }
    stopCall() { return this.#refuse(); }
    importFiles() { return this.#refuse(); }
    removeFile() { return this.#refuse(); }
    readSchedules() { return this.#refuse(); }
    readDefinition() { return this.#refuse(); }
    controlSchedule() { return this.#refuse(); }
}

/** A delegate's turns while the Hub can't be reached.
 *  @implements {ChatView} */
class Unreachable {
    #parent;
    /** @type {import("./contract.js").StoredRun[]} */
    runs = [];
    ready = false;
    busy = false;
    prompt = "";
    /** @type {import("../live-parts.js").LivePart[]} */
    live = [];

    /** @param {HubSession} parent */
    constructor(parent) { this.#parent = parent; }

    get hold() { return this.problem; }
    get problem() { return this.#parent.offline ? "Delegates are kept on the Hub. Reconnect to read this one." : ""; }
    watch() { return () => {}; }
    async refresh() {}
    async send() { return sendFailure("not-sent", new Error(this.problem)); }
    async stop() {}
}

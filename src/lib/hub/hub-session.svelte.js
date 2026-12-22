import { untrack } from "svelte";
import { Replaced, artifactsOf } from "../artifacts.js";
import { errorText } from "../errors.js";
import { sendFailure } from "./contract.js";
import { HubApp } from "./hub-app.svelte.js";
import { Spoke } from "./spoke.svelte.js";
import { titleOf } from "./title.js";

/** @typedef {import("../session-view.js").SessionView} SessionView */
/** @typedef {import("../session-view.js").ChatView} ChatView */
/** @typedef {import("../session-view.js").ScheduleReport} ScheduleReport */
/** @typedef {import("./remote.js").RemoteHub} RemoteHub */

/** What the Node Hub doesn't offer a device yet. */
const CAN = Object.freeze({ undo: false, attach: false, queue: false, deleteFiles: false, grant: false });
const CAN_UNDO = Object.freeze({ ...CAN, undo: true });

/** @param {number} ms */
const at = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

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
    folding = false;
    historyStamp = 0;
    appStamp = 0;
    interruption = "The last turn was interrupted. Things it did outside the session may have gone through, so check before resuming.";
    /** @type {string | null} */
    error = $state(null);
    /** @type {string | null} */
    notice = $state(null);
    composerProblem = $state("");
    /** @type {string[]} */
    attached = $state([]);
    /** @type {import("../notes.js").SharedTab[]} */
    sharedTabs = $state([]);
    /** @type {readonly import("./contract.js").StoredRun[]} */
    runs = $state.raw([]);
    /** @type {string[]} */
    files = $state.raw([]);
    /** Whether the saved history has been read. */
    loaded = $state(false);
    /** A message is on its way, not yet taken or refused. */
    sending = $state(false);
    /** The turn being watched, while its chat shows.
     *  @type {Spoke | null} */
    following = $state.raw(null);
    /** The session's model isn't one the Hub has now. */
    modelMissing = $state(false);

    /** What the copy here was last read at. An open file follows it. */
    head = $state("");

    #hub;
    #draft;
    #read = 0;
    #acting = false;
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
        if (!this.#hub.sync.remote) return "Offline. Your draft stays here until you send it.";
        if (!this.onHub) return "This session is no longer on the Hub.";
        return this.#openError;
    }

    /** Without a connection, what needs one has no control. */
    get can() {
        const { remote } = this;
        return remote?.capabilities.includes("undo") && remote.capabilities.includes("manage") ? CAN_UNDO : CAN;
    }

    /** An undo from here that nothing has followed yet. */
    get redoHead() { return this.can.undo && this.#undone && this.#undone === this.#copy?.head ? this.#undone : null; }

    get busy() { return this.following?.busy ?? false; }
    get configured() { return !this.modelMissing; }
    get draft() { return this.#draft.text; }
    set draft(text) { this.#draft.text = text; }

    /** A message the Hub refused goes back before what was typed since.
     *  @param {string} message */
    unsend(message) {
        this.draft = this.draft ? message + "\n\n" + this.draft : message;
    }

    /** Keep up with the copy and the connection. Call from an effect, for
     *  as long as the session shows. */
    follow() {
        const head = $derived(this.#copy?.head ?? "");
        const onHub = $derived(this.onHub);
        $effect(() => {
            this.head = head;
            void untrack(() => this.load());
            return () => { this.#read++; };
        });
        $effect(() => {
            const { remote } = this.#hub.sync;
            this.#opened = null;
            this.#openError = "";
            if (!remote || !onHub) return;
            let active = true;
            remote.openSession(this.name).then(() => {
                if (!active) return;
                this.#opened = remote;
                void this.checkModel();
            }).catch((error) => {
                if (active) this.#openError = errorText(error);
            });
            return () => { active = false; };
        });
    }

    /** Read the copy on this device. */
    async load() {
        const { library } = this.#hub.sync;
        if (!library) return;
        const read = ++this.#read;
        try {
            const [runs, files] = await Promise.all([library.runs(this.name), library.files(this.name)]);
            if (read !== this.#read) return;
            this.runs = runs;
            this.files = files.filter((path) => path !== "skills" && !path.startsWith("skills/"));
            this.loaded = true;
        } catch (error) {
            if (read === this.#read) this.error = `This copy couldn’t be read. ${errorText(error)}`;
        }
    }

    /** Bring the copy up to date, then read it. */
    async refresh() {
        await this.#hub.sync.refresh();
        await this.load();
        if (this.modelMissing) void this.checkModel();
    }

    /** Whether the Hub can still run the session's model. */
    async checkModel() {
        const { remote } = this;
        if (!remote?.capabilities.includes("models")) return;
        try {
            const { available } = await remote.modelOptions(this.name);
            if (remote === this.remote) this.modelMissing = !available;
        } catch {
            // A turn says so if it really can't run.
        }
    }

    /** A new view of the turn for each connection. @returns {HubView} */
    view() {
        const { remote } = this;
        const spoke = remote?.capabilities.includes("turns") ? new Spoke(remote, this.name, () => this.refresh()) : null;
        return new HubView(this, spoke);
    }

    /** What its app runs on, while a preview shows it. */
    app() { return new HubApp(this, this.#hub.sync.roster?.id ?? "", () => this.#hub.sync.library); }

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

    /** @param {string} path  under /workspace */
    async readFile(path) {
        void this.head;
        const { library } = this.#hub.sync;
        if (!library) throw new Error("The copy on this device isn’t open.");
        return library.readFile(this.name, path);
    }

    /** A reply's part. The copy has the files only as they are now, so one
     *  that a run after `at` wrote again isn't that reply's any more.
     *  @param {string} path @param {string | null} at  the reply's run */
    readPart(path, at) {
        void this.head;
        if (!this.#hub.sync.library) return null;
        const since = at === null ? [] : this.runs.slice(this.runs.findIndex((run) => run.runId === at) + 1);
        const results = since.flatMap((run) => run.messages).flatMap((message) => message.parts).filter((part) => part.kind === "tool_result");
        if (artifactsOf(results).some((part) => part.path === path)) return Promise.reject(new Replaced());
        return this.readFile(path.replace(/^\/workspace\//, "")).catch((error) => {
            // The turn that wrote it is still running. It comes with the copy.
            if (this.busy) return /** @type {Promise<never>} */ (new Promise(() => {}));
            throw error;
        });
    }

    /** @returns {Promise<never>} */
    async importFiles() { throw new Error("Files can’t be added to a Hub’s session yet."); }
    /** @returns {Promise<never>} */
    async removeFile() { throw new Error("Files can’t be deleted from a Hub’s session yet."); }

    /** @returns {Promise<ScheduleReport>} */
    async readSchedules() {
        const { remote } = this;
        const none = { commit: null, issue: null, unknown: true, schedules: new Map(), errors: new Map() };
        if (!remote) return { ...none, note: this.offline ? "Schedules run on the Hub. Reconnect to see them." : "Connecting to the Hub…" };
        if (!remote.capabilities.includes("schedules")) return { ...none, note: "This Hub doesn’t share its schedules." };
        const report = await remote.schedules(this.name);
        const { budget } = report;
        const note = [report.globalPaused
            ? "All background work on the Hub is paused. Resume it in Settings."
            : `Schedules run on ${this.#hub.name}, whether or not Studio is open here.`];
        if (budget && budget.left < budget.capacity) {
            note.push(`${budget.left} of ${budget.capacity} automatic starts left${budget.nextAt === null ? "" : `, one more ${at(budget.nextAt)}`}.`);
        }
        return {
            commit: report.commit,
            issue: report.issue,
            note: note.join(" "),
            schedules: new Map(report.schedules.map((row) => [row.name, {
                spec: row, state: row.state, nextDue: row.nextDue, hold: row.hold, held: row.held,
                delegates: row.canDelegate, running: row.running, last: row.last,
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
     *  @param {"pause" | "resume" | "run" | "grant" | "revoke"} action */
    async controlSchedule(spec, action) {
        const { remote } = this;
        if (!remote) throw new Error("Reconnect to the Hub first.");
        if (action === "grant" || action === "revoke") throw new Error("Change this on the Hub.");
        const result = await remote.controlSchedule(this.name, spec.name, spec.revision ?? "", action);
        return result && result.state !== "ok" ? { error: `manual run ${result.state}` } : null;
    }
}

/**
 * The turn a Hub runs, over the history saved here. Without a connection
 * there's no turn to follow, and the history still shows.
 *
 * @implements {ChatView}
 */
export class HubView {
    #session;
    #spoke;

    /** @param {HubSession} session @param {Spoke | null} spoke */
    constructor(session, spoke) {
        this.#session = session;
        this.#spoke = spoke;
    }

    get runs() { return /** @type {import("./contract.js").StoredRun[]} */ (this.#spoke?.visible(this.#session.runs) ?? this.#session.runs); }
    get ready() { return this.#session.loaded; }
    get problem() { return this.#spoke?.problem ?? ""; }
    get busy() { return this.#spoke?.busy ?? false; }
    get prompt() { return this.#spoke?.prompt ?? ""; }
    get live() { return this.#spoke?.live ?? []; }

    get hold() {
        const session = this.#session;
        if (session.offline) return session.offline;
        if (session.sending) return "Sending…";
        if (!this.#spoke?.ready) return "Connecting…";
        if (!this.busy && session.runs.at(-1)?.status === "interrupted") return "Resume the last turn or set it aside first.";
        return "";
    }

    watch() {
        const spoke = this.#spoke;
        if (!spoke) return () => {};
        const leave = spoke.watch();
        this.#session.following = spoke;
        return () => {
            leave();
            if (this.#session.following === spoke) this.#session.following = null;
        };
    }

    async refresh() {
        await this.#spoke?.refresh();
    }

    /** @param {string} message */
    async send(message) {
        const session = this.#session;
        if (!this.#spoke || this.hold) return sendFailure("not-sent", new Error(this.hold || "Reconnect to the Hub first."));
        session.sending = true;
        session.error = null;
        try {
            const result = await this.#spoke.send(message);
            // It may have started a turn, so it isn't put back to send again.
            if (result.type === "error") return { ...result, message: result.message + " Check the history before sending again." };
            return result;
        } finally {
            session.sending = false;
        }
    }

    async stop() {
        await this.#spoke?.stop();
    }
}

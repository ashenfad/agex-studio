/**
 * One session, as the chat shows it: its record, read from the
 * workspace, and each turn an agex-ts turn over it.
 *
 * The chat renders the stored runs (agex-ts's record) and, while a turn
 * runs, the `TurnEvent`s it streams; when the turn ends the record is
 * read again and the live view dropped.
 */

import { Policy, Sessions, Wake, noteParts, renderAnswer, scheduleStatuses } from "@agex-ts/world";
import { Agent, RunStream, ScriptedProvider } from "agex-ts";
import { dbRestores } from "./db-restore.svelte.js";
import { CollectingSessions, DELEGATE_TOOL_CALLS, StudioRunner, WAKES, cancelRunning, delegationOptions, keepEvent, openings, turnSoFar } from "./delegation.svelte.js";
import { buildModel, foldBudgetOf, thinkingOf } from "./model.js";
import { attachmentsOf, notesIn, notesOf, sharesOf, wordsOf } from "./notes.js";
import { lastReply, lastWords, notifyTurnEnded } from "./notify.js";
import { heardByVoice, liveCall } from "./persona-bridge.js";
import { sayTool } from "./persona-say.js";
import { viewTool } from "./view-tool.js";
import { primer } from "./primer.js";
import { profileFor, toolOptionsNow } from "./profile.js";
import { browserExtension } from "./browser-extension.svelte.js";
import { requestSecretTool } from "./request-secret.js";
import { requestSitesTool } from "./request-sites.js";
import { browserTool } from "./browser-tool.js";
import { setVariablesTool } from "./set-variables.js";
import { appendPart } from "./live-parts.js";
import { keepUnchanged } from "./runs.js";
import { SessionClock, scheduleHold } from "./schedules.js";
import { EVERYTHING } from "./session-view.js";
import { scriptedNow } from "./scripted.js";
import { getSettings, isConfigured } from "./settings.js";
import { looking } from "./status.js";
import { Gate, SessionBusy, turnLock, withoutTurns } from "./gate.js";
import { PLANE, metaOf, openStore } from "./store.js";
import { testAppTool } from "./test-app.js";
import { generateTitle, personTurns, titleDue, transcriptText } from "./titles.js";
import { errorText } from "./errors.js";
import { NEEDS_PATH, parseNeeds } from "./app-needs.js";
import { VARIABLES_KEY, applyVariables, putLiveVariables, variablesOf } from "./variables.js";
import { vault } from "./vault.svelte.js";
import { writeFile } from "./ws-paths.js";
import { sessionMedia } from "./image-compact.js";
import { fullImages } from "./media-read.js";

/** @typedef {import("agex-ts").Run} Run */
/** @typedef {import("@agex-ts/world").TurnEvent} TurnEvent */
/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** @typedef {import("@agex-ts/world").Fold} Fold */

/** @typedef {import("./live-parts.js").LivePart} LivePart */

/**
 * What a watcher of a session's turns is told: a turn started (with the
 * prompt that opened it: empty for a turn its delegates' answers woke),
 * one of its events, and its end (how it ended, and the agent's last
 * words, whole).
 *
 * @typedef {(
 *   | { type: "started", prompt: string }
 *   | { type: "event", event: TurnEvent }
 *   | { type: "ended", status: import("@agex-ts/world").RunStatus, reply: string, error: string | null }
 * )} TurnHappening
 */

/** This page's token. Each message it queues names it in its id, and
 *  the page holds a Web Lock named by it while it lives, so a page
 *  opening a session can tell a message queued for a turn still running
 *  in another page from one that a page closed or reloaded mid-turn
 *  left behind. */
const PAGE = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
const PAGE_LOCK = "agex-studio:page:";
/** How many messages this page has queued: the rest of each one's id. */
let queuedHere = 0;
/** Settles once this page holds its lock, or knows it can't. @type {Promise<void> | null} */
let pageHeld = null;

/** Hold this page's lock for as long as it lives. */
function holdPage() {
    pageHeld ??= new Promise((resolve) => {
        const locks = globalThis.navigator?.locks;
        if (locks === undefined) return resolve();
        locks
            .request(`${PAGE_LOCK}${PAGE}`, () => {
                resolve();
                return new Promise(() => {});
            })
            .catch(() => resolve());
    });
    return pageHeld;
}

/** The tokens of the pages open now: this one, and every page holding
 *  its lock. Without Web Locks, this one alone. */
async function livePages() {
    const live = new Set([PAGE]);
    const locks = globalThis.navigator?.locks;
    if (locks === undefined) return live;
    try {
        for (const lock of (await locks.query()).held ?? []) {
            if (lock.name?.startsWith(PAGE_LOCK)) live.add(lock.name.slice(PAGE_LOCK.length));
        }
    } catch {
        // unreadable: this page alone
    }
    return live;
}

/** What a turn here is refused with while another page's runs on the session. */
const TURN_ELSEWHERE = "a turn is running on this session in another tab; try again once it ends";

/** Both of what `a` and `b` let go, as one. @param {() => void} a @param {() => void} b */
const both = (a, b) => () => {
    a();
    b();
};

/** The page that queued a message, from its id; null for one no page queued.
 *  @param {string} id */
function queuedBy(id) {
    return /^q\.([0-9a-f]+)\./.exec(id)?.[1] ?? null;
}

/** @param {ChatSession} owner */
function interactiveOptions(owner) {
    return {
        ...toolOptionsNow(),
        ...delegationOptions(owner.name, () => owner.studio.sessions ?? [], getSettings().retentionHours),
    };
}

/**
 * What a session's delegates run with: its agent (capped as a
 * delegate's), `test_app`, `request_secret`, `set_variables` and, while
 * the browser extension is here, `request_sites` (which refuse, saying to
 * name what it needs in its answer) and `browser` (in its top session's
 * tabs), `ws-sessions` at their depth, and the chat session open on
 * one, which follows its turns.
 *
 * @param {ChatSession} owner
 * @returns {import("./delegation.svelte.js").RunnerHost}
 */
function runnerHost(owner) {
    return {
        agent: (opts) => owner.delegateAgent(opts),
        // a delegate tests its own app, seeded with its top session's storage
        tools: (ws) => [
            testAppTool({ ws, name: ws.session.split(".")[0] ?? ws.session, delegate: true }),
            // refused: a delegate says in its answer which key or sites it needs
            requestSecretTool({ name: ws.session, delegate: true }),
            // refused too: the variables are its top session's
            setVariablesTool({ name: ws.session, delegate: true }),
            // a delegate drives a site step by step in its top session's tabs
            ...(browserExtension.status === "found" ? [requestSitesTool({ name: ws.session, delegate: true }), browserTool({ name: ws.session, delegate: true })] : []),
        ],
        observe: (name) => owner.studio.opened(name),
        toolOptions: () => interactiveOptions(owner),
        // a delegate's run keeps the browser extension's port up, as a turn does
        hold: () => browserExtension.hold(),
    };
}

/** A message `say` failed to send: it neither started a turn nor was
 *  queued for one, so nothing has it but the caller. */
export class NotSent extends Error {
    /** @param {unknown} cause */
    constructor(cause) {
        super(`your message wasn't sent: ${errorText(cause)}`, { cause });
        this.name = "NotSent";
    }
}

/** One session, as the chat shows it. */
export class ChatSession {
    /** @type {string} */
    name;
    /** What the person can do with it from here. */
    can = EVERYTHING;
    title = $state("");
    /** When the session was made: kept so a turn's metadata is written
     *  at once, within the turn. */
    createdAt = 0;
    /** The session's record on the plane as last read or written here,
     *  whole: what a turn's start writes over keeps every field it
     *  doesn't set (`named`, `titledAt`). @type {Record<string, unknown>} */
    #meta = {};
    /** Its variables (`variables.js`), as last read or set here.
     *  @type {import("./variables.js").Variables} */
    variables = $state({});
    /** Counts `setVariables`' writes: a read that began before one is
     *  older than it. */
    #variablesSet = 0;
    /** @type {Run[]} */
    runs = $state([]);
    /** Undo, redo, fold and sync can change history without a turn event. */
    historyStamp = $state(0);
    /** @type {Fold[]} */
    folds = $state([]);
    /** @type {LivePart[]} */
    live = $state([]);
    /** What the person is writing, kept while they look elsewhere. */
    draft = $state("");
    /** A failed send belongs to the draft, even during another turn. */
    composerProblem = $state("");
    /** Files attached to the next message: added under uploads/ already,
     *  named to the agent with it. @type {string[]} */
    attached = $state([]);
    /** Tabs the person shared since their last message, named to the
     *  agent with the next one. @type {import("./notes.js").SharedTab[]} */
    sharedTabs = $state([]);
    /** The person's messages waiting in the inbox for the agent's next
     *  tool result: queued here while a turn runs, or in another tab.
     *  @type {{ id: string, text: string }[]} */
    queued = $state([]);
    /** Counts the changes made to `queued` here: a read of the inbox
     *  that began before one is older than it. */
    #queuedChanged = 0;
    busy = $state(false);
    /** A turn has ended and its record is being read back: its run is
     *  in `runs` already, so the live turn isn't drawn beside it while
     *  the rest (folds, files, title) is read. */
    settling = $state(false);
    /** The context the next request carries, in tokens, as the fold
     *  policy measures it; during a turn, the latest request's, as the
     *  provider reported it. Null until it's known. @type {number | null} */
    context = $state(null);
    /** A fold the person asked for is being written. */
    folding = $state(false);
    /** A turn ended while the person wasn't looking at the session (see
     *  `status.js`), and they haven't since. This page's only. */
    unseen = $state(false);
    /** One of those turns ended failed or interrupted. */
    attention = $state(false);
    /** What has the session's workspace to itself: a turn, a fold, a
     *  sync or an edit. */
    #gate = new Gate();
    /** What holds the gate now, as the page shows it: what a message
     *  just sent waits for. @type {import("./gate.js").Holder | null} */
    holding = $state(null);
    /** Messages sent here that have yet to start a turn or be queued for
     *  the one running: shown at once as the person's, while a sync, a
     *  fold or an edit of the session finishes first.
     *  @type {{ id: number, text: string }[]} */
    pending = $state([]);
    /** How many messages this session has sent here: the next one's id. */
    #sent = 0;
    /** The person stopped that fold: its ending isn't an error. */
    #foldStopped = false;
    /** The prompt of the turn running now. */
    prompt = $state("");
    /** @type {string | null} */
    error = $state(null);
    /** The head an undo left behind, which redo checks out again. */
    /** @type {string | null} */
    redoHead = $state(null);
    /** The answers the last undo gave back to the inbox, by note id:
     *  redo, bringing back the turns that read them, takes them back.
     *  @type {string[]} */
    #givenBack = [];
    /** @type {string[]} */
    files = $state([]);
    /** Bumped whenever the app under app/ may have changed (a tool call
     *  that wrote, an undo, a reload), so the preview looks again. */
    appStamp = $state(0);
    /** Bumped when another device's app data was taken in here: the
     *  preview offers to reload the app with it. */
    appDataStamp = $state(0);
    /** Bumped whenever the record is read again (a turn's end, an
     *  undo), so the artifacts a reply shows are read again too. */
    filesStamp = $state(0);
    /** The session's inbox (`ws.inbox()`), which every tab open on it
     *  shares and which outlives each turn's agent: a note queued
     *  mid-turn rides the next tool result, and a delegate's answer waits
     *  there to be read. What opens a woken turn (the notes that woke it)
     *  is told here as it is delivered, and shown as the live turn's
     *  opening. A delegate's own session, opened to read, has none here:
     *  its runner holds it. @type {import("@agex-ts/world").Inbox | null} */
    inbox = null;
    /** The session's call table (`store.calls`), shared as the inbox is,
     *  where its delegates' runs are kept; attached to the workspace, so
     *  a turn that ends stopped stops the delegates it asked.
     *  @type {import("@agex-ts/world").CallTable | null} */
    #calls = null;
    /** Stops listening for deliveries to the inbox. */
    #unlisten = () => {};
    /** A woken turn is starting, its opening not yet delivered. */
    #awaitingOpening = false;
    /** The helper this session delegates through, made when it opens,
     *  so its delegates outlive each turn's agent. A delegate's own
     *  session (one with a dot in its name) has none here: its runner
     *  holds it. @type {Sessions | null} */
    helper = null;
    /** Its delegates, as the strip shows them: the helper's jobs, copied
     *  when they change. @type {import("@agex-ts/world").Job[]} */
    jobs = $state([]);
    /** The delegates still running, or whose answers wait in the inbox
     *  unread. @type {string[]} */
    unread = $state([]);
    /** Its calls running on in the background (a test the person spoke
     *  over, say), as the strip shows them, copied with the jobs.
     *  @type {{ id: string, tool: string, summary: string, started: number }[]} */
    background = $state([]);
    /** @type {SessionClock | null} */
    #clock = null;
    /** Scheduled notes and delegates share the same wake budget. */
    #wake = new Wake(WAKES);
    /** Stops the loop that watches the inbox. @type {AbortController | null} */
    #watching = null;
    /** The last look found another tab's turn running on the session. */
    #turnElsewhere = false;
    /** When a failed automatic turn can try again, in epoch milliseconds. */
    #retryAt = Infinity;
    /** What wakes that loop early, when what it waits on may have
     *  changed: a turn ended, the person spoke.
     *  @type {Set<() => void>} */
    #nudges = new Set();
    /** A copy of the jobs being read, and whether another was asked for
     *  meanwhile. @type {Promise<void> | null} */
    #syncing = null;
    #syncAgain = false;
    /** How the last turn ended. @type {import("@agex-ts/world").RunStatus} */
    #lastStatus = "completed";
    /** The answers the turn running has collected through `sessions`
     *  (taken back from the inbox, to be read in the call's result).
     *  @type {import("@agex-ts/world").Answer[]} */
    #collected = [];
    /** Something the studio says about the session (answers waiting,
     *  say). @type {string | null} */
    notice = $state(null);
    /** @type {ReturnType<typeof setInterval> | null} */
    #poll = null;
    /** How often `#poll` copies the jobs, in milliseconds. @type {number | null} */
    #pollEvery = null;
    /** Each run's starting head, by run id (its undo point): where the
     *  run before it ended. @type {Record<string, string>} */
    starts = $state({});
    /** Frozen views of this session at a commit, for replies' artifacts.
     *  @type {Map<string, Promise<Workspace>>} */
    #views = new Map();
    /** @type {Workspace | null} */
    ws = null;
    /** @type {import("agex-ts").Session | null} */
    #turn = null;
    /** @type {Promise<unknown> | null} */
    #running = null;
    /** Called when the session's metadata changes. */
    /** @type {() => void} */
    onMeta = () => {};
    /** What follows this session's turns from outside it.
     *  @type {Set<(happening: TurnHappening) => void>} */
    #watchers = new Set();
    /** Kept through gaps with no viewers. Only this top-level turn,
     *  with adjacent text and thinking deltas joined as for delegates.
     *  @type {TurnEvent[] | null} */
    #turnEvents = null;

    /** The studio the session is open in: what the person is looking at,
     *  the sessions open beside it, and whether this one is being deleted.
     *  @type {Pick<import("./studio.svelte.js").Studio, "current" | "opened"> & Partial<Pick<import("./studio.svelte.js").Studio, "beingDeleted" | "sessions">>} */
    studio;

    /** @param {string} name @param {ChatSession["studio"]} studio */
    constructor(name, studio) {
        this.name = name;
        this.studio = studio;
        this.#gate.onChange = (holder) => (this.holding = holder);
    }

    /** Open the session's workspace (or take one already open) and read
     *  its record.
     *  @param {Workspace} [ws] */
    async open(ws) {
        this.ws = ws ?? (await (await openStore()).open(this.name, { profile: profileFor(this.name) }));
        if (!this.readonly) {
            const inbox = this.ws.inbox();
            const calls = this.ws.store.calls(this.name);
            this.ws.attachCalls(calls);
            this.inbox = inbox;
            this.#calls = calls;
            this.#unlisten = inbox.listen((notes) => this.#delivered(notes));
            const helper = new CollectingSessions(this.ws, new StudioRunner(this.ws, runnerHost(this)), { inbox, calls });
            helper.onCollect = async (answer) => {
                this.#collected.push(answer);
                // A pipe or redirect can hide every byte of an answer. Record
                // the read alongside its turn so undo never parses shell text.
                const run = this.ws?.currentTurn?.runId;
                if (!run || !this.ws || answer.branch === null) return;
                const plane = this.ws.plane(PLANE);
                const key = `collected/${run}`;
                // Resume uses the same run id but starts a fresh #collected.
                // Read the committed prefix and any pending writes in this turn.
                const previous = await plane.get(key);
                const started = answer.provenance.started;
                const read = { name: answer.branch, started: typeof started === "number" ? started : null };
                plane.set(key, [...(Array.isArray(previous) ? previous : []), read]);
            };
            this.helper = helper;
            // a page just opened starts nothing on its own: what waits (answers
            // that landed with no page open, delegates found lost) waits for the person
            await this.#wake.ended("cancelled");
            await holdPage();
            await this.#takeLeftovers();
        }
        await this.reload();
        if (!this.readonly) {
            await this.syncJobs();
            this.#watch();
            if (this.ws.settings.profile.commands?.["ws-cron"] && !scheduleHold()) {
                this.#clock = new SessionClock(this.ws, this.#gate, {
                    live: () => !this.#leaving(),
                    delegate: (schedule) => new StudioRunner(/** @type {Workspace} */ (this.ws), runnerHost(this), schedule),
                    onWake: () => this.#nudge(),
                    landed: async () => {
                        this.redoHead = null;
                        await this.refreshFiles();
                        this.filesStamp++;
                        this.appStamp++;
                        this.onMeta();
                    },
                });
                this.#clock.start();
            }
        }
        // a delegate opened while it runs: its turn from its start, then live
        // (unless its runner's events, arriving while this opened, caught it up)
        else if (openings[this.name] !== undefined && !this.busy) this.#catchUp();
    }

    /**
     * The commit run `i`'s files are read at: where the run after it
     * started, so its artifacts show as it left them; null for the
     * latest run (the files as they are now) or one with no record.
     *
     * @param {number} i
     */
    endOf(i) {
        const next = this.runs[i + 1];
        return next === undefined ? null : (this.starts[next.runId] ?? null);
    }

    /** This session frozen at `commit`, opened once. @param {string} commit */
    viewAt(commit) {
        let view = this.#views.get(commit);
        if (view === undefined) {
            view = openStore().then((store) => store.resolve(`${this.name}@${commit}`));
            this.#views.set(commit, view);
        }
        return view;
    }

    /** A reply's part, as the commit `at` has it, or now for the latest
     *  reply's. Null until the session is open. @param {string} path @param {string | null} at */
    readPart(path, at) {
        // an earlier reply's files are fixed at its commit; the latest's follow the files
        if (at === null) void this.filesStamp;
        const { ws } = this;
        if (ws === null) return null;
        return (at === null ? Promise.resolve(ws) : this.viewAt(at)).then((view) => view.files.read(path));
    }

    /** A delegate's session, opened to read: its runner works it. */
    get readonly() {
        return this.name.includes(".");
    }

    /** A follower can dispatch too, under the same turn lock. */
    get scheduleIssue() {
        if (this.readonly) return "Delegate sessions are read-only.";
        if (this.#clock === null) return scheduleHold() ?? "Scheduling is unavailable for this session.";
        return this.#clock.issue ?? scheduleHold();
    }

    /** @param {import("@agex-ts/world").ScheduleSpec} spec
     *  @param {"pause" | "resume" | "run" | "grant" | "revoke"} action */
    async controlSchedule(spec, action) {
        const issue = this.scheduleIssue;
        if (issue || !this.#clock) throw new Error(issue ?? "Scheduling is unavailable.");
        if (action === "run") return this.#clock.runNow(spec);
        if (action === "grant" || action === "revoke") await this.#clock.setDelegation(spec, action === "grant");
        else await this.#clock.setPaused(spec, action === "pause");
    }

    /** The schedules as they stand, or null before the session is open.
     *  @returns {Promise<import("./session-view.js").ScheduleReport | null>} */
    async readSchedules() {
        if (this.ws === null) return null;
        const issue = this.scheduleIssue;
        const { commit, schedules, errors } = await scheduleStatuses(this.ws, { hold: issue ? () => issue : scheduleHold });
        return { commit, schedules, errors, issue, note: "Scheduling active on this device while this chat is open in Studio." };
    }

    /** A schedule's file as it was committed, an invalid one's too.
     *  @param {string} commit @param {string} path */
    async readDefinition(commit, path) {
        if (this.ws === null) return "";
        const view = await this.ws.store.resolve(`${this.ws.session}@${commit}`, { root: this.ws.root });
        try {
            return new TextDecoder().decode(await view.files.read(path));
        } finally {
            await view.close();
        }
    }

    /** The parent of a delegate's session. */
    get parent() {
        return this.readonly ? this.name.slice(0, this.name.lastIndexOf(".")) : null;
    }

    /** Copy the helper's jobs for the strip, and which of them wait to
     *  be read; poll them while a turn or a delegate runs, as they change
     *  away from any turn. A copy asked for while one is read follows it. */
    syncJobs() {
        this.#syncAgain = this.#syncing !== null;
        this.#syncing ??= this.#sync().finally(() => (this.#syncing = null));
        return this.#syncing;
    }

    async #sync() {
        do {
            this.#syncAgain = false;
            const helper = this.helper;
            const inbox = this.inbox;
            const calls = this.#calls;
            if (helper === null || inbox === null || calls === null || helper.closed) {
                this.jobs = [];
                this.unread = [];
                this.background = [];
                break;
            }
            try {
                const changed = this.#queuedChanged;
                // a run another tab holds is lost once that tab has gone:
                // reconciled, its row says so (and the agent is told)
                if ((await calls.calls()).some((row) => row.state === "running" && row.owner !== calls.owner)) await calls.reconcile();
                const [jobs, pending, rows] = await Promise.all([helper.list(), inbox.pending(), calls.calls()]);
                // what was queued or taken back here meanwhile is newer: it stands
                if (changed === this.#queuedChanged) {
                    this.queued = pending.filter((note) => note.kind === "principal").map((note) => ({ id: note.id, text: note.text }));
                }
                // an answer waits as a note naming its run's row, which names the delegate
                const child = new Map(rows.map((row) => [row.id, row.child]));
                const waiting = new Set(pending.map((note) => (note.call === null ? null : child.get(note.call))));
                this.jobs = jobs.map((j) => ({ ...j }));
                // idle here, another tab's turn shows as it lands
                if (!this.busy && !this.folding) {
                    const release = await this.#gate.take("sync", ["turn", "fold", "sync", "edit"]);
                    if (release !== null) {
                        try {
                            await this.#followBranch();
                        } finally {
                            release();
                        }
                    }
                }
                this.unread = jobs.filter((j) => j.status === "running" || waiting.has(j.name)).map((j) => j.name);
                this.background = rows
                    .filter((row) => row.detached && row.state === "running" && row.child === null)
                    .map((row) => ({ id: row.id, tool: row.tool, summary: row.summary, started: row.started }));
            } catch (e) {
                // closing as it read, say: the next copy reads again
                if (this.helper === helper && !helper.closed) console.warn(`${this.name}: couldn't read its delegates:`, e);
            }
        } while (this.#syncAgain);
        // every second while a turn runs (an ask may start any time), a delegate
        // does, or a message waits for a turn, here or in another tab, to read
        // it; else every few seconds, for what another tab starts
        const running = this.busy || this.jobs.some((j) => j.status === "running") || this.background.length > 0 || this.queued.length > 0;
        const every = this.helper === null ? null : running ? 1000 : 5000;
        if (every === this.#pollEvery) return;
        if (this.#poll !== null) clearInterval(this.#poll);
        this.#poll = every === null ? null : setInterval(() => void this.syncJobs(), every);
        this.#pollEvery = every;
    }

    /** Notes reached the model: a woken turn's first are its opening.
     *  @param {readonly import("@agex-ts/world").Note[]} notes */
    #delivered(notes) {
        if (!this.#awaitingOpening || this.inbox === null) return;
        this.#awaitingOpening = false;
        this.opened(this.inbox.render(notes));
    }

    /** The turn running opened with `text` (a woken turn's, delivered
     *  once it started). @param {string} text */
    opened(text) {
        this.prompt = text;
    }

    /** A delegate's turn starts, when this session is that delegate's,
     *  open to read: with `prompt`, or as a woken turn, its opening to
     *  come. @param {string} prompt */
    begin(prompt) {
        this.busy = true;
        this.live = [];
        this.prompt = prompt;
    }

    /** A delegate's turn event, from its runner, when this session is
     *  that delegate's, open to read. @param {TurnEvent} event */
    observe(event) {
        // opened mid-turn: the turn so far, which its runner keeps this event in
        if (!this.busy) this.#catchUp(event);
        else this.#apply(event);
    }

    /** Opened while its delegate's turn runs: the turn from its start,
     *  as its runner kept it (how it opened, and its events so far), or
     *  `event` alone if it kept none.
     *  @param {TurnEvent} [event] */
    #catchUp(event) {
        this.begin(openings[this.name] ?? "");
        for (const kept of turnSoFar[this.name] ?? (event === undefined ? [] : [event])) this.#apply(kept);
    }

    /** A delegate's turn ended: its record is read again. */
    async observed() {
        try {
            await this.ws?.refresh();
            await this.#reloadAfter(() => (this.settling = true));
        } finally {
            this.live = [];
            this.busy = false;
            this.settling = false;
        }
        void this.#measure();
    }

    /** Whether the last turn was cut short by a provider error, so it
     *  can be resumed. */
    get interrupted() {
        return this.runs.at(-1)?.status === "interrupted";
    }

    /** Read the record, the folds, the files and the title again.
     *  `landed`, if given, runs in the same tick the runs take their
     *  place, before the rest is read.
     *  @param {() => void} [landed] */
    async reload(landed) {
        const ws = this.ws;
        if (ws === null) return;
        const reader = new Agent({ model: new ScriptedProvider([]) }).session(ws);
        this.runs = keepUnchanged(this.runs, await reader.runs());
        if (this.#turnEvents === null) this.historyStamp += 1;
        landed?.();
        /** @type {Record<string, string>} */
        const starts = {};
        const plane = ws.plane(PLANE);
        await Promise.all(
            this.runs.map(async (run) => {
                const turn = /** @type {{ before?: string } | null} */ (await plane.get(`turns/${run.runId}`));
                if (turn?.before) starts[run.runId] = turn.before;
            }),
        );
        this.starts = starts;
        this.folds = await ws.compaction.folds();
        const meta = await metaOf(ws);
        this.title = meta.title;
        this.createdAt = meta.createdAt;
        this.#meta = /** @type {Record<string, unknown> | null} */ (await ws.plane(PLANE).get("meta")) ?? {};
        const setBefore = this.#variablesSet;
        const variables = variablesOf(await plane.get(VARIABLES_KEY));
        // a set made while this read was out is newer: it stands
        if (setBefore === this.#variablesSet) {
            this.variables = variables;
            // a top session's world reads them live; a delegate's has its top session's
            if (!this.readonly) putLiveVariables(this.name, variables);
        }
        await this.refreshFiles();
        this.appStamp += 1;
        this.filesStamp += 1;
        void this.#measure();
    }

    /** Read the record again once a turn or a fold has ended: a failure
     *  is told in `error` (beside any the turn left), not thrown, so
     *  what ends the turn still runs.
     *  @param {() => void} [landed] as `reload` takes it */
    async #reloadAfter(landed) {
        try {
            await this.reload(landed);
        } catch (e) {
            this.error ??= `couldn't read the session back: ${errorText(e)}`;
        }
    }

    /** The next request's size, read again between turns. */
    async #measure() {
        const ws = this.ws;
        if (ws === null || this.busy || this.folding) return;
        try {
            const { tokens } = await this.#session(ws).context();
            if (!this.busy) this.context = this.runs.length > 0 ? tokens : null;
        } catch {
            // no model chosen, say: the meter waits for one
            this.context = null;
        }
    }

    /** Whether there's a turn since the last fold: something to fold. */
    get foldable() {
        const last = this.runs.at(-1)?.messages.at(-1)?.id;
        return last !== undefined && this.folds.at(-1)?.through !== last;
    }

    /**
     * Fold the conversation so far into a summary now, between turns, so
     * the next request starts small: the fold a budget would make, written
     * by the agent's model and committed on its own. Stop stops it; a
     * message sent meanwhile waits for it.
     */
    async foldNow() {
        const taken = await this.#gate.take("fold", ["turn", "fold"], () => this.ws !== null && !this.interrupted && this.foldable);
        const ws = this.ws;
        if (taken === null || ws === null) return taken?.();
        const turnHeld = await turnLock(this.name);
        if (turnHeld === null) {
            taken();
            this.error = TURN_ELSEWHERE;
            return;
        }
        const release = both(turnHeld, taken);
        await this.#followHolding(release);
        const session = this.#session(ws);
        this.folding = true;
        this.#foldStopped = false;
        this.error = null;
        this.redoHead = null;
        this.#turn = session;
        const run = (async () => {
            try {
                await session.fold();
            } catch (e) {
                if (!this.#foldStopped) this.error = `couldn't fold: ${errorText(e)}`;
            } finally {
                this.#turn = null;
                await this.#reloadAfter();
                this.folding = false;
                release();
                // the next request's size, now it starts from the fold
                void this.#measure();
                this.onMeta();
                // answers that landed while it folded
                this.#nudge();
            }
        })();
        await run;
    }

    async refreshFiles() {
        if (this.ws === null) return;
        // the skills mounted under skills/ are the studio's, not the session's work
        const all = await this.ws.files.list("/workspace", { recursive: true }).catch(() => []);
        this.files = all.filter((p) => p !== "skills" && !p.startsWith("skills/"));
    }

    /** A file's bytes as they are now. @param {string} path  under /workspace */
    async readFile(path) {
        if (this.ws === null) throw new Error("The session isn't open.");
        return this.ws.files.read(`/workspace/${path}`);
    }

    /** @param {string} path  under /workspace */
    async removeFile(path) {
        if (this.ws === null) return;
        await this.ws.files.remove(`/workspace/${path}`);
        await this.refreshFiles();
    }

    /** Keep the gate while taking the turn lock, sharing it with this
     *  tab's running schedules. A refused lock request must also free
     *  the gate if the browser reports an error.
     *  @param {() => void} release */
    async #lockTurn(release) {
        try {
            return await (this.#clock?.takeTurn() ?? turnLock(this.name));
        } catch (error) {
            release();
            throw error;
        }
    }

    /** The agent for the next turn: a new one each time, since an agent
     *  holds nothing and the settings may have changed. */
    /** @param {{ delegate?: boolean, session?: string, scheduled?: boolean }} [opts] a
     *  delegate's agent caps its tool calls per turn, and its model is
     *  its own session's (`session`, which names its affinity key) */
    #agent(opts = {}) {
        const s = getSettings();
        return new Agent({
            model: scriptedNow(s) ?? buildModel(s, { session: opts.session ?? this.name }),
            primer: opts.scheduled
                ? "You are running an unattended check. Use the workspace and report findings in your reply. You have no interactive browser, app preview, approval tools, or further delegation. File changes stay on your branch. Database and network writes are live."
                : primer(s, {
                    heard: heardByVoice(this.runs),
                    voice: !opts.delegate && this.#onCall() ? liveCall.name || "the voice" : null,
                    schedules: !opts.delegate && this.#clock !== null,
                }),
            settings: { thinking: thinkingOf(s), maxTokens: 16000 },
            compaction: foldBudgetOf(s) > 0 ? new Policy(foldBudgetOf(s)) : null,
            ...(opts.delegate && { maxToolCalls: DELEGATE_TOOL_CALLS }),
        });
    }

    /**
     * Keep a call with the live persona in the session's record, on its
     * plane: `calls/<id>`, the latest's id at `calls/last`. A turn
     * running now commits it with its own; else a commit of its own.
     *
     * @param {import("./persona-call.svelte.js").CallRecord} record
     */
    async recordCall(record) {
        const ws = this.ws;
        if (ws === null || this.readonly) return;
        await this.#gate.clearOf(["sync", "edit"]);
        if (this.ws !== ws) return;
        const plane = ws.plane(PLANE);
        plane.set(`calls/${record.id}`, record);
        plane.set("calls/last", record.id);
        if (!this.busy) await ws.autoCommit({ tool: "studio.call" });
    }

    /** The latest call kept in the session, or null.
     *  @returns {Promise<import("./persona-call.svelte.js").CallRecord | null>} */
    async lastCall() {
        const plane = this.ws?.plane(PLANE);
        if (plane === undefined) return null;
        const id = await plane.get("calls/last");
        if (typeof id !== "string") return null;
        return /** @type {import("./persona-call.svelte.js").CallRecord | null} */ (await plane.get(`calls/${id}`));
    }

    /** Whether the person is on a call with the live persona about this
     *  session: one runs, and this is its session, where its hand-offs
     *  go (on hold or not). */
    #onCall() {
        return liveCall.bridge !== null && liveCall.session === this.name;
    }

    /** The agent a delegate of this session runs on: this one's, its
     *  tool calls capped, its model the delegate's own session's.
     *  @param {{ delegate: boolean, session: string, scheduled?: boolean }} opts */
    delegateAgent(opts) {
        return this.#agent(opts);
    }

    /** An agex-ts session over `ws` for the next turn: the world's tools,
     *  `test_app`, and the inbox that outlives each agent.
     *  @param {Workspace} ws */
    #session(ws) {
        const helper = this.helper;
        return this.#agent().session(ws, {
            ...(this.inbox !== null && { inbox: this.inbox }),
            ...(helper !== null && { sessions: helper }),
            tools: [
                testAppTool(this),
                requestSecretTool(this),
                setVariablesTool(this),
                // the browser's tools only with the extension here to reach tabs through
                ...(browserExtension.status === "found" ? [requestSitesTool(this), browserTool(this)] : []),
                // what the person should hear and see, while they're on a call about this session
                ...(this.#onCall() ? [sayTool(this, liveCall.name || "the voice"), viewTool(this)] : []),
            ],
            // a test, a command or code (each run on a fork of the session)
            // runs on in the background once the person speaks, and its
            // end, a note, wakes the session as a delegate's answer does
            toolOptions: { ...(helper ? interactiveOptions(this) : toolOptionsNow()), ...(this.inbox !== null && { detach: true, wakes: true }) },
            // its tools' images by reference, once that's on, read from the sync repo when not here
            ...sessionMedia({ store: fullImages }),
        });
    }

    /**
     * Run a turn on `prompt`; resolves when it has ended and the record
     * is read back. A turn already running gets `prompt` as a note.
     * Until one or the other, `prompt` is in `pending`.
     *
     * @param {string} prompt
     * @param {(noteId: string | null) => void} [admitted] Receives the
     *   queued note's ID, or null as this prompt starts its own turn.
     * @param {(runId: string) => void} [started] The run ID from this
     *   call's own stream, if the runtime reaches RunStarted.
     * @throws {NotSent} when it fails before starting a turn or being
     *   queued: the message went nowhere.
     */
    async say(prompt, admitted, started) {
        if (this.ws === null) throw new NotSent(new Error("the session isn't open"));
        if (this.#leaving()) throw new NotSent(new Error("the session is being deleted"));
        // the person spoke (a note mid-turn too): answers may wake the session again
        this.#wake.heard();
        this.#nudge();
        this.notice = null;
        this.#sent += 1;
        const id = this.#sent;
        this.pending = [...this.pending, { id, text: prompt }];
        try {
            // a fold, a sync or an edit of this session goes first: the turn
            // starts from it; a turn running (or one another call started
            // meanwhile: a message sent beside this one, answers waking the
            // session) takes this one as a note
            const release = await this.#gate.take("turn", ["turn"], () => this.ws !== null);
            const ws = this.ws;
            if (ws === null) {
                release?.();
                throw new Error("the session isn't open");
            }
            if (release !== null && this.#leaving()) {
                release();
                throw new Error("the session is being deleted");
            }
            if (release === null) return await this.#queue(prompt, id, admitted);
            const turnHeld = await this.#lockTurn(release);
            if (turnHeld === null) {
                release();
                // another tab's turn runs on this session: the message rides it
                await this.#queue(prompt, id, admitted);
                void this.syncJobs();
                return;
            }
            const held = both(turnHeld, release);
            await this.#followHolding(held);
            /** @type {import("agex-ts").Session} */
            let session;
            try {
                session = this.#session(ws);
            } catch (e) {
                held();
                throw e;
            }
            const startedAt = ws.head;
            // the live turn shows it from here, in the same step
            this.#unpend(id);
            await this.#runTurn(session, async (apply) => {
                admitted?.(null);
                for await (const event of session.stream(prompt)) {
                    if (event.kind === "RunStarted") {
                        started?.(event.runId);
                        this.#started(event.runId, startedAt, prompt);
                    }
                    apply(event);
                }
            }, prompt, held);
        } catch (e) {
            if (this.#unpend(id)) throw new NotSent(e);
            throw e;
        }
    }

    /** The studio is deleting this session: no turn starts in it, the
     *  person's or one its inbox wakes. */
    #leaving() {
        return this.studio.beingDeleted?.(this.name) === true;
    }

    /** Take message `id` out of `pending`; whether it was there.
     *  @param {number} id */
    #unpend(id) {
        if (!this.pending.some((p) => p.id === id)) return false;
        this.pending = this.pending.filter((p) => p.id !== id);
        return true;
    }

    /** A message `say` didn't send, back in the composer with the files
     *  and tabs it named. @param {string} prompt */
    unsend(prompt) {
        this.#backToComposer([prompt]);
    }

    /**
     * Follow the session's turns, from now until the returned function
     * is called: each turn's start, its events and its end.
     *
     * @param {(happening: TurnHappening) => void} watcher
     * @returns {() => void}
     */
    watchTurns(watcher) {
        this.#watchers.add(watcher);
        return () => {
            this.#watchers.delete(watcher);
        };
    }

    /** Detached state for a viewer joining this session's own turn. */
    turnSnapshot() {
        return this.#turnEvents === null ? null : { prompt: this.prompt, events: structuredClone(this.#turnEvents) };
    }

    /** @param {TurnHappening} happening */
    #tell(happening) {
        if (happening.type === "started") this.#turnEvents = [];
        else if (happening.type === "ended") this.#turnEvents = null;
        else if (this.#turnEvents) keepEvent(this.#turnEvents, happening.event);

        // A watcher joining from another watcher sees this update in
        // its snapshot. Only deliver it to those already listening.
        for (const watcher of [...this.#watchers]) {
            if (!this.#watchers.has(watcher)) continue;
            try {
                watcher(happening);
            } catch (e) {
                console.warn("a watcher of the session's turns failed:", e);
            }
        }
    }

    /** Queue `prompt` for the turn running, to ride its next tool result;
     *  shown queued in the step that takes message `pendingId`, if any,
     *  out of `pending`.
     *  @param {string} prompt @param {number} [pendingId]
     *  @param {(noteId: string) => void} [admitted] */
    async #queue(prompt, pendingId, admitted) {
        if (this.inbox === null) throw new Error("a delegate's session takes no messages here");
        queuedHere += 1;
        const note = await this.inbox.put(prompt, { id: `q.${PAGE}.${queuedHere}` });
        this.#queuedChanged += 1;
        this.queued = [...this.queued, { id: note.id, text: prompt }];
        if (pendingId !== undefined) this.#unpend(pendingId);
        admitted?.(note.id);
    }

    /** Take back a message still waiting for the turn running; whether
     *  it was still waiting (one on its way to the model can't be).
     *  @param {string} id */
    async withdraw(id) {
        const taken = (await this.inbox?.withdraw(id)) ?? false;
        if (taken) {
            this.#queuedChanged += 1;
            this.queued = this.queued.filter((q) => q.id !== id);
        }
        return taken;
    }

    /** Continue the last turn, which an interruption cut short. */
    async resume() {
        const taken = await this.#gate.take("turn", ["turn", "fold"], () => this.ws !== null && this.interrupted && !this.#leaving());
        if (taken === null || this.ws === null) return taken?.();
        const turnHeld = await this.#lockTurn(taken);
        if (turnHeld === null) {
            taken();
            this.error = TURN_ELSEWHERE;
            return;
        }
        const release = both(turnHeld, taken);
        await this.#followHolding(release);
        const session = this.#session(/** @type {Workspace} */ (this.ws));
        await this.#runTurn(session, async () => {
            const out = await session.resume();
            // how it ended decides waking, as RunEnded does for a streamed turn
            // Ordinary chat cannot return either of the task-only outcomes.
            this.#lastStatus = /** @type {import("@agex-ts/world").RunStatus} */ (out.status);
            if (out.status !== "completed" && out.status !== "cancelled") this.error = `the turn ended ${out.status}${out.message ? `: ${out.message}` : ""}`;
        }, "(resuming)", release);
    }

    /** End the last turn, which an interruption cut short, as it stands. */
    async abandon() {
        const release = await this.#gate.take("edit", ["turn", "fold"], () => this.ws !== null && this.interrupted);
        if (release === null) return;
        try {
            if (this.ws === null) return;
            await this.#agent().session(this.ws).abandon("set aside by the person");
            await this.reload();
        } finally {
            release();
        }
    }

    /**
     * Run a turn, the session's gate taken for it: let go once its record
     * is read back.
     *
     * @param {import("agex-ts").Session} session
     * @param {(apply: (event: TurnEvent) => void) => Promise<void>} body
     * @param {string} prompt
     * @param {() => void} release
     */
    async #runTurn(session, body, prompt, release) {
        this.busy = true;
        this.error = null;
        this.live = [];
        this.prompt = prompt;
        this.redoHead = null;
        this.#turn = session;
        this.#lastStatus = "completed";
        this.#collected = [];
        void this.syncJobs();
        // the browser extension's port kept up, and the studio's tab kept, while it runs
        const letGo = browserExtension.hold();
        this.#tell({ type: "started", prompt });
        const run = (async () => {
            try {
                await body((event) => {
                    this.#apply(event);
                    this.#tell({ type: "event", event });
                });
            } catch (e) {
                this.error = errorText(e);
                // a turn that threw ended no better than one that failed
                this.#lastStatus = "failed";
            } finally {
                this.#turn = null;
                // a restore of the app's database it asked about goes unanswered
                dbRestores.cancel(this.name);
                // a woken turn that found nothing waiting opened on nothing
                this.#awaitingOpening = false;
                await this.#reloadAfter(() => (this.settling = true));
                // answers a call took from the inbox, its result cut off by a
                // stop: back for the next turn, before one can start
                await this.#handBackCollected();
                this.live = [];
                this.busy = false;
                this.settling = false;
                letGo();
                // told before a turn on what it missed can start
                this.#tell({ type: "ended", status: this.#lastStatus, reply: lastWords(this.runs.at(-1)), error: this.error });
                // what the person wrote after the agent's last tool call never
                // reached it: taken back before the session is let go, so a
                // turn starting next doesn't take it as its own note
                const missed = await this.#takeQueued();
                // A failed wake backs off. Stop waits for the person.
                try {
                    await this.#wake.ended(this.#lastStatus);
                } catch (error) {
                    this.error = `couldn't settle the turn's notes: ${errorText(error)}`;
                } finally {
                    release();
                }
                this.#ended();
                // the next request's size, now the turn's reply is in it
                void this.#measure();
                void this.syncJobs();
                this.onMeta();
                // the model names the session, when it's due, beside what follows
                void this.#retitle();
                // the next turn, or after a stop, theirs to edit
                if (missed !== "" && this.#lastStatus === "completed") void this.say(missed);
                else {
                    if (missed !== "") this.#backToComposer([missed]);
                    // answers that landed after its last tool call
                    this.#nudge();
                }
            }
        })();
        this.#running = run;
        await run;
    }

    /** A turn ended (the person's, a woken one, a resumed one): one the
     *  person wasn't looking at waits for them, and tells them if they
     *  asked to be told. */
    #ended() {
        if (looking(this.studio.current?.name === this.name)) return;
        this.unseen = true;
        if (this.#lastStatus === "failed" || this.#lastStatus === "interrupted") this.attention = true;
        notifyTurnEnded({ session: this.name, title: this.title, status: this.#lastStatus, reply: lastReply(this.runs.at(-1)), error: this.error });
    }

    /** The person is looking at the session: what ended while they
     *  weren't is seen. */
    seen() {
        this.unseen = false;
        this.attention = false;
    }

    /** The person's messages still waiting, taken back, as one. */
    async #takeQueued() {
        return (await this.#takeBack()).join("\n\n");
    }

    /**
     * Messages a page closed or reloaded mid-turn left in the inbox,
     * taken back into the composer as a session opens: the turn they were
     * queued for is gone, and the person decides whether to send them.
     */
    async #takeLeftovers() {
        const texts = await this.#takeBack();
        if (texts.length > 0) this.#backToComposer(texts);
    }

    /**
     * Take back the person's messages waiting in the inbox, but those
     * another page open now queued, for a turn running there; their texts.
     */
    async #takeBack() {
        const inbox = this.inbox;
        /** @type {string[]} */
        const texts = [];
        /** @type {Set<string>} */
        const taken = new Set();
        if (inbox === null) return texts;
        try {
            const live = await livePages();
            for (const note of await inbox.pending()) {
                if (note.kind !== "principal") continue;
                const page = queuedBy(note.id);
                if (page !== null && page !== PAGE && live.has(page)) continue;
                if (!(await inbox.withdraw(note.id))) continue;
                texts.push(note.text);
                taken.add(note.id);
            }
        } catch (e) {
            console.warn(`${this.name}: couldn't take back the messages still waiting:`, e);
        }
        this.#queuedChanged += 1;
        this.queued = this.queued.filter((q) => !taken.has(q.id));
        return texts;
    }

    /** Put messages that never reached the agent back in the composer,
     *  before what's written there: their words, the files they attached
     *  and the tabs they shared. @param {readonly string[]} texts */
    #backToComposer(texts) {
        /** @type {string[]} */
        const words = [];
        for (const text of texts) {
            const { paths, text: rest } = attachmentsOf(text);
            const { shares, text: said } = sharesOf(rest);
            if (said.trim() !== "") words.push(said);
            this.attached = [...new Set([...this.attached, ...paths])];
            this.sharedTabs = [...this.sharedTabs, ...shares.filter((s) => !this.sharedTabs.some((t) => t.tab === s.tab))];
        }
        if (this.draft.trim() !== "") words.push(this.draft);
        this.draft = words.join("\n\n");
    }

    /** A turn has started: note where it started from (what undoing it
     *  checks out), and the session's title and when it was last used.
     *  Written on the plane, so the turn's own commits carry them.
     *  @param {string} runId @param {string} head @param {string} prompt */
    #started(runId, head, prompt) {
        const plane = this.ws?.plane(PLANE);
        if (plane === undefined) return;
        plane.set(`turns/${runId}`, { before: head, at: Date.now() });
        const now = Date.now();
        // named for what was asked, not for the files or tabs it names
        const title = this.title || titleFrom(wordsOf(prompt ?? ""));
        // at once, so the turn's own commits carry it
        this.#meta = { ...this.#meta, title, createdAt: this.createdAt || now, updatedAt: now };
        plane.set("meta", this.#meta);
        this.title = title;
    }

    /**
     * Put files the person brought (uploaded, or from Drive) under
     * /workspace/uploads, replacing any of the same name, as one
     * commit; their paths. Not while a turn runs: its commits would take
     * them in as its own.
     *
     * @param {{ name: string, bytes: Uint8Array }[]} files
     */
    async importFiles(files) {
        if (this.ws === null || files.length === 0) return [];
        const release = await this.#gate.take("edit", ["turn"]);
        if (release === null) throw new Error("a turn is running; add files once it ends");
        try {
            const ws = this.ws;
            if (ws === null) return [];
            // a name is one path segment: no separators, and not . or ..
            const paths = files.map((f) => `${ws.root}/uploads/${f.name.replace(/[/\\]/g, "_").replace(/^\.*$/, (dots) => `${dots}file`)}`);
            await ws.exclusive(async () => {
                for (const [i, f] of files.entries()) await writeFile(ws.files.fs, /** @type {string} */ (paths[i]), f.bytes);
                await ws.autoCommit({ tool: "import", paths });
            });
            this.redoHead = null;
            await this.refreshFiles();
            this.onMeta();
            return paths;
        } finally {
            release();
        }
    }

    /** Wait for the turn running now, if any. */
    async settled() {
        await this.#running;
    }

    /**
     * Follow the session's branch when another tab moved it (a turn
     * there, an undo): the workspace moves to its head, what it had
     * pending committed onto it, and the record is read again. A turn
     * here then goes on from what that tab left, and an idle tab shows
     * it. Called holding the gate, or with the turn lock as well before
     * a turn.
     */
    async #followBranch() {
        const ws = this.ws;
        if (ws === null || this.readonly) return;
        if ((await ws.store.repo.branches.get(this.name)) === ws.head) return;
        if (ws.uncommitted) await ws.commit({ tool: "studio.follow" });
        else await ws.refresh();
        this.redoHead = null;
        await this.reload();
    }

    /**
     * Follow the session's branch before a turn or a fold that holds
     * `release` (the gate and the turn lock): if following fails, both
     * are let go and the failure shown before it is thrown, so neither
     * stays held and the person sees why nothing ran.
     *
     * @param {() => void} release
     */
    async #followHolding(release) {
        try {
            await this.#followBranch();
        } catch (e) {
            release();
            this.error = `couldn't catch up with the session: ${errorText(e)}`;
            throw e;
        }
    }

    /**
     * Run `fn` (a sync of this session) with the session to itself: it
     * waits for an edit, and nothing else starts until it ends. Refused
     * (`SessionBusy`) while a turn or a fold has it, here or in another
     * tab; their ends schedule the sync again.
     *
     * @template T
     * @param {() => Promise<T>} fn
     */
    async hold(fn) {
        const release = await this.#gate.take("sync", ["turn", "fold"]);
        if (release === null) throw new SessionBusy();
        try {
            return await withoutTurns(this.name, fn);
        } finally {
            release();
        }
    }

    /**
     * Run `fn` on the session's workspace (a fork taken of it, say) with
     * the session to itself: it waits for a sync or an edit; null, without
     * running it, while a turn or a fold has it.
     *
     * @template T
     * @param {(ws: Workspace) => Promise<T>} fn
     * @returns {Promise<T | null>}
     */
    async edit(fn) {
        const release = await this.#gate.take("edit", ["turn", "fold"], () => this.ws !== null);
        const ws = this.ws;
        if (release === null || ws === null) {
            release?.();
            return null;
        }
        try {
            return await fn(ws);
        } finally {
            release();
        }
    }

    /** Take in commits a sync pulled onto the branch: what is pending
     *  here commits onto them (merging), or the workspace reads them. */
    async adoptPulled() {
        const ws = this.ws;
        if (ws === null) return;
        if (ws.uncommitted) await ws.commit({ tool: "studio.sync" });
        else await ws.refresh();
        this.redoHead = null;
        await this.reload();
    }

    /** Stop call `id`, running on in the background: the agent hears in
     *  a note that it was stopped. @param {string} id */
    async stopCall(id) {
        try {
            await this.#calls?.kill(id);
        } finally {
            void this.syncJobs();
        }
    }

    /** Stop the turn running now, and the delegates it asked that are
     *  still running (those of earlier turns go on): a turn that ends
     *  stopped stops them on the call table attached to the workspace. */
    cancel() {
        this.#turn?.cancel("stopped by the person");
        // a fold stopped stops alone: the delegates are the last turn's
        if (this.folding) this.#foldStopped = true;
    }

    /**
     * Watch the inbox while the session is open: what waits there may
     * start a turn (`#maybeWake`). A check that starts none waits for
     * something that may change that (a turn's end, the person speaking)
     * or a few seconds, rather than read the inbox again at once.
     */
    #watch() {
        const stop = new AbortController();
        this.#watching = stop;
        void (async () => {
            while (!stop.signal.aborted) {
                try {
                    await this.inbox?.wait(undefined, { signal: stop.signal, poll: 1000 });
                    if (stop.signal.aborted) return;
                    // what landed shows at once: an answer, a message another tab queued
                    void this.syncJobs();
                    if (await this.#maybeWake()) continue;
                } catch (e) {
                    if (stop.signal.aborted) return;
                    console.warn(`${this.name}: watching its inbox failed:`, e);
                }
                // another tab's turn ends with no word here: look again soon
                const poll = this.#turnElsewhere ? 1000 : 5000;
                if (!stop.signal.aborted) await this.#changed(Math.min(poll, this.#retryAt - Date.now()), stop.signal);
            }
        })();
    }

    /** Settles after `ms`, on a `#nudge`, or as `signal` aborts.
     *  @param {number} ms @param {AbortSignal} signal */
    #changed(ms, signal) {
        return new Promise((resolve) => {
            const done = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", done);
                this.#nudges.delete(done);
                resolve(undefined);
            };
            const timer = setTimeout(done, ms);
            signal.addEventListener("abort", done, { once: true });
            this.#nudges.add(done);
        });
    }

    /** Something the inbox's watcher waits on may have changed. */
    #nudge() {
        for (const done of [...this.#nudges]) done();
    }

    /**
     * Whether the inbox started a turn while idle. Answers and schedule
     * notes share the wake budget. Failed wakes retry with backoff, a
     * stop waits for the person, and queued messages refill the budget.
     */
    async #maybeWake() {
        this.#retryAt = Infinity;
        // a sync or an edit of this session finishes first; a turn or a
        // fold nudges the watcher when it ends
        const taken = await this.#gate.take("turn", ["turn", "fold"], () => this.ws !== null && this.helper !== null && this.#watching !== null && isConfigured(getSettings()) && !this.#leaving());
        const ws = this.ws;
        const inbox = this.inbox;
        if (taken === null || ws === null || inbox === null) {
            taken?.();
            return false;
        }
        // another tab's turn on this session reads what waits, or wakes for it after
        const turnHeld = await this.#lockTurn(taken);
        this.#turnElsewhere = turnHeld === null;
        if (turnHeld === null) {
            taken();
            return false;
        }
        const release = both(turnHeld, taken);
        /** @type {import("@agex-ts/world").WakeDecision} */
        let decision;
        try {
            decision = await this.#wake.next(inbox);
        } catch (e) {
            release();
            throw e;
        }
        if (decision.kind === "notYet") this.#retryAt = decision.at;
        if (decision.kind === "spent" && decision.say) {
            this.notice = decision.reason === "failed"
                ? "Three automatic turns failed. Write again to let the agent retry."
                : "Automatic turns have reached their limit. The agent will read pending notes when you next write.";
        }
        if (decision.kind !== "woken" && decision.kind !== "message") {
            release();
            return false;
        }
        await this.#followHolding(release);
        if (this.#watching === null) {
            release();
            return false;
        }
        /** @type {import("agex-ts").Session} */
        let session;
        try {
            session = this.#session(ws);
        } catch (error) {
            release();
            throw error;
        }
        const startedAt = ws.head;
        if (decision.kind === "message") {
            // the person's words (from another tab, whose turn ended first) open
            // the turn as its message, after the answers waiting with them
            /** @type {string} */
            let text;
            try {
                [text] = await this.#wake.take(inbox, decision, { vision: toolOptionsNow().vision });
            } catch (e) {
                release();
                throw e;
            }
            if (text === "") {
                release();
                return false;
            }
            void this.syncJobs();
            await this.#runTurn(
                session,
                async (apply) => {
                    for await (const event of session.stream(text)) {
                        if (event.kind === "RunStarted") this.#started(event.runId, startedAt, text);
                        apply(event);
                    }
                },
                text,
                release,
            );
            return true;
        }
        this.#awaitingOpening = true;
        await this.#runTurn(
            session,
            async (apply) => {
                for await (const event of new RunStream(session, { wake: true })) {
                    if (event.kind === "RunStarted") this.#started(event.runId, startedAt, null);
                    apply(event);
                }
            },
            // its opening is what woke it, told as it's delivered
            "",
            release,
        );
        return true;
    }

    /**
     * Undo run `runId` and everything after it: the workspace, the
     * conversation and the folds go back to where that turn started.
     * History is kept, so `redo` brings it all back.
     *
     * A remote request also checks its precondition under the gate and
     * cross-tab turn lock. A refused request must not look successful.
     *
     * @param {string} runId
     * @param {(ws: Workspace) => Promise<void>} [check]
     */
    async undo(runId, check) {
        /** @param {Workspace} ws */
        const rewind = async (ws) => {
            if (check) await check(ws);
            const at = this.runs.findIndex((run) => run.runId === runId);
            if (check && at < 0) throw new Error("Unknown run");
            const turn = /** @type {{ before?: string } | null} */ (await ws.plane(PLANE).get(`turns/${runId}`));
            if (!turn?.before) throw new Error("this turn's starting point isn't recorded, so it can't be undone");
            // the turns undone are unsaid before the checkout, so nothing they
            // started lands a change on the files it puts back
            this.#givenBack = await this.#unsay(at < 0 ? [] : this.runs.slice(at));
            const head = ws.head;
            await ws.checkout(turn.before);
            this.redoHead = head;
            await this.reload();
            // what follows is the person's: they're editing the conversation,
            // and the answers given back wait for their next message
            await this.#wake.ended("cancelled");
            return ws.head;
        };
        const result = check ? await this.hold(async () => {
            if (!this.ws) throw new Error("Session closed");
            return rewind(this.ws);
        }) : await this.edit(rewind);
        if (result === null) return;
        void this.syncJobs();
        this.onMeta();
        return result;
    }

    /**
     * Unsay `cut`, the runs an undo takes away: the calls and delegates
     * they started stop, and the agent is never told of them; the answers
     * they read are queued again for the turns that replace them, the
     * ids of those notes returned. Redo doesn't say the calls again.
     *
     * @param {Run[]} cut
     * @returns {Promise<string[]>}
     */
    async #unsay(cut) {
        const calls = this.#calls;
        if (calls === null || cut.length === 0) return [];
        const plane = this.ws?.plane(PLANE);
        const owed = [];
        for (const run of cut) {
            const reads = /** @type {{ name: string, started: number | null }[] | null | undefined} */ (await plane?.get(`collected/${run.runId}`));
            if (reads) owed.push(...reads);
        }
        await calls.unsay(cut.map((run) => run.runId));
        for (const name of answersRead(cut, this.name)) owed.push({ name, started: null });
        return this.#redeliver(owed);
    }

    /**
     * Give back the answers the turn just ended collected through
     * `sessions` that the conversation doesn't show. A `sessions result`,
     * or an ask that waited, takes the answer's note back from the inbox
     * and hands the model the answer in its result; a stop that came as
     * the call returned cut that result off, so no turn has read the
     * answer. One the conversation shows, from this turn or an earlier
     * one, stays read. Only a turn stopped or failed cuts a call off.
     */
    async #handBackCollected() {
        const collected = this.#collected;
        this.#collected = [];
        if (this.#lastStatus === "completed") return;
        const owed = collected.filter((answer) => answer.branch !== null && !answerShown(this.runs, answer));
        if (owed.length === 0) return;
        try {
            await this.#redeliver(
                owed.map((answer) => {
                    const started = answer.provenance.started;
                    return { name: /** @type {string} */ (answer.branch), started: typeof started === "number" ? started : null };
                }),
            );
        } catch (e) {
            console.warn(`${this.name}: couldn't give back the answers a stopped turn collected:`, e);
        }
    }

    /** Take back the answers the last undo gave back that still wait:
     *  one a turn has read since stays read. */
    async #takeBackGiven() {
        const given = this.#givenBack;
        this.#givenBack = [];
        for (const id of given) {
            try {
                await this.inbox?.withdraw(id);
            } catch (e) {
                console.warn(`${this.name}: couldn't take back an answer an undo gave back:`, e);
            }
        }
    }

    /**
     * Queue again the answers `owed` names, which the conversation as it
     * stands never read: each a delegate's full name and when the run
     * that answered started (an answer's `provenance.started`), or null
     * for the delegate's latest run. One whose ask was unsaid too is left
     * alone, and so is one running or still waiting to be read. The ids
     * of the notes queued.
     *
     * @param {readonly { name: string, started: number | null }[]} owed
     * @returns {Promise<string[]>}
     */
    async #redeliver(owed) {
        const calls = this.#calls;
        const inbox = this.inbox;
        /** @type {string[]} */
        const queued = [];
        if (calls === null || inbox === null || owed.length === 0) return queued;
        const [rows, children, pending] = await Promise.all([calls.calls(), calls.children(), inbox.pending()]);
        const waiting = new Set(pending.map((note) => note.call));
        /** @type {Map<string, import("@agex-ts/world").Call>} */
        const runs = new Map();
        for (const { name, started } of owed) {
            if (children.get(name)?.unsaid !== false) continue;
            const mine = rows.filter((call) => call.child === name);
            const row = started === null ? mine.at(-1) : mine.find((call) => call.started === started);
            if (row === undefined || row.state === "running" || row.quiet || waiting.has(row.id)) continue;
            runs.set(row.id, row);
        }
        for (const row of [...runs.values()].sort((a, b) => a.started - b.started)) {
            try {
                const { text, label, answer } = noteParts(row, row.state === "done" ? await calls.output(row.id) : null);
                queued.push((await inbox.put(text, { kind: "mechanism", label, call: row.id, answer })).id);
            } catch (e) {
                // the others still go back
                console.warn(`${this.name}: couldn't queue ${row.child}'s answer again:`, e);
            }
        }
        return queued;
    }

    /** Bring back what the last undo took away. */
    async redo() {
        const release = await this.#gate.take("edit", ["turn", "fold"], () => this.ws !== null && this.redoHead !== null);
        if (release === null) return;
        try {
            if (this.ws === null || this.redoHead === null) return;
            await this.ws.checkout(this.redoHead);
            this.redoHead = null;
            // the turns brought back read the answers their undo gave back
            await this.#takeBackGiven();
            await this.reload();
        } finally {
            release();
        }
        this.onMeta();
    }

    /** Give the session a title. @param {string} title */
    async rename(title) {
        // beside a turn or a fold, whose commits take it in too; not
        // beside a sync or an edit, which move the workspace under it
        await this.#gate.clearOf(["sync", "edit"]);
        if (this.ws === null) return;
        const plane = this.ws.plane(PLANE);
        const meta = /** @type {object | null} */ (await plane.get("meta")) ?? {};
        // the person's name: the model's stop for good
        this.#meta = { ...meta, title, named: true, updatedAt: Date.now() };
        plane.set("meta", this.#meta);
        await this.ws.autoCommit({ tool: "studio.rename" });
        this.title = title;
        this.onMeta();
    }

    /**
     * Set or remove variables (a value sets one, null removes it), or
     * say what is wrong with the change, a line each, changing nothing.
     * Its world has them at its next tool call. Committed at once, beside
     * a turn too (as a rename is): a turn ending may have made its last
     * commit already.
     *
     * @param {Record<string, unknown>} changes
     * @returns {Promise<string[]>} what is wrong, empty when set
     */
    async setVariables(changes) {
        if (this.readonly) return ["a delegate's variables are its session's: set them there"];
        await this.#gate.clearOf(["sync", "edit"]);
        const ws = this.ws;
        if (ws === null) return ["the session isn't open"];
        const plane = ws.plane(PLANE);
        const current = variablesOf(await plane.get(VARIABLES_KEY));
        const { next, errors } = applyVariables(current, changes, { taken: await this.#keyNames(ws) });
        if (next === null) return errors;
        plane.set(VARIABLES_KEY, next);
        this.#variablesSet += 1;
        this.variables = next;
        putLiveVariables(this.name, next);
        await ws.autoCommit({ tool: "studio.variables" });
        // the studio hears of it, and sync with it
        this.onMeta();
        return [];
    }

    /** The names a variable can't have, each with why: the keys this
     *  session's agent has, and the secrets its app declares.
     *  @param {Workspace} ws */
    async #keyNames(ws) {
        /** @type {Record<string, string>} */
        const taken = {};
        for (const name of Object.keys(vault.agentSecrets(this.name))) taken[name] = "one of this session's keys";
        /** @type {string | null} */
        let text = null;
        try {
            text = new TextDecoder().decode(await ws.files.read(`/workspace/${NEEDS_PATH}`));
        } catch {
            // no app/agex.json: the app declares nothing
        }
        for (const need of parseNeeds(text).needs.secrets) {
            if (!Object.hasOwn(taken, need.name)) taken[need.name] = `a secret ${NEEDS_PATH} declares`;
        }
        return taken;
    }

    /**
     * Let the model name the session from its conversation, when that's
     * due (see `titles.js`): the person's own sessions only, on their
     * model, a failure leaving the name as it was.
     */
    async #retitle() {
        const ws = this.ws;
        const s = getSettings();
        if (ws === null || this.readonly || !isConfigured(s) || s.accessMode === "scripted") return;
        const plane = ws.plane(PLANE);
        const turns = personTurns(this.runs);
        if (!titleDue(/** @type {any} */ (await plane.get("meta")), turns)) return;
        /** @type {string | null} */
        let title;
        try {
            title = await generateTitle(buildModel(s, { session: this.name }), transcriptText(this.runs), { thinking: thinkingOf(s) });
        } catch {
            return;
        }
        if (title === null || this.ws !== ws) return;
        await this.#gate.clearOf(["sync", "edit"]);
        // read again: the person may have renamed it, or a later turn named it, meanwhile
        const meta = /** @type {any} */ (await plane.get("meta")) ?? {};
        if (meta.named === true || (typeof meta.titledAt === "number" && meta.titledAt >= turns)) return;
        this.#meta = { ...meta, title, titledAt: turns };
        plane.set("meta", this.#meta);
        // a turn running now commits it with its own; else a commit of its own
        if (!this.busy) await ws.autoCommit({ tool: "studio.title" });
        this.title = title;
        this.onMeta();
    }

    /** Final teardown, unlike a sync's temporary close and reopen. Wait
     *  through the turn's last inbox writes, even after "ended", and
     *  exclude new wakes while the clock and delegates are closing. */
    async retire() {
        const release = await this.#gate.take("edit", []);
        try {
            await this.close();
            this.#watchers.clear();
        } finally {
            release?.();
        }
    }

    async close() {
        this.#watching?.abort();
        this.#watching = null;
        this.#unlisten();
        await this.#clock?.close();
        this.#clock = null;
        // its delegates stop with it: closing waits for running ones
        if (this.helper !== null) {
            await cancelRunning(this.helper);
            await this.helper.close();
            this.helper = null;
        }
        if (this.#calls !== null) {
            if (this.ws?.calls === this.#calls) this.ws.attachCalls(null);
            this.#calls.close();
            this.#calls = null;
        }
        if (this.#poll !== null) clearInterval(this.#poll);
        this.#poll = null;
        this.#pollEvery = null;
        for (const view of this.#views.values()) void view.then((v) => v.close(), () => undefined);
        this.#views.clear();
        // the inbox closes with its workspace
        await this.ws?.close();
        this.ws = null;
        this.inbox = null;
    }

    /** @param {TurnEvent} event */
    #apply(event) {
        const tool = appendPart(this.live, event);
        switch (event.kind) {
            case "ToolEnded":
                // a call may have written the app; the preview looks again
                this.appStamp += 1;
                if (event.name === "sessions" || (event.name === "terminal" && String(tool?.args.command).includes("ws-sessions"))) void this.syncJobs();
                break;
            case "Delivered": {
                const gone = new Set(event.notes.map((n) => n.id));
                this.#queuedChanged += 1;
                this.queued = this.queued.filter((q) => !gone.has(q.id));
                break;
            }
            case "Usage":
                this.context = event.inputTokens;
                break;
            case "Compacted":
                if (typeof event.tokensAfter === "number") this.context = event.tokensAfter;
                break;
            case "RunEnded":
                this.#lastStatus = event.status;
                // a turn the person stopped isn't an error: its record says so
                if (event.status !== "completed" && event.status !== "cancelled") {
                    this.error = `the turn ended ${event.status}${event.message ? `: ${event.message}` : ""}`;
                }
                break;
            default:
                break;
        }
    }
}

/**
 * The delegates whose answers `runs` read, by their full names: the
 * notes delivered to them (in a message of their own, opening a woken
 * turn, or, in older records, with a tool's result) and the answers a
 * `sessions result` returned.
 *
 * @param {readonly Run[]} runs
 * @param {string} session the session the runs are of, whose delegates' names a model may give short
 */
export function answersRead(runs, session) {
    /** @type {Set<string>} */
    const names = new Set();
    /** @param {readonly { kind: string, label: string }[] | null} notes */
    const take = (notes) => {
        for (const note of notes ?? []) {
            const m = /^delegate (\S+)$/.exec(note.label);
            if (note.kind === "mechanism" && m !== null) names.add(/** @type {string} */ (m[1]));
        }
    };
    for (const run of runs) {
        for (const message of run.messages) {
            for (const part of message.parts) {
                if (part.kind === "text" && message.role === "user") {
                    take(notesOf(part.text));
                    take(notesIn(part.text).notes);
                } else if (part.kind === "tool_result") {
                    take(notesIn(typeof part.content === "string" ? part.content : "").notes);
                } else if (part.kind === "tool_call" && part.name === "sessions") {
                    const args = /** @type {Record<string, unknown>} */ (part.args ?? {});
                    if (args.action === "result" && typeof args.name === "string" && args.name !== "") {
                        names.add(args.name.startsWith(`${session}.`) ? args.name : `${session}.${args.name}`);
                    }
                }
            }
        }
    }
    return names;
}

/**
 * Whether `runs` show `answer`: a tool's result (a `sessions result`, an
 * ask that waited) or a note delivered to them that holds it, as the
 * agent was given it.
 *
 * @param {readonly Run[]} runs
 * @param {import("@agex-ts/world").Answer} answer
 */
export function answerShown(runs, answer) {
    const rendered = renderAnswer(answer).trim();
    const label = `delegate ${answer.branch}`;
    /** @param {readonly { label: string, text: string }[] | null} notes */
    const holds = (notes) => (notes ?? []).some((note) => note.label === label && note.text.includes(rendered));
    for (const run of runs) {
        for (const message of run.messages) {
            for (const part of message.parts) {
                if (part.kind === "tool_result") {
                    const content = typeof part.content === "string" ? part.content : "";
                    if (content.includes(rendered) || holds(notesIn(content).notes)) return true;
                } else if (part.kind === "text" && message.role === "user") {
                    if (holds(notesOf(part.text)) || holds(notesIn(part.text).notes)) return true;
                }
            }
        }
    }
    return false;
}

/** A title from a session's first prompt: its first line, cut short.
 *  @param {string} prompt */
function titleFrom(prompt) {
    const line = prompt.trim().split("\n")[0] ?? "";
    return line.length > 60 ? `${line.slice(0, 57)}…` : line || "Untitled";
}

// The same world, conversation format and turn events as Local Studio.
// No DOM, Spoke lifetime or ambient Node execution.
import { Wake, sha256Hex } from "@agex-ts/world";
import { AGEX_GUIDE, Agent, RunStream, ScriptedProvider, Session, readRuns } from "agex-ts";
import { DelegateAnswers } from "../src/lib/delegate-answers.js";
import { DELEGATE_TOOL_CALLS, WAKES, delegationOptions } from "../src/lib/delegates.js";
import { sessionSummary } from "../src/lib/hub/contract.js";
import { MAIL_TURNS, MAIL_TURNS_KEY } from "../src/lib/hub/mail.js";
import { titleFrom } from "../src/lib/hub/title.js";
import { personTurns, titleDue, transcriptText } from "../src/lib/titles.js";
import { peerNotes, peerOptions, wakesFromPeer } from "../src/lib/peers.js";
import { asOne, wordsOf } from "../src/lib/notes.js";
import { appendPart } from "../src/lib/live-parts.js";
import { hasUnfolded } from "../src/lib/runs.js";
import { heardByVoice } from "../src/lib/persona-bridge.js";
import { recapFor } from "../src/lib/call-recap.js";
import { importFiles } from "../src/lib/ws-paths.js";
import { metaOf, newName, PLANE, settleFork } from "../src/lib/store.js";
import { turnStart } from "../src/lib/turn-start.js";
import { publishedTo, recordPublished } from "../src/lib/publishing.js";
import { snapshotBranch } from "../src/lib/snapshot.js";
import { VARIABLES_KEY, applyVariables, namesTaken, variablesOf } from "../src/lib/variables.js";
import { DEFAULTS } from "../src/lib/settings.js";
import { hubPrimer, hubProfile, hubTools } from "./agent.mjs";
import { pythonCommands } from "./python/command.mjs";
import { pythonTool } from "./python/tool.mjs";
import { browserOf } from "./browser/tabs.js";
import { createPublicFetch } from "./browser/public-fetch.js";
import { Delegates, codeTasks } from "./delegation.mjs";
import { mounted } from "./expiry.mjs";
import { serviceOptions } from "./services.mjs";
import { thumbnailFolded } from "./thumbnails.mjs";

/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** @typedef {import("@agex-ts/world").Store} Store */
/** @typedef {import("@agex-ts/world").Note} Note */
/** @typedef {import("@agex-ts/world").RunStatus} RunStatus */
/** @typedef {import("@agex-ts/world").TurnEvent} TurnEvent */
/** @typedef {import("agex-ts").AgentOptions["model"]} Model */
/** @typedef {import("agex-ts").RunCheckpoint} RunCheckpoint */
/** @typedef {import("../src/lib/hub/contract.js").SendResult} SendResult */
/** @typedef {import("../src/lib/hub/contract.js").Observation} Observation */
/** @typedef {import("../src/lib/persona-call.svelte.js").CallRecord} CallRecord */
/** What starts a turn nobody sent, a "peer" being another session, and
 * "mail" the notes others left that start none by themselves.
 * @typedef {"schedule" | "peer" | "answer" | "mail"} Woken */
/** The inbox's word on what waits to open a turn.
 * @typedef {Extract<import("@agex-ts/world").WakeDecision, { kind: "message" | "woken" }>} Waiting */
/** The run a turn had begun, as it stood, and the notes it had read.
 * @typedef {{ requestId: string, snapshot: RunCheckpoint, notes?: string[] }} Checkpoint */
/**
 * A turn, from its admission to its end. `opening` is what a woken one
 * opens with, until a viewer is told.
 *
 * @typedef {{
 *   requestId: string, prompt: string, resumeId?: string, woken: Woken | null, waiting: Waiting | null,
 *   notes: string[], admitted: PromiseWithResolvers<SendResult>,
 *   runId?: string, meta?: Record<string, any>, live?: { prompt: string, events: TurnEvent[] }, opening?: string,
 *   done?: Promise<unknown>,
 * }} Turn
 */
/** What has the session: a turn, a fold on request (`fold` stops it), or
 * other work in its place (`held`). What comes during a `brief` one waits
 * for it.
 * @typedef {Partial<Turn> & { held?: true, brief?: true, fold?: AbortController }} Active */
/** Background work's allowances, and what holds it back.
 * @typedef {{
 *   allowance: (name: string) => import("../src/lib/allowance.js").Allowance,
 *   now?: () => number,
 *   hold: import("@agex-ts/world").ScheduleHold,
 *   paused: () => boolean,
 *   mailWait?: () => number | null,
 * }} Background `mailWait`: how long mail waits before it starts a turn, if it does (`mail.js`). */
/** Names a session from its transcript, or gives null.
 * @typedef {(name: string, transcript: string, signal: AbortSignal) => Promise<string | null>} Titler */
/** @typedef {Awaited<ReturnType<typeof openSessions>>} HubSessions */
/**
 * What the Hub's sessions run on. `modelFor` in place of `model`, where
 * each chooses its own. `calls` are voice calls.
 *
 * @typedef {{
 *   store: Store,
 *   model?: Model,
 *   modelFor?: (name: string, session?: string) => Model,
 *   modelReady?: (name: string) => boolean,
 *   compaction?: import("agex-ts").Policy | null,
 *   compactionFor?: (name: string) => import("agex-ts").Policy | null,
 *   prepareWindow?: (name: string) => Promise<void>,
 *   ledger: import("./ledger.mjs").DurableRequestLedger,
 *   runner: import("./chromium/index.js").Runner,
 *   router?: import("./agent.mjs").Router,
 *   network?: typeof fetch,
 *   browser?: Pick<import("./browser/index.js").ManagedBrowser, "tools" | "view">,
 *   allowedSites?: readonly string[],
 *   apps?: import("./apps/databases.mjs").HubDatabases,
 *   appAgent?: import("./apps/agent.mjs").HubAppAgent,
 *   live?: import("./apps/live.mjs").LivePreviews,
 *   approvals?: import("./approvals.mjs").SiteApprovals,
 *   background?: Background,
 *   trash?: import("./trash.mjs").Trash,
 *   calls?: import("./calls.mjs").HubCalls,
 *   titler?: Titler,
 *   python?: import("./python/program.mjs").Python | null,
 *   news?: import("../src/lib/hub/news.js").News,
 * }} SessionsOptions
 */

/** What a session's unfinished turn is kept under, by its name. */
export const checkpoints = "studio/checkpoints/";
const TITLE_LIMIT = 200;
const isScheduled = (/** @type {Note} */ note) => !!(note.hold && note.origin);
/** The Hub's own note, which opens a turn for mail that has waited. */
const MAIL = "mail.";
const isMail = (/** @type {Note} */ note) => note.id.startsWith(MAIL);
const MAIL_WORDS = "These notes waited, as none was urgent. Act on what needs it. If nothing does, end with a line saying so, and don't reply just to say thanks.";
/** How often a session's mail is looked at. */
const MAIL_CHECK = 60_000;
const encode = (/** @type {Checkpoint} */ value) => new TextEncoder().encode(JSON.stringify(value));
/** @returns {Checkpoint} */
const decode = (/** @type {Uint8Array} */ bytes) => JSON.parse(new TextDecoder().decode(bytes));

/** @template T @param {Store} store @param {string} name @param {(view: Workspace) => Promise<T>} inspect */
async function read(store, name, inspect) {
    const view = await store.resolve(name);
    try { return await inspect(view); }
    finally { await view.close(); }
}

/** @param {import("agex-ts").Run | undefined} last @param {string} runId */
function assertCurrent(last, runId) {
    if (last?.status !== "interrupted" || last.runId !== runId) {
        throw new Error("Expected the latest interrupted run");
    }
}

/** Where a tool's images go in full: nowhere. The record's own copy, the
 *  same size in pixels, is the one there is, as after local Studio's sweep. */
const NO_FULL_IMAGES = /** @type {import("@agex-ts/world").MediaStore} */ (/** @type {unknown} */ ({
    put: async (/** @type {Uint8Array} */ bytes) => ({ sha256: await sha256Hex(bytes), bytes: bytes.length }),
    get: async () => null,
}));

// Each entry has at most one writer. Capture admission before releasing
// the caller, but let the agent finish even if every viewer disconnects.
class Chat {
    /** @type {Set<(update: Observation) => void>} */
    #listeners = new Set();
    /** @type {Active | null | undefined} */
    #active;
    #blocked = false;
    #closing = false;
    /** @type {Titler | undefined} */
    #titler;
    /** Ends a name being written as the session closes. */
    #naming = new AbortController();

    /** @type {Promise<SendResult | undefined> | null | undefined} */
    #checking;
    #checkAgain = false;
    #generation = 0;
    #wake;
    #background;
    #bindModel;
    #policy;
    #prepareWindow;
    #modelReady;
    #readVariables;
    #setVariables;
    #approvals;
    #waiting = false;
    /** Turns its delegates' answers may still start by themselves: none
     *  until a turn runs, so a Hub that restarts leaves them for the
     *  owner, as it does a turn cut short. */
    #answerWakes = 0;
    /** Whether messages left waiting may start a turn: not ones a
     *  restart found, which go with the owner's next message. */
    #heard = false;
    /** No owner has spoken since a schedule or another session woke it, so
     *  what its delegates' answers start is background work too. */
    #unattended = false;
    /** Turns mail has started since the owner wrote, once known.
     *  @type {number | undefined} */
    #mailTurns;
    #mailChecked = -Infinity;
    #shrinking;
    #news;
    /** The fold whose screenshots are thumbnails now, by its last message.
     *  @type {string | null} */
    #thumbnailed = null;
    /** @type {Promise<void> | null} */
    #thumbnailing = null;
    /** What the last undo took away, while nothing has followed it.
     *  @type {{ from: string, at: string } | null} */
    #undone = null;

    /**
     * `bindModel` gives the session its turn runs in, `heard` when its
     * history holds a voice call's words. `readVariables` takes them from
     * the workspace again, and `setVariables` says what's wrong with a change.
     *
     * @param {Workspace} ws @param {Session} session
     * @param {import("@agex-ts/world").CallTable} calls
     * @param {SessionsOptions["ledger"]} ledger @param {Background | undefined} background
     * @param {{
     *   policy: () => import("agex-ts").Policy | null,
     *   prepareWindow: () => Promise<void> | undefined,
     *   bindModel: (now: { heard: boolean }) => Session,
     *   modelReady?: () => boolean,
     *   delegates: Delegates,
     *   answers: DelegateAnswers,
     *   readVariables: () => Promise<void>,
     *   setVariables: (changes: Record<string, unknown>) => Promise<string[]>,
     *   approvals?: SessionsOptions["approvals"],
     *   titler?: Titler,
     *   shrinking?: import("./chromium/index.js").Runner["shrinking"],
     *   news?: SessionsOptions["news"],
     * }} options
     */
    constructor(ws, session, calls, ledger, background, { bindModel, policy, prepareWindow, modelReady, delegates, answers, readVariables, setVariables, approvals, titler, shrinking, news }) {
        this.#news = news;
        this.#titler = titler;
        this.#shrinking = shrinking;
        this.#approvals = approvals;
        this.delegates = delegates;
        this.answers = answers;
        this.#bindModel = bindModel;
        this.#policy = policy;
        this.#prepareWindow = prepareWindow;
        this.#modelReady = modelReady;
        this.#readVariables = readVariables;
        this.#setVariables = setVariables;
        this.#background = background;
        // World manages retry delays and stop semantics. The host shares
        // one separate allowance with delegates created by scheduled jobs.
        this.#wake = new Wake(null, { now: background?.now });
        this.ws = ws;
        this.session = session;
        this.calls = calls;
        this.ledger = ledger;
        this.key = checkpoints + ws.session;
        this.kv = ws.store.repo.store;
    }

    /** @param {(update: Observation) => void} listener */
    watch(listener) {
        listener({ type: "snapshot", live: structuredClone(this.#active?.live ?? null) });
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    /** @param {Observation} update */
    #emit(update) {
        for (const listener of this.#listeners) {
            try { listener(structuredClone(update)); }
            catch { this.#listeners.delete(listener); }
        }
    }

    /** @param {RunCheckpoint} snapshot */
    async checkpoint(snapshot) {
        const turn = this.#active;
        if (!turn || turn.runId && turn.runId !== snapshot.runId) throw new Error("unexpected run checkpoint");
        await this.kv.set(this.key, encode({ requestId: turn.requestId, snapshot, notes: turn.notes }));
        if (!turn.runId) {
            this.ledger.bindRun(turn.requestId, snapshot.runId);
            turn.runId = snapshot.runId;
            if (turn.woken && turn.woken !== "answer") this.#unattended = true;
            else if (!turn.woken) this.#spoke({ resumed: turn.resumeId !== undefined });
            turn.admitted.resolve({ type: "started", runId: snapshot.runId });
        }
    }

    /** The owner is here: what may start by itself starts afresh. */
    #spoke({ resumed = false } = {}) {
        this.#heard = true;
        this.#answerWakes = WAKES;
        this.#unattended = false;
        this.#mailTurns = 0;
        this.#approvals?.heard(this.ws.session);
        if (resumed) return;
        this.#wake.heard();
        this.#background?.allowance(this.ws.session).heard();
    }

    /** @param {Checkpoint} checkpoint */
    async recover({ requestId, snapshot, notes }) {
        const pending = this.ledger.pending().find(entry => entry.requestId === requestId);
        if (pending && (pending.payload.name !== this.ws.session || pending.runId && pending.runId !== snapshot.runId)) {
            throw new Error("Mismatched request for interrupted run");
        }
        const run = await this.session.recover(snapshot);
        // A crash after checkpointing a wake can leave its opening
        // under an inbox lease. Its text is already in the recovered run.
        // Don't let that lease expire into a second automatic turn.
        if (notes?.length) {
            const delivered = await this.session.inbox.delivered();
            await this.session.inbox.retire(delivered.filter(n => notes.includes(n.id)).map(n => n.id));
        }
        if (pending) {
            this.ledger.recover(requestId, { value: { type: "started", runId: run.runId } });
        }
        await this.kv.remove(this.key);
    }

    // Keep foreground admission available while we read the last run.
    // A turn or abandon that raced that read invalidates it, even if it
    // already ended. Check the revision and persist synchronously in apply.
    /** @template T @param {() => T} apply */
    async changeModel(apply) {
        if (this.#active?.brief) await this.#brief();
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        if (this.#active) throw new Error("Session busy");
        const generation = this.#generation;
        const last = (await this.session.runs()).at(-1);
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        if (generation !== this.#generation) throw new Error("Session busy");
        if (last?.status === "interrupted") throw new Error("Resume or abandon the interrupted turn first");
        return apply();
    }

    get busy() { return !!this.#active; }

    /** Whether the owner started the turn under way. */
    get attended() { return !!this.#active?.requestId && !this.#active.woken; }

    /** Wait for work too short to turn anything away over. */
    async #brief() {
        while (this.#active?.brief) await this.#active.done?.catch(() => {});
    }

    // Take the turn's place, so none starts meanwhile.
    /** @template T @param {() => Promise<T>} work @param {Active} [action] @returns {Promise<T>} */
    async hold(work, action = { held: true }) {
        if (this.#active?.brief) await this.#brief();
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        if (this.#active) throw new Error("A turn is running in this session. Stop it or wait for it to finish.");
        this.#active = action;
        this.#generation++;
        try {
            const done = action.done = work();
            return await done;
        } finally {
            this.#active = null;
            this.#news?.changed();
        }
    }

    /** @param {string} runId */
    async abandon(runId) {
        await this.hold(async () => {
            assertCurrent((await this.session.runs()).at(-1), runId);
            await this.session.abandon("set aside by the owner");
        });
        this.#emit({ type: "ended", status: "failed", reply: "", error: null });
    }

    /** Every viewer reads the history again.
     * @param {string} commit */
    async #checkout(commit) {
        await this.ws.checkout(commit);
        this.#thumbnailed = null;
        await this.#readVariables();
        // What follows is the owner's. Don't wake over it.
        await this.#wake.ended("cancelled");
    }

    /** Back to where run `runId` began, taking the later ones with it.
     *  @param {string} runId @param {(ws: Workspace) => Promise<void>} check */
    async undo(runId, check) {
        const head = await this.hold(async () => {
            await check(this.ws);
            const runs = await this.session.runs();
            const at = runs.findIndex(run => run.runId === runId);
            if (at < 0) throw new Error("Unknown run");
            const before = await turnStart(this.ws, runId);
            // Before the checkout, so nothing they started lands on what it puts back.
            await this.answers.unsay(runs.slice(at));
            const from = this.ws.head;
            await this.#checkout(before);
            this.#undone = { from, at: this.ws.head };
            return this.ws.head;
        });
        this.#emit({ type: "ended", status: "cancelled", reply: "", error: null });
        return head;
    }

    /** The commits this needs that no history shows it does: what a redo
     *  goes back to, and those its agent and its delegates have mounted. */
    pointsAt() {
        return [...this.#undone ? [this.#undone.from] : [], ...mounted(this.ws), ...this.delegates.mounted()];
    }

    /** Take back the undo that left the session at `head`. @param {string} head */
    async redo(head) {
        const next = await this.hold(async () => {
            const undone = this.#undone;
            if (!undone || undone.at !== head || this.ws.head !== head) throw new Error("There’s nothing to redo. The session has moved on.");
            await this.#checkout(undone.from);
            // The turns brought back read the answers their undo gave back.
            await this.answers.takeBack();
            this.#undone = null;
            return this.ws.head;
        });
        this.#emit({ type: "ended", status: "cancelled", reply: "", error: null });
        return next;
    }

    /** Files the owner brought. Not while a turn runs, whose commits would
     *  take them in as its own. Their paths.
     *  @param {readonly { name: string, bytes: Uint8Array }[]} files */
    importFiles(files) { return this.hold(() => importFiles(this.ws, files)); }

    /** @param {string} path  under /workspace */
    async removeFile(path) { await this.hold(() => this.ws.files.remove("/workspace/" + path)); }

    /** What the context meter shows (`port-host.js`). A turn's own
     *  requests say their size as they go.
     *  @returns {Promise<import("../src/lib/hub/port-host.js").ContextReport>} */
    async context() {
        const idle = !this.#active;
        const [runs, folds] = await Promise.all([this.session.runs(), this.ws.compaction.folds()]);
        return {
            tokens: idle && runs.length > 0 ? (await this.session.context()).tokens : null,
            budget: this.#policy()?.budget ?? 0,
            folds: folds.length,
            foldable: hasUnfolded(runs, folds),
        };
    }

    /** Fold the conversation so far into a summary, between turns and
     *  whatever the budget. A message sent meanwhile waits for it, as for
     *  a turn, and opens the next. */
    async foldNow() {
        const fold = new AbortController();
        try {
            await this.hold(async () => {
                await this.#prepareWindow();
                // The model chosen now writes it.
                this.session = this.#bindModel({ heard: heardByVoice(await this.session.runs()) });
                const made = await this.session.fold({ signal: fold.signal });
                if (!made) throw new Error("the model wrote no summary");
            }, { fold });
        } catch (error) {
            // Stopped, it folds nothing.
            if (!fold.signal.aborted) throw error;
        } finally {
            this.#recheck();
            this.#thumbnail();
        }
    }

    stopFold() { this.#active?.fold?.abort(); }

    /** The screenshots a fold covers become thumbnails, once the turn or
     *  the fold on request is over. Their full size stays in the commits
     *  before, which an undo goes back to. */
    #thumbnail() {
        if (!this.#shrinking || this.#closing || this.#blocked) return;
        this.#thumbnailing ??= this.#thumbnailFolded()
            .catch(error => { if (!this.#closing) console.warn("Making thumbnails failed", this.ws.session, error); })
            .finally(() => { this.#thumbnailing = null; });
    }

    async #thumbnailFolded() {
        const made = await thumbnailFolded(this.ws, { done: this.#thumbnailed, shrinking: this.#shrinking, stopped: () => this.#closing });
        if (!made) return;
        while (this.#active) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) return;
        await this.hold(async () => {
            // A commit now would end the redo.
            if (this.#undone?.at === this.ws.head) return;
            if (await made.commit()) this.#thumbnailed = made.through;
        }, { held: true, brief: true });
        this.#recheck();
    }

    /** The model names it while the person's turn goes, from `runs` before
     *  it and what they said now: once at first, then as the work moves on
     *  (`titleDue`). Beside the turn, whose commits take the name in, so an
     *  undo right after it finds the head it expects.
     *  @param {import("agex-ts").Run[]} runs @param {string} prompt */
    async #name(runs, prompt) {
        const plane = this.ws.plane(PLANE);
        const turns = personTurns(runs) + 1;
        if (!titleDue(await plane.get("meta"), turns)) return;
        const said = { runId: "", status: null, messages: [{ role: "user", parts: [{ kind: "text", text: prompt }] }] };
        const title = await this.#titler(this.ws.session, transcriptText([...runs, /** @type {any} */ (said)]), this.#naming.signal);
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        // Undone meanwhile, the turn has nothing to name.
        if (!this.#active && personTurns(await this.session.runs()) < turns) return;
        if (!title || this.#closing || this.#blocked) return;
        // Read again: the owner may have renamed it meanwhile.
        const meta = await plane.get("meta");
        if (titleDue(meta, turns)) await this.#setMeta({ .../** @type {object} */ (meta), title, titledAt: turns }, "studio.title");
    }

    /** @param {Record<string, any>} next @param {string} tool */
    async #setMeta(next, tool) {
        // The turn starting now writes the record it read before this one.
        if (this.#active) this.#active.meta = next;
        this.ws.plane(PLANE).set("meta", next);
        await this.ws.autoCommit({ tool });
        this.#news?.changed();
    }

    // Beside a turn, whose commits take it in too. Not beside an undo,
    // which moves the workspace under it.
    /** @param {string} title */
    async rename(title) {
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        const meta = /** @type {object} */ (await this.ws.plane(PLANE).get("meta"));
        await this.#setMeta({ ...meta, title, named: true, updatedAt: Date.now() }, "studio.rename");
    }

    /** Beside a turn too, as a rename is. Its agent has them from its next
     *  call. @param {Record<string, unknown>} changes */
    async setVariables(changes) {
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        const errors = await this.#setVariables(changes);
        if (errors.length) throw new Error(errors.join("; "));
    }

    /** Keep a voice call about it, for the next one's recap. In turn with
     *  the workspace's other calls: a commit under way would drop what's set
     *  beside it, and a turn past its last one makes no other.
     *  @param {CallRecord} record */
    async recordCall(record) {
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        await this.ws.exclusive(async () => {
            const plane = this.ws.plane(PLANE);
            plane.set("calls/" + record.id, record);
            plane.set("calls/last", record.id);
            await this.ws.autoCommit({ tool: "studio.call" });
        });
    }

    /** Beside a turn too, as a rename is.
     *  @param {import("../src/lib/gist.js").GistRef} gist @param {import("../src/lib/publishing.js").Shape} shape */
    async recordPublished(gist, shape) {
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        await recordPublished(this.ws, gist, shape);
    }

    /** What a call's voice is told of it (`src/lib/call-recap.js`).
     *  @returns {Promise<import("../src/lib/call-recap.js").RecapSession>} */
    async recapped() {
        const plane = this.ws.plane(PLANE);
        const turn = this.#active?.live;
        /** @type {Parameters<typeof appendPart>[0]} */
        const live = [];
        for (const event of turn?.events ?? []) appendPart(live, event);
        const [meta, runs, folds] = await Promise.all([/** @type {Promise<{ title?: string } | null>} */ (plane.get("meta")), this.session.runs(), this.ws.compaction.folds()]);
        return {
            name: this.ws.session, title: meta?.title ?? "", busy: !!turn, live, folds, ws: this.ws,
            runs: turn ? runs.filter(run => run.runId !== this.#active?.runId) : runs,
            async lastCall() {
                const id = await plane.get("calls/last");
                return typeof id === "string" ? /** @type {CallRecord | null} */ (await plane.get("calls/" + id)) : null;
            },
        };
    }

    // A tick, a new note and a reconnect may coincide. Do not hold the
    // chat busy while reading an idle inbox. A foreground turn taking the
    // slot invalidates this check even if it finishes before the read.
    checkWake() {
        if (!this.#background || this.#closing || this.#blocked || this.#active) return;
        // What asked may have changed what the one under way has read.
        if (this.#checking) this.#checkAgain = true;
        this.#checking ??= this.#checkWake().finally(() => {
            this.#checking = null;
            if (!this.#checkAgain) return;
            this.#checkAgain = false;
            this.#recheck();
        });
        return this.#checking;
    }

    async #checkWake() {
        const name = this.ws.session;
        const generation = this.#generation;
        // Each wake is a durable admission. Without a provider, every tick
        // would record another one that can only fail. The note waits.
        const ready = this.#modelReady?.() ?? true;
        if (ready) this.#waiting = false;
        let decision = await this.#wake.next(this.session.inbox);
        let why = await this.#whyStart(decision);
        // What waits for the owner doesn't hold up mail.
        if (!why && await this.#mailDue()) why = await this.#whyStart(decision = await this.#wake.next(this.session.inbox));
        if (!why || decision.kind !== "woken" && decision.kind !== "message") return;
        if (!ready) {
            if (!this.#waiting) console.warn(`${name}: notes are waiting. The selected model is unavailable.`);
            this.#waiting = true;
            return;
        }
        if (generation !== this.#generation || this.#closing || this.#blocked) return;
        const last = (await this.session.runs()).at(-1)?.status;
        // One the owner stopped is theirs to go on with, after a restart too.
        if (last === "interrupted" || (why === "peer" || why === "mail") && last === "cancelled") return;
        if (generation !== this.#generation || this.#closing || this.#blocked || !this.#mayStart(why)) return;
        const id = "wake-" + crypto.randomUUID();
        return this.ledger.run(id, { method: "wake", name, args: decision.notes.map(n => n.id) }, () => {
            if (generation !== this.#generation || this.#closing || this.#blocked) return;
            return this.#start({ requestId: id, prompt: "", ...(why === "message" ? { waiting: decision } : { woken: why }) });
        });
    }

    /** What may start a turn now, of what waits.
     *  @param {import("@agex-ts/world").WakeDecision} decision @returns {Promise<Woken | "message" | null>} */
    async #whyStart(decision) {
        if (decision.kind !== "woken" && decision.kind !== "message") return null;
        const asking = decision.notes.filter(note => note.kind !== "principal" && !note.passive);
        // A message a restart found starts nothing, and holds up nothing.
        return decision.kind === "message" && this.#mayStart("message") ? "message"
            : asking.some(isScheduled) && this.#mayStart("schedule") ? "schedule"
            : asking.some(wakesFromPeer) && this.#mayStart("peer") ? "peer"
            : asking.some(note => !isScheduled(note) && !wakesFromPeer(note) && !isMail(note)) && this.#mayStart("answer") ? "answer"
            : asking.some(isMail) && this.#mailWaited(decision.notes) && await this.#mailLeft() && this.#mayStart("mail") ? "mail" : null;
    }

    /** Leaves the note that starts a turn, once mail has waited its time.
     *  Only a turn delivers mail, and only another kind of note starts one.
     *  Named for the oldest, it's left once however often this runs. */
    async #mailDue() {
        const now = this.#now();
        if (now - this.#mailChecked < MAIL_CHECK || !this.#wake.on || !this.#mayStart("mail")) return false;
        this.#mailChecked = now;
        const oldest = this.#mailWaited(await this.session.inbox.pending());
        if (!oldest || !await this.#mailLeft()) return false;
        await this.session.inbox.put(MAIL_WORDS, { id: MAIL + oldest.id, kind: "event", label: "the Hub", ifAbsent: true });
        return true;
    }

    #now() { return this.#background.now?.() ?? Date.now(); }

    /** The oldest mail among `notes`, once it has waited as long as the
     *  setting says now. @param {readonly Note[]} notes */
    #mailWaited(notes) {
        const wait = this.#background.mailWait?.() ?? null;
        const mail = notes.filter(note => note.passive);
        if (wait === null || !mail.length) return null;
        const oldest = mail.reduce((a, b) => b.created < a.created ? b : a);
        return this.#now() - oldest.created >= wait ? oldest : null;
    }

    /** Whether mail may start another turn before the owner writes. */
    async #mailLeft() {
        this.#mailTurns ??= await this.#savedMailTurns();
        return this.#mailTurns < MAIL_TURNS;
    }

    async #savedMailTurns() { return /** @type {number | null} */ (await this.ws.plane(PLANE).get(MAIL_TURNS_KEY)) ?? 0; }

    /** Whether a turn nobody sent may start now. Schedules, mail and other
     *  sessions draw on the session's allowance, and stop while background
     *  work is paused. The answers to what an owner's turn asked have their
     *  own few.
     *  @param {Woken | "message"} why */
    #mayStart(why) {
        if (why === "message") return this.#heard;
        const { allowance, paused, mailWait } = this.#background;
        if (why === "mail" && (mailWait?.() ?? null) === null) return false;
        if (why === "answer" && !this.#unattended) return this.#answerWakes > 0;
        return (why !== "answer" || this.#unattended) && !paused() && allowance(this.ws.session).status().left > 0;
    }

    /** @param {Woken} why */
    #takeStart(why) {
        if (!this.#mayStart(why)) return false;
        if (why === "answer" && !this.#unattended) return --this.#answerWakes >= 0;
        return this.#background.allowance(this.ws.session).take();
    }

    /** Another session left a note here to start a turn: what comes of it.
     *  @returns {Promise<import("@agex-ts/world").PeerWake>} */
    async wakeForPeer() {
        this.#news?.changed();
        if (this.#active) return "running";
        // A check under way may have read the inbox before the note landed.
        await this.#checking?.catch(() => {});
        const started = await this.checkWake();
        if (started?.type === "started") return "waking";
        return this.#active ? "running" : "waiting";
    }

    /** @param {string} requestId @param {string} prompt @param {string} [resumeId] @returns {SendResult | Promise<SendResult>} */
    start(requestId, prompt, resumeId) {
        if (this.#active?.brief) return this.#brief().then(() => this.start(requestId, prompt, resumeId));
        if (this.#active && !this.#active.held && resumeId === undefined && !this.#blocked && !this.#closing) return this.#queue(requestId, prompt);
        return this.#start({ requestId, prompt, resumeId });
    }

    /** A message for the turn running: it rides the next tool result, or
     *  starts a turn of its own once that one ends.
     *  @param {string} requestId @param {string} prompt @returns {Promise<SendResult>} */
    async #queue(requestId, prompt) {
        const note = await this.session.inbox.put(prompt, { id: "q." + requestId });
        this.#spoke();
        // The turn may have ended meanwhile.
        this.#recheck();
        return { type: "queued", id: note.id };
    }

    /** Messages a stopped turn or a restart left, taken from the inbox. */
    async #takeMessages() {
        const { inbox } = this.session;
        /** @type {string[]} */
        const texts = [];
        for (const note of await inbox.pending()) {
            if (note.kind === "principal" && await inbox.withdraw(note.id)) texts.push(note.text);
        }
        return texts;
    }

    #recheck() {
        this.checkWake()?.catch(error => console.warn("Hub inbox check failed", this.ws.session, error));
    }

    /** What the owner sees of it beside the turn: its delegates, the calls
     *  running on in the background, and messages and notes the agent hasn't read.
     *  @returns {Promise<import("../src/lib/hub/port-host.js").ActivityReport>} */
    async activity() {
        const [delegates, pending, background] = await Promise.all([this.delegates.list(), this.session.inbox.pending(), this.#backgroundCalls()]);
        return {
            delegates,
            background: background.map(({ id, tool, summary, started }) => ({ id, tool, summary, started })),
            queued: pending.filter(note => note.kind === "principal").map(({ id, text }) => ({ id, text })),
            notes: peerNotes(pending),
            folding: !!this.#active?.fold,
        };
    }

    async #backgroundCalls() {
        return (await this.calls.calls()).filter(row => row.detached && row.state === "running" && row.child === null);
    }

    /** Take back a message the agent hasn't read: whether it still could. @param {string} id */
    async withdraw(id) {
        const mine = (await this.session.inbox.pending()).some(note => note.id === id && note.kind === "principal");
        return mine && this.session.inbox.withdraw(id);
    }

    /** @param {string} id */
    async stopCall(id) {
        if ((await this.#backgroundCalls()).some(row => row.id === id)) await this.calls.kill(id);
    }

    /** Whether anything but a turn here may still write to the store. A
     *  schedule's work is the clock's. */
    async working() { return this.delegates.busy || (await this.#backgroundCalls()).length > 0; }

    /** `woken`: what starts it when nobody sent it. It opens with the
     *  notes, told once they're delivered.
     *  `waiting` is the inbox's word on messages to open with.
     *  @param {{ requestId: string, prompt: string, resumeId?: string, woken?: Woken | null, waiting?: Waiting | null }} start
     *  @returns {SendResult | Promise<SendResult>} */
    #start({ requestId, prompt, resumeId, woken = null, waiting = null }) {
        if (this.#blocked) throw new Error("Restart the Hub to reconcile the last turn");
        if (this.#active) return { type: "not-sent", message: "Session busy" };
        this.#generation++;
        /** @type {Turn} */
        const turn = { requestId, prompt, resumeId, woken, waiting, notes: [], admitted: Promise.withResolvers() };
        this.#active = turn;
        turn.done = this.#run(turn);
        return turn.admitted.promise;
    }

    /** @param {Turn} turn */
    async #run(turn) {
        const { resumeId, admitted, woken, waiting } = turn;
        let { prompt } = turn;
        /** Messages that waited for this one, which they open. @type {string[]} */
        let waited = [];
        const unlisten = this.session.inbox.listen(notes => {
            for (const note of notes) turn.notes.push(note.id);
            const { live } = turn;
            if (!live) return;
            if (woken && !live.prompt) live.prompt = turn.opening = this.session.inbox.render(notes);
            // What another session left opens the owner's turn, ahead of the message.
            // Read later in the turn, it shows where it came (`Delivered`).
            else if (peerNotes(notes).length > 0 && live.events.every(({ kind }) => kind === "RunStarted"))
                live.prompt = turn.opening = `${this.session.inbox.render(notes)}\n${live.prompt}`;
        });
        try {
            const runs = await this.session.runs();
            const last = runs.at(-1);
            if (resumeId !== undefined) assertCurrent(last, resumeId);
            else if (last?.status === "interrupted") throw new Error("Resume or abandon the interrupted turn first");
            if (this.#closing) throw new Error("Hub closing");
            const meta = /** @type {Turn["meta"] | null} */ (await this.ws.plane(PLANE).get("meta"));
            turn.meta ??= meta ?? {};
            let mailSaved = await this.#savedMailTurns();
            this.#mailTurns ??= mailSaved;
            if (this.#closing) throw new Error("Hub closing");
            await this.#prepareWindow();
            if (this.#closing) throw new Error("Hub closing");
            // Bind once for all model calls in this run. An unavailable
            // selection must leave the inbox and wake allowance intact.
            this.session = this.#bindModel({ heard: heardByVoice(runs) });
            if (woken && !this.#takeStart(woken)) {
                admitted.resolve({ type: "not-sent", message: "Background work is paused or out of starts" });
                return;
            }
            if (waiting) {
                [prompt] = await this.#wake.take(this.session.inbox, waiting);
                if (!prompt) {
                    admitted.resolve({ type: "not-sent", message: "The message was taken back" });
                    return;
                }
            }
            if (!woken && !waiting && resumeId === undefined) {
                waited = await this.#takeMessages();
                if (waited.length) prompt = asOne([...waited, prompt]);
            }
            // What nobody sent may have nobody to answer it.
            this.#approvals?.begin(this.ws.session, !!woken);
            turn.live = { prompt, events: [] };
            this.answers.begin();
            this.#emit({ type: "started", prompt });
            this.#news?.changed();
            const onEvent = (/** @type {TurnEvent} */ event) => {
                if (event.kind === "RunStarted" && resumeId === undefined) {
                    const plane = this.ws.plane(PLANE);
                    const now = Date.now();
                    const { meta } = turn;
                    if (!woken) this.#mailTurns = 0;
                    else if (woken === "mail") this.#mailTurns = (this.#mailTurns ?? 0) + 1;
                    if (this.#mailTurns !== mailSaved) plane.set(MAIL_TURNS_KEY, mailSaved = this.#mailTurns ?? 0);
                    const words = wordsOf(prompt).trim();
                    plane.set("turns/" + event.runId, { before: this.ws.head, at: now });
                    plane.set("meta", { ...meta, updatedAt: now, createdAt: meta.createdAt || now,
                        title: meta.title || (words && titleFrom(words)) });
                }
                if (event.kind === "RunStarted" && resumeId === undefined && !woken && this.#titler) {
                    this.#name(runs, prompt).catch(error => { if (!this.#closing) console.warn("Naming the session failed", this.ws.session, error); });
                }
                turn.live.events.push(event);
                const { opening } = turn;
                turn.opening = undefined;
                this.#emit({ type: "event", event, ...(opening !== undefined && { prompt: opening }) });
            };
            const input = woken ? { wake: true } : resumeId === undefined ? { prompt } : { resume: true };
            // Only a task's run ends in any other way.
            const result = /** @type {import("agex-ts").Outcome & { status: RunStatus }} */ (await new RunStream(this.session, { ...input, onEvent }).wait());
            // Answers a call took from the inbox, when a stop cut off its result.
            if (result.status !== "completed") await this.answers.handBack(await this.session.runs(), result.status);
            // The owner wrote while it ran, or resumed it.
            if (this.#mailTurns !== mailSaved) await this.ws.exclusive(async () => {
                this.ws.plane(PLANE).set(MAIL_TURNS_KEY, this.#mailTurns ?? 0);
                await this.ws.autoCommit({ tool: "studio.mail" });
            });
            await this.#wake.ended(result.status, { woken: !!woken });
            // The final workspace commit wins if we die before cleanup.
            await this.kv.remove(this.key);
            admitted.resolve({ type: "error", message: result.message ?? "Turn ended before checkpoint" });
            this.#emit({ type: "ended", status: result.status, reply: result.text, error: result.message });
        } catch (error) {
            admitted.reject(error);
            if (turn.live) {
                console.error("A turn failed", this.ws.session, error);
                // Don't advance past a possibly uncommitted result.
                this.#blocked = true;
                this.#emit({ type: "ended", status: "failed", reply: "", error: "Turn failed. Restart to reconcile." });
            }
        } finally {
            unlisten();
            // It never began, so what waited waits on.
            if (!turn.runId) for (const text of waited) await this.session.inbox.put(text).catch(error => console.warn("Hub message not kept", this.ws.session, error));
            this.#active = null;
            this.#news?.changed();
            // For answers that landed after its last tool call.
            this.#recheck();
            this.#thumbnail();
        }
    }

    async close() {
        this.#closing = true;
        this.#naming.abort();
        this.session.cancel();
        await this.#checking?.catch(() => {});
        await this.#active?.done?.catch(() => {});
        await this.#thumbnailing;
        for (const { id } of await this.#backgroundCalls()) await this.calls.kill(id).catch(() => {});
        await this.delegates.close();
        await this.session.close();
        this.calls.close();
        await this.ws.close();
    }
}

/** @param {SessionsOptions} options */
export async function openSessions({ store, model, modelFor, modelReady, compaction = null, compactionFor, prepareWindow, ledger, runner, router, network = createPublicFetch(), browser, allowedSites = [], apps, appAgent, live, approvals, background, trash, calls: voice, titler, python, news }) {
    if (typeof Session.prototype.recover !== "function") throw new Error("Session recovery requires agex-ts 0.15.2 or newer");
    const worker = runner?.worker;
    if (worker?.target !== "browser" || typeof worker.factory !== "function") throw new Error("Missing Chromium worker");
    /** @type {Map<string, Chat>} */
    const chats = new Map();
    /** @type {Map<string, Promise<Chat>>} */
    const opening = new Map();
    let closed = false;

    /** What Python has in a session. @param {string} name */
    const scripts = name => ({ python: /** @type {NonNullable<typeof python>} */ (python), ...(apps && { db: (/** @type {Workspace} */ ws) => apps.tools(name, ws) }) });

    /** @param {string} name */
    async function create(name) {
        if (name.includes(".") || !await store.exists(name)) throw new Error("No such session");
        // The model as it's chosen when each call goes.
        const agex = codeTasks(() => modelFor ? modelFor(name, `${name}:tasks`) : model);
        // Its delegates have the same ones. The profile reads them live.
        /** @type {Record<string, string>} */
        let variables = {};
        /** @type {import("./browser/tabs.js").Tabs} */
        const tabs = new Map();
        const profile = hubProfile({
            worker, db: apps?.dbHost(name), agex, hold: background?.hold, network, openPdf: runner.openPdf, opus: runner.opus,
            bundle: runner.bundle, browser: browser && browserOf(tabs), router,
            variables: () => variables,
            ...(python && { python: pythonCommands(scripts(name)) }),
        });
        // What's only needed for now stays out of the history.
        const ws = await store.open(name, { profile, scratch: ["tmp/"] });
        const readVariables = async () => { variables = variablesOf(await ws.plane(PLANE).get(VARIABLES_KEY)); };
        /** Make `changes` to them: what's wrong with those, or nothing.
         *  @param {Record<string, unknown>} changes @returns {Promise<string[]>} */
        const setVariables = async changes => {
            const { next, errors } = applyVariables(variables, changes, { taken: await namesTaken(ws) });
            if (next === null) return errors;
            variables = next;
            ws.plane(PLANE).set(VARIABLES_KEY, next);
            await ws.autoCommit({ tool: "studio.variables" });
            return [];
        };
        const calls = store.calls(name);
        try {
            ws.attachCalls(calls);
            await calls.reconcile();
            await readVariables();
            const sites = () => [...allowedSites, ...approvals.sites(name)];
            // What an app under test reaches, as in its preview.
            // The preview itself is for turns the owner started, who may be using it.
            /** @param {Workspace} ws @param {boolean} own whether it's the session's, not a delegate's
             *  @returns {import("./browser/test-app.mjs").Reach} */
            const reach = (ws, own) => ({
                database: options => apps.testCopy(name, options),
                data: () => apps.testVersion(name),
                running: () => (own ? chats.get(name)?.busy : chats.get(name)?.delegates.busy) ?? false,
                task: (call, options) => appAgent.task(name, call, { ...options, prompt: false }),
                model: (call, options) => appAgent.model(name, call, { ...options, prompt: false }),
                variables: () => variables,
                ...(own && live && { live: (actions, options) => live.act(ws, actions, options), attended: () => chats.get(name)?.attended ?? false }),
            });
            // A delegate tests its own app and browses in tabs of its own,
            // on the sites its session may see. It can't ask the owner.
            /** @param {Workspace} ws @param {typeof approvals} [asks] @returns {import("@agex-ts/world").Tool[]} */
            const toolsFor = (ws, asks) => [
                ...(browser ? [...browser.tools({ ws, allowedSites: sites, reach: reach(ws, !!asks), asks, tabs }), approvals.tool(ws.session)] : []),
                ...(python ? [pythonTool(scripts(name))] : []),
                ...hubTools({ name: ws.session, delegate: !asks, setVariables }),
            ];
            const tools = toolsFor(ws, approvals);
            const inbox = ws.inbox();
            // Each command and code call runs on a fork of the session, landed
            // when it ends, so one can go on in the background.
            /** @type {import("@agex-ts/world").ToolOptions & { vision: boolean }} */
            const toolOptions = {
                vision: true, codePrimer: AGEX_GUIDE, calls: "fork",
                ...delegationOptions(DEFAULTS.retentionHours),
            };
            // One it can't re-encode is kept as it came.
            /** @type {import("agex-ts").MediaOptions} */
            const media = { thumbnail: image => runner.compactImage(image), store: NO_FULL_IMAGES };
            const answers = new DelegateAnswers(name, () => ({ ws, inbox, calls }));
            /** Whether a voice call's words are in its history, which its delegates share. */
            let heard = false;
            const primer = (/** @type {Parameters<typeof hubPrimer>[2]} */ more) => hubPrimer(profile, tools, { router: router?.ready, heard, ...more });
            const policy = () => compactionFor ? compactionFor(name) : compaction;
            const delegates = new Delegates({
                ws, inbox, calls, toolOptions, media, tools: child => toolsFor(child),
                agent: child => new Agent({
                    model: modelFor ? modelFor(name, child) : model, settings: { maxTokens: 16000 },
                    primer: primer({ delegate: true }), compaction: policy(), maxToolCalls: DELEGATE_TOOL_CALLS,
                }),
                onCollect: answer => answers.collect(answer),
                onAnswer: () => chats.get(name)?.checkWake(),
                onBusy: () => news?.changed(),
            });
            // agex sessions share the workspace, inbox and call table
            // between agents. Close only when the workspace is done.
            /** @type {import("agex-ts").SessionOptions} */
            const options = {
                inbox, tools, media, sessions: delegates.helper,
                // Once the owner writes, a long call runs on in the background,
                // and its end, a note, wakes the session as an answer does.
                toolOptions: {
                    ...toolOptions, ...peerOptions(() => hub.listSessions(), async name => (await open(name)).wakeForPeer()),
                    ...serviceOptions({ store, sessions: names, profile, apps, python }), detach: true, wakes: true,
                },
                checkpoint: snapshot => chat.checkpoint(snapshot),
            };
            const agentFor = (/** @type {Model} */ model) => new Agent({ model, settings: { maxTokens: 16000 }, primer: primer({ voice: voice?.voice(name) ?? null }), compaction: policy() });
            // Keep an idle session for history, recovery and abandon even when
            // the selected provider is gone. Only bindModel supplies live turns.
            const agent = agentFor(modelFor ? new ScriptedProvider([]) : model);
            const bindModel = (/** @type {{ heard: boolean }} */ now) => {
                ({ heard } = now);
                return agentFor(modelFor ? modelFor(name, name) : model).session(ws, { ...options, tools: [...tools, ...voice?.tools(name, ws) ?? []] });
            };
            /** @type {Chat} */
            const chat = new Chat(ws, agent.session(ws, options), calls, ledger, background, {
                bindModel, policy, prepareWindow: () => prepareWindow?.(name), modelReady: modelReady && (() => modelReady(name)), delegates, answers, readVariables, setVariables, approvals, titler,
                shrinking: runner.shrinking, news,
            });
            chats.set(name, chat);
            return chat;
        } catch (error) {
            calls.close();
            await ws.close();
            throw error;
        }
    }

    /** @param {string} name @returns {Promise<Chat>} */
    async function open(name) {
        if (closed) throw new Error("Hub closed");
        if (chats.has(name)) return chats.get(name);
        if (trash?.has(name)) throw new Error("This session is in the Hub’s trash.");
        if (!opening.has(name)) opening.set(name, create(name).finally(() => opening.delete(name)));
        return opening.get(name);
    }

    /** @param {string} name @returns {Chat} */
    function chat(name) {
        if (closed || !chats.has(name)) throw new Error("Session unavailable");
        return chats.get(name);
    }

    const names = async () => (await store.sessions()).filter(name => !name.includes(".") && !trash?.has(name));

    // Discover all top-level sessions independently of any port or view.
    async function workspaces() {
        /** @type {Workspace[]} */
        const active = [];
        for (const name of await names()) {
            try { active.push((await open(name)).ws); }
            catch (error) { if (!trash?.has(name)) console.warn("Unable to open scheduled session", name, error); }
        }
        return active;
    }

    const summary = (/** @type {string} */ name) => read(store, name, async ws => sessionSummary(await metaOf(ws)));
    /** @type {Required<import("../src/lib/hub/port-host.js").PortHub>} */
    const hub = {
        async listSessions() {
            const rows = await Promise.all((await names()).map(summary));
            return rows.sort((a, b) => b.updatedAt - a.updatedAt);
        },
        async openSession(name) {
            await open(name);
            return summary(name);
        },
        getRuns: name => read(store, chat(name).ws.session, readRuns),
        watch: (name, listener) => chat(name).watch(listener),
        sendTracked: (name, prompt, id) => chat(name).start(id, prompt),
        resume: (name, runId, id) => chat(name).start(id, "(resuming)", runId),
        abandon: (name, runId) => chat(name).abandon(runId),
        context: name => chat(name).context(),
        foldNow: name => chat(name).foldNow(),
        stopFold: name => chat(name).stopFold(),
        stop(name) {
            chat(name).session.cancel();
            approvals.cancel(name);
        },
    };

    // What goes on beside a session's turn (`port-host.js`).
    /** @type {import("../src/lib/hub/port-host.js").Activity} */
    const activity = {
        activity: name => chat(name).activity(),
        withdraw: (name, id) => chat(name).withdraw(id),
        stopCall: (name, id) => chat(name).stopCall(id),
        delegateRuns: (name, child) => chat(name).delegates.runs(child),
        delegateFile: (name, child, path) => chat(name).delegates.readFile(child, path),
        watchDelegate: (name, child, listener) => chat(name).delegates.watch(child, listener),
    };

    /** @param {string} name */
    async function known(name) {
        if (!await store.exists(name)) throw new Error("No such session");
        if (trash?.has(name)) throw new Error("This session is in the Hub’s trash.");
    }

    async function start() {
        const name = await newName(store);
        const ws = await store.open(name);
        try {
            const now = Date.now();
            ws.plane(PLANE).set("meta", { title: "", createdAt: now, updatedAt: now });
            await ws.autoCommit({ tool: "studio.create" });
        } finally {
            await ws.close();
        }
        return name;
    }

    /** A session's variables. @param {string} name */
    async function variables(name) {
        await known(name);
        const view = await store.resolve(name);
        try {
            return { values: variablesOf(await view.plane(PLANE).get(VARIABLES_KEY)) };
        } finally { await view.close(); }
    }

    /** @param {string} name @param {Record<string, string | null>} changes */
    async function setVariables(name, changes) {
        await known(name);
        await (await open(name)).setVariables(changes);
    }

    /** @param {string} name */
    async function recap(name) {
        const recapped = await chat(name).recapped();
        /** @type {Model | undefined} */
        let summarizer;
        // Without a model, it's the last request and the last words.
        try { summarizer = modelFor?.(name, `${name}:recap`); } catch {}
        return recapFor(recapped, { model: summarizer });
    }

    /** @param {string} name @param {CallRecord} record */
    async function recordCall(name, record) {
        await known(name);
        await (await open(name)).recordCall(record);
    }

    /** @param {string} name @param {string} title */
    async function rename(name, title) {
        const next = title.trim().slice(0, TITLE_LIMIT);
        if (!next) throw new Error("Enter a name for the session.");
        await known(name);
        await (await open(name)).rename(next);
    }

    /** Its head once all of it is committed, with no turn running, and its
     *  title. @param {string} name */
    async function settled(name) {
        await known(name);
        const chat = await open(name);
        return chat.hold(async () => {
            const { ws } = chat;
            if (ws.uncommitted) await ws.commit({ tool: "studio.publish" });
            return { head: ws.head, title: (await metaOf(ws)).title || "Untitled" };
        });
    }

    /** The gist it was published to as `shape`.
     *  @param {string} name @param {import("../src/lib/publishing.js").Shape} shape */
    async function published(name, shape) {
        await known(name);
        return read(store, name, ws => publishedTo(ws, shape, name));
    }

    // `copyState` gives the fork what's kept outside the workspace, before
    // it exists, so nothing can open it without its own app data. It
    // returns what discards that again.
    /** @param {string} name @param {string} inherit @param {(to: string) => Promise<() => Promise<void>>} copyState */
    async function fork(name, inherit, copyState) {
        await known(name);
        const suffix = /** @type {Record<string, string>} */ ({ full: "fork", compact: "compact", fresh: "files" })[inherit];
        if (!suffix) throw new Error("Unknown kind of fork");
        const to = await newName(store);
        const chat = await open(name);
        await chat.hold(async () => {
            const { ws } = chat;
            const title = `${(await metaOf(ws)).title || "Untitled"} (${suffix})`;
            const discard = await copyState(to);
            try {
                if (ws.uncommitted) await ws.commit({ tool: "studio.fork" });
                const now = Date.now();
                const child = inherit === "compact" ? await compacted(ws, to) : await ws.fork(to, { inherit: /** @type {"full" | "fresh"} */ (inherit) });
                try { await settleFork(child, { title, createdAt: now, updatedAt: now }, undefined, "studio.fork"); }
                finally { await child.close(); }
            } catch (error) {
                if (await store.exists(to)) await store.delete(to);
                await discard();
                throw error;
            }
        });
        return to;
    }

    /** The session as it is now, without the history behind it.
     *  @param {Workspace} ws @param {string} to */
    async function compacted(ws, to) {
        const snapshot = `${ws.session}.snapshot-${crypto.randomUUID().slice(0, 8)}`;
        await snapshotBranch(store, ws.head, snapshot, { session: ws.session });
        try {
            const from = await store.open(snapshot);
            try { return await from.fork(to, { inherit: "full" }); }
            finally { await from.close(); }
        } finally {
            await store.repo.branches.delete(snapshot);
        }
    }

    // The caller has recorded that it's leaving, so nothing opens it again.
    // `drain` stops its scheduled work, which uses the same workspace.
    /** @param {string} name @param {(ws: Workspace) => Promise<unknown>} drain */
    async function retire(name, drain) {
        await opening.get(name)?.catch(() => {});
        const chat = chats.get(name);
        if (!chat) return;
        chat.session.cancel();
        try {
            await drain(chat.ws);
        } finally {
            await chat.close();
            chats.delete(name);
        }
    }

    /** For good, with its delegates' and its calls' sessions. @param {string} name */
    async function erase(name) {
        const doomed = (await store.sessions()).filter(other => other === name || other.startsWith(name + "."));
        if (doomed.length) await store.delete(doomed);
        await store.repo.store.remove(checkpoints + name);
    }

    async function close() {
        closed = true;
        await Promise.allSettled(opening.values());
        await Promise.all([...chats.values()].map(c => c.close()));
    }

    // Reconcile all unfinished runs under the exclusive store lock
    // before accepting any new connection. Never infer a retry from
    // an admission without a checkpoint.
    try {
        /** @type {Checkpoint[]} */
        const records = [];
        for await (const [key, bytes] of store.repo.store.items(checkpoints)) {
            const record = decode(bytes);
            if (key !== checkpoints + record.snapshot.session) throw new Error("Invalid checkpoint key");
            records.push(record);
        }
        for (const record of records) {
            const name = record.snapshot.session;
            const chat = await (trash?.has(name) ? create(name) : open(name));
            await chat.recover(record);
            // Stopped on its way to the trash.
            if (trash?.has(name)) await retire(name, async () => {});
        }
    } catch (error) {
        await close();
        throw error;
    }
    return {
        hub, activity, workspaces, opened: (/** @type {string} */ name) => chats.get(name), beingDeleted: (/** @type {string} */ name) => !!trash?.has(name), close,
        size: () => chats.size,
        busy: () => [...chats.values()].some(chat => chat.busy || chat.delegates.busy),
        /** The commits open sessions need that no history shows they do. */
        pointsAt: () => [...chats.values()].flatMap(chat => chat.pointsAt()),
        /** Also counts calls running on in the background. */
        idle: async () => {
            if ([...chats.values()].some(chat => chat.busy)) return false;
            return !(await Promise.all([...chats.values()].map(chat => chat.working()))).some(Boolean);
        },
        summary, start, rename, variables, setVariables, recap, recordCall, fork, retire, erase, known, settled, published,
        recordPublished: async (/** @type {string} */ name, /** @type {Parameters<Chat["recordPublished"]>} */ ...made) => {
            await known(name);
            await (await open(name)).recordPublished(...made);
        },
    };
}

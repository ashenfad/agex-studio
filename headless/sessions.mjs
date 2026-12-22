// The same world, conversation format and turn events as Local Studio.
// No DOM, Spoke lifetime or ambient Node execution.
import { Wake } from "@agex-ts/world";
import { AGEX_GUIDE, Agent, RunStream, ScriptedProvider, Session, readRuns } from "agex-ts";
import { DelegateAnswers } from "../src/lib/delegate-answers.js";
import { DELEGATE_TOOL_CALLS, WAKES, delegationOptions } from "../src/lib/delegates.js";
import { sessionSummary } from "../src/lib/hub/contract.js";
import { asOne, wordsOf } from "../src/lib/notes.js";
import { appendPart } from "../src/lib/live-parts.js";
import { heardByVoice } from "../src/lib/persona-bridge.js";
import { recapFor } from "../src/lib/call-recap.js";
import { importFiles } from "../src/lib/ws-paths.js";
import { metaOf, newName, PLANE, settleFork } from "../src/lib/store.js";
import { snapshotBranch } from "../src/lib/snapshot.js";
import { VARIABLES_KEY, applyVariables, namesTaken, variablesOf, withoutKeys } from "../src/lib/variables.js";
import { DEFAULTS } from "../src/lib/settings.js";
import { hubPrimer, hubProfile, hubTools } from "./agent.mjs";
import { needsOf, testFetch } from "./apps/keys.mjs";
import { browserOf } from "./browser/pages.js";
import { createPublicFetch } from "./browser/public-fetch.js";
import { Delegates, codeTasks } from "./delegation.mjs";

const prefix = "studio/checkpoints/";
const TITLE_LIMIT = 200;
const isScheduled = note => !!(note.hold && note.origin);
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const decode = bytes => JSON.parse(new TextDecoder().decode(bytes));

async function read(store, name, inspect) {
    const view = await store.resolve(name);
    try { return await inspect(view); }
    finally { await view.close(); }
}

function assertCurrent(last, runId) {
    if (last?.status !== "interrupted" || last.runId !== runId) {
        throw new Error("Expected the latest interrupted run");
    }
}

// Each entry has at most one writer. Capture admission before releasing
// the caller, but let the agent finish even if every viewer disconnects.
class Chat {
    #listeners = new Set();
    #active;
    #blocked = false;
    #closing = false;

    #checking;
    #generation = 0;
    #wake;
    #background;
    #bindModel;
    #modelReady;
    #readVariables;
    #setVariables;
    #waiting = false;
    /** Turns its delegates' answers may still start by themselves: none
     *  until a turn runs, so a Hub that restarts leaves them for the
     *  owner, as it does a turn cut short. */
    #answerWakes = 0;
    /** Whether messages left waiting may start a turn: not ones a
     *  restart found, which go with the owner's next message. */
    #heard = false;
    /** No owner has spoken since a schedule woke it, so what its
     *  delegates' answers start is background work too. */
    #unattended = false;
    /** What the last undo took away, while nothing has followed it. */
    #undone = null;

    constructor(ws, session, calls, ledger, background, { bindModel, modelReady, delegates, answers, readVariables, setVariables } = {}) {
        this.delegates = delegates;
        this.answers = answers;
        this.#bindModel = bindModel;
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
        this.key = prefix + ws.session;
        this.kv = ws.store.repo.store;
    }

    watch(listener) {
        listener({ type: "snapshot", live: structuredClone(this.#active?.live ?? null) });
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    #emit(update) {
        for (const listener of this.#listeners) {
            try { listener(structuredClone(update)); }
            catch { this.#listeners.delete(listener); }
        }
    }

    async checkpoint(snapshot) {
        const turn = this.#active;
        if (!turn || turn.runId && turn.runId !== snapshot.runId) throw new Error("unexpected run checkpoint");
        await this.kv.set(this.key, encode({ requestId: turn.requestId, snapshot, notes: turn.notes }));
        if (!turn.runId) {
            this.ledger.bindRun(turn.requestId, snapshot.runId);
            turn.runId = snapshot.runId;
            if (turn.woken === "schedule") this.#unattended = true;
            else if (!turn.woken) this.#spoke({ resumed: turn.resumeId !== undefined });
            turn.admitted.resolve({ type: "started", runId: snapshot.runId });
        }
    }

    /** The owner is here: what may start by itself starts afresh. */
    #spoke({ resumed = false } = {}) {
        this.#heard = true;
        this.#answerWakes = WAKES;
        this.#unattended = false;
        if (resumed) return;
        this.#wake.heard();
        this.#background?.allowance(this.ws.session).heard();
    }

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
    async changeModel(apply) {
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

    // Take the turn's place, so none starts meanwhile.
    async hold(work) {
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        if (this.#active) throw new Error("A turn is running in this session. Stop it or wait for it to finish.");
        const action = { held: true };
        this.#active = action;
        this.#generation++;
        try {
            action.done = work();
            return await action.done;
        } finally {
            this.#active = null;
        }
    }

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
        await this.#readVariables();
        // What follows is the owner's. Don't wake over it.
        await this.#wake.ended("cancelled");
    }

    /** Back to where run `runId` began, taking the later ones with it. */
    async undo(runId, check) {
        const head = await this.hold(async () => {
            await check(this.ws);
            const runs = await this.session.runs();
            const at = runs.findIndex(run => run.runId === runId);
            if (at < 0) throw new Error("Unknown run");
            const turn = await this.ws.plane(PLANE).get("turns/" + runId);
            if (!turn?.before) throw new Error("This turn’s starting point isn’t recorded, so it can’t be undone.");
            // Before the checkout, so nothing they started lands on what it puts back.
            await this.answers.unsay(runs.slice(at));
            const from = this.ws.head;
            await this.#checkout(turn.before);
            this.#undone = { from, at: this.ws.head };
            return this.ws.head;
        });
        this.#emit({ type: "ended", status: "cancelled", reply: "", error: null });
        return head;
    }

    /** Take back the undo that left the session at `head`. */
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
     *  take them in as its own. Their paths. */
    importFiles(files) { return this.hold(() => importFiles(this.ws, files)); }

    /** @param {string} path  under /workspace */
    async removeFile(path) { await this.hold(() => this.ws.files.remove("/workspace/" + path)); }

    /** What the context meter shows (`port-host.js`). A turn's own
     *  requests say their size as they go. */
    async context() {
        const measured = !this.#active && (await this.session.runs()).length > 0;
        return {
            tokens: measured ? (await this.session.context()).tokens : null,
            budget: this.session.agent.compaction?.budget ?? 0,
            folds: (await this.ws.compaction.folds()).length,
        };
    }

    // Beside a turn, whose commits take it in too. Not beside an undo,
    // which moves the workspace under it.
    async rename(title) {
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        const plane = this.ws.plane(PLANE);
        const next = { ...await plane.get("meta"), title, named: true, updatedAt: Date.now() };
        // The turn starting now writes the record it read before this one.
        if (this.#active) this.#active.meta = next;
        plane.set("meta", next);
        await this.ws.autoCommit({ tool: "studio.rename" });
    }

    /** Beside a turn too, as a rename is. Its agent has them from its next
     *  call. */
    async setVariables(changes) {
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        const errors = await this.#setVariables(changes);
        if (errors.length) throw new Error(errors.join("; "));
    }

    /** Keep a voice call about it, for the next one's recap. A turn running
     *  commits it with its own. */
    async recordCall(record) {
        while (this.#active?.held) await this.#active.done?.catch(() => {});
        if (this.#closing || this.#blocked) throw new Error("Session unavailable");
        const plane = this.ws.plane(PLANE);
        plane.set("calls/" + record.id, record);
        plane.set("calls/last", record.id);
        if (!this.#active) await this.ws.autoCommit({ tool: "studio.call" });
    }

    /** What a call's voice is told of it (`src/lib/call-recap.js`). */
    async recapped() {
        const plane = this.ws.plane(PLANE);
        const turn = this.#active?.live;
        const live = [];
        for (const event of turn?.events ?? []) appendPart(live, event);
        const [meta, runs, folds] = await Promise.all([plane.get("meta"), this.session.runs(), this.ws.compaction.folds()]);
        return {
            name: this.ws.session, title: meta?.title ?? "", busy: !!turn, live, folds, ws: this.ws,
            runs: turn ? runs.filter(run => run.runId !== this.#active?.runId) : runs,
            async lastCall() {
                const id = await plane.get("calls/last");
                return typeof id === "string" ? await plane.get("calls/" + id) : null;
            },
        };
    }

    // A tick, a new note and a reconnect may coincide. Do not hold the
    // chat busy while reading an idle inbox. A foreground turn taking the
    // slot invalidates this check even if it finishes before the read.
    checkWake() {
        if (!this.#background || this.#closing || this.#blocked || this.#active) return;
        this.#checking ??= this.#checkWake().finally(() => { this.#checking = null; });
        return this.#checking;
    }

    async #checkWake() {
        const name = this.ws.session;
        const generation = this.#generation;
        // Each wake is a durable admission. Without a provider, every tick
        // would record another one that can only fail. The note waits.
        const ready = this.#modelReady?.() ?? true;
        if (ready) this.#waiting = false;
        const decision = await this.#wake.next(this.session.inbox);
        if (decision.kind !== "woken" && decision.kind !== "message") return;
        // A message a restart found starts nothing, and holds up nothing.
        const why = decision.kind === "message" && this.#mayStart("message") ? "message"
            : decision.notes.some(isScheduled) && this.#mayStart("schedule") ? "schedule" : "answer";
        if (!this.#mayStart(why) || why === "answer" && !decision.notes.some(note => note.kind !== "principal" && !isScheduled(note))) return;
        if (!ready) {
            if (!this.#waiting) console.warn(`${name}: notes are waiting. The selected model is unavailable.`);
            this.#waiting = true;
            return;
        }
        if (generation !== this.#generation || this.#closing || this.#blocked) return;
        if ((await this.session.runs()).at(-1)?.status === "interrupted") return;
        if (generation !== this.#generation || this.#closing || this.#blocked || !this.#mayStart(why)) return;
        const id = "wake-" + crypto.randomUUID();
        return this.ledger.run(id, { method: "wake", name, args: decision.notes.map(n => n.id) }, () => {
            if (generation !== this.#generation || this.#closing || this.#blocked) return;
            return this.#start({ requestId: id, prompt: "", ...(why === "message" ? { waiting: decision } : { woken: why }) });
        });
    }

    /** Whether a turn nobody sent may start now. Schedules draw on the
     *  session's allowance, and stop while background work is paused. The
     *  answers to what an owner's turn asked have their own few. */
    #mayStart(why) {
        if (why === "message") return this.#heard;
        const { allowance, paused } = this.#background;
        if (why === "answer" && !this.#unattended) return this.#answerWakes > 0;
        return (why === "schedule" || this.#unattended) && !paused() && allowance(this.ws.session).status().left > 0;
    }

    #takeStart(why) {
        if (!this.#mayStart(why)) return false;
        if (why === "answer" && !this.#unattended) return --this.#answerWakes >= 0;
        return this.#background.allowance(this.ws.session).take();
    }

    start(requestId, prompt, resumeId) {
        if (this.#active && !this.#active.held && resumeId === undefined && !this.#blocked && !this.#closing) return this.#queue(requestId, prompt);
        return this.#start({ requestId, prompt, resumeId });
    }

    /** A message for the turn running: it rides the next tool result, or
     *  starts a turn of its own once that one ends. */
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
     *  running on in the background, and messages the agent hasn't read. */
    async activity() {
        const [delegates, pending, background] = await Promise.all([this.delegates.list(), this.session.inbox.pending(), this.#backgroundCalls()]);
        return {
            delegates,
            background: background.map(({ id, tool, summary, started }) => ({ id, tool, summary, started })),
            queued: pending.filter(note => note.kind === "principal").map(({ id, text }) => ({ id, text })),
        };
    }

    async #backgroundCalls() {
        return (await this.calls.calls()).filter(row => row.detached && row.state === "running" && row.child === null);
    }

    /** Take back a message the agent hasn't read: whether it still could. */
    async withdraw(id) {
        const mine = (await this.session.inbox.pending()).some(note => note.id === id && note.kind === "principal");
        return mine && this.session.inbox.withdraw(id);
    }

    async stopCall(id) {
        if ((await this.#backgroundCalls()).some(row => row.id === id)) await this.calls.kill(id);
    }

    /** Whether anything but a turn here may still write to the store. */
    async working() { return this.delegates.busy || (await this.#backgroundCalls()).length > 0; }

    /** `woken`: what starts it when nobody sent it, a "schedule" or an
     *  "answer". It opens with the notes, told once they're delivered.
     *  `waiting` is the inbox's word on messages to open with. */
    #start({ requestId, prompt, resumeId, woken = null, waiting = null }) {
        if (this.#blocked) throw new Error("Restart the Hub to reconcile the last turn");
        if (this.#active) return { type: "not-sent", message: "Session busy" };
        this.#generation++;
        const turn = { requestId, prompt, resumeId, woken, waiting, notes: [], admitted: Promise.withResolvers() };
        this.#active = turn;
        turn.done = this.#run(turn);
        return turn.admitted.promise;
    }

    async #run(turn) {
        const { resumeId, admitted, woken, waiting } = turn;
        let { prompt } = turn;
        /** Messages that waited for this one, which they open. */
        let waited = [];
        const unlisten = this.session.inbox.listen(notes => {
            for (const note of notes) turn.notes.push(note.id);
            if (woken && turn.live && !turn.live.prompt) turn.live.prompt = turn.opening = this.session.inbox.render(notes);
        });
        try {
            const runs = await this.session.runs();
            const last = runs.at(-1);
            if (resumeId !== undefined) assertCurrent(last, resumeId);
            else if (last?.status === "interrupted") throw new Error("Resume or abandon the interrupted turn first");
            if (this.#closing) throw new Error("Hub closing");
            const meta = await this.ws.plane(PLANE).get("meta");
            turn.meta ??= meta ?? {};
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
            turn.live = { prompt, events: [] };
            this.answers.begin();
            this.#emit({ type: "started", prompt });
            const onEvent = event => {
                if (event.kind === "RunStarted" && resumeId === undefined) {
                    const plane = this.ws.plane(PLANE);
                    const now = Date.now();
                    const { meta } = turn;
                    plane.set("turns/" + event.runId, { before: this.ws.head, at: now });
                    plane.set("meta", { ...meta, updatedAt: now, createdAt: meta.createdAt || now,
                        title: meta.title || wordsOf(prompt).trim().slice(0, 80) });
                }
                turn.live.events.push(event);
                const { opening } = turn;
                turn.opening = undefined;
                this.#emit({ type: "event", event, ...(opening !== undefined && { prompt: opening }) });
            };
            const input = woken ? { wake: true } : resumeId === undefined ? { prompt } : { resume: true };
            const result = await new RunStream(this.session, { ...input, onEvent }).wait();
            // Answers a call took from the inbox, when a stop cut off its result.
            if (result.status !== "completed") await this.answers.handBack(await this.session.runs(), result.status);
            await this.#wake.ended(result.status, { woken: !!woken });
            // The final workspace commit wins if we die before cleanup.
            await this.kv.remove(this.key);
            admitted.resolve({ type: "error", message: result.message ?? "Turn ended before checkpoint" });
            this.#emit({ type: "ended", status: result.status, reply: result.text, error: result.message });
        } catch (error) {
            admitted.reject(error);
            if (turn.live) {
                // Don't advance past a possibly uncommitted result.
                this.#blocked = true;
                this.#emit({ type: "ended", status: "failed", reply: "", error: "Turn failed. Restart to reconcile." });
            }
        } finally {
            unlisten();
            // It never began, so what waited waits on.
            if (!turn.runId) for (const text of waited) await this.session.inbox.put(text).catch(error => console.warn("Hub message not kept", this.ws.session, error));
            this.#active = null;
            // For answers that landed after its last tool call.
            this.#recheck();
        }
    }

    async close() {
        this.#closing = true;
        this.session.cancel();
        await this.#checking?.catch(() => {});
        await this.#active?.done?.catch(() => {});
        for (const { id } of await this.#backgroundCalls()) await this.calls.kill(id).catch(() => {});
        await this.delegates.close();
        await this.session.close();
        this.calls.close();
        await this.ws.close();
    }
}

export async function openSessions({ store, model, modelFor, modelReady, compaction = null, ledger, runner, router, network = createPublicFetch(), browser, allowedSites = [], apps, appAgent, approvals, keys, background, trash, calls: voice }) {
    if (typeof Session.prototype.recover !== "function") throw new Error("Session recovery requires agex-ts 0.15.2 or newer");
    const worker = runner?.worker;
    if (worker?.target !== "browser" || typeof worker.factory !== "function") throw new Error("Missing Chromium worker");
    const chats = new Map();
    const opening = new Map();
    let closed = false;

    async function create(name) {
        if (name.includes(".") || !await store.exists(name)) throw new Error("No such session");
        // The model as it's chosen when each call goes.
        const agex = codeTasks(() => modelFor ? modelFor(name, `${name}:tasks`) : model);
        // Its delegates have the same ones. The profile reads them live.
        let variables = {};
        const secrets = () => keys.agentSecrets(name);
        const shown = () => withoutKeys(variables, secrets());
        const tabs = new Map();
        const profile = hubProfile({
            worker, db: apps?.dbHost(name), agex, hold: background?.hold, network, openPdf: runner.openPdf, opus: runner.opus,
            bundle: runner.bundle, browser: browser && browserOf(tabs), router,
            secrets, variables: shown,
        });
        const ws = await store.open(name, { profile });
        const readVariables = async () => { variables = variablesOf(await ws.plane(PLANE).get(VARIABLES_KEY)); };
        /** Make `changes` to them: what's wrong with those, or nothing. */
        const setVariables = async changes => {
            const needs = await needsOf(ws.files);
            const { next, errors } = applyVariables(variables, changes, { taken: namesTaken(Object.keys(secrets()), needs) });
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
            const reach = ws => ({
                database: options => apps.testCopy(name, options),
                task: (call, options) => appAgent.task(name, call, { ...options, prompt: false }),
                model: (call, options) => appAgent.model(name, call, { ...options, prompt: false }),
                variables: () => variables,
                fetch: testFetch({ name, keys, network, files: ws.files }),
            });
            // A delegate tests its own app and browses in tabs of its own,
            // on the sites its session may see. It can't ask the owner.
            const toolsFor = (ws, asks) => [
                ...(browser ? [...browser.tools({ ws, allowedSites: sites, reach: reach(ws), asks, tabs }), approvals.tool(ws.session)] : []),
                ...hubTools({ name: ws.session, delegate: !asks, keys, asks, variables: () => variables, setVariables }),
            ];
            const tools = toolsFor(ws, approvals);
            const inbox = ws.inbox();
            // Each command and code call runs on a fork of the session, landed
            // when it ends, so one can go on in the background.
            const toolOptions = {
                vision: true, codePrimer: AGEX_GUIDE, calls: "fork",
                ...delegationOptions(name, () => hub.listSessions(), DEFAULTS.retentionHours),
            };
            const answers = new DelegateAnswers(name, () => ({ ws, inbox, calls }));
            /** Whether a voice call's words are in its history, which its delegates share. */
            let heard = false;
            const primer = more => hubPrimer(profile, tools, { router: router?.ready, heard, ...more });
            const delegates = new Delegates({
                ws, inbox, calls, toolOptions, tools: child => toolsFor(child),
                agent: child => new Agent({
                    model: modelFor ? modelFor(name, child) : model, settings: { maxTokens: 16000 },
                    primer: primer({ delegate: true }), compaction, maxToolCalls: DELEGATE_TOOL_CALLS,
                }),
                onCollect: answer => answers.collect(answer),
                onAnswer: () => chats.get(name)?.checkWake(),
            });
            // agex sessions share the workspace, inbox and call table
            // between agents. Close only when the workspace is done.
            const options = {
                inbox, tools, sessions: delegates.helper,
                // Once the owner writes, a long call runs on in the background,
                // and its end, a note, wakes the session as an answer does.
                toolOptions: { ...toolOptions, detach: true, wakes: true },
                checkpoint: snapshot => chat.checkpoint(snapshot),
            };
            const agentFor = model => new Agent({ model, settings: { maxTokens: 16000 }, primer: primer({ voice: voice?.voice(name) ?? null }), compaction });
            // Keep an idle session for history, recovery and abandon even when
            // the selected provider is gone. Only bindModel supplies live turns.
            const agent = agentFor(modelFor ? new ScriptedProvider([]) : model);
            const bindModel = now => {
                ({ heard } = now);
                return agentFor(modelFor ? modelFor(name, name) : model).session(ws, { ...options, tools: [...tools, ...voice?.tools(name, ws) ?? []] });
            };
            const chat = new Chat(ws, agent.session(ws, options), calls, ledger, background, {
                bindModel, modelReady: modelReady && (() => modelReady(name)), delegates, answers, readVariables, setVariables,
            });
            chats.set(name, chat);
            return chat;
        } catch (error) {
            calls.close();
            await ws.close();
            throw error;
        }
    }

    async function open(name) {
        if (closed) throw new Error("Hub closed");
        if (chats.has(name)) return chats.get(name);
        if (trash?.has(name)) throw new Error("This session is in the Hub’s trash.");
        if (!opening.has(name)) opening.set(name, create(name).finally(() => opening.delete(name)));
        return opening.get(name);
    }

    function chat(name) {
        if (closed || !chats.has(name)) throw new Error("Session unavailable");
        return chats.get(name);
    }

    const names = async () => (await store.sessions()).filter(name => !name.includes(".") && !trash?.has(name));

    // Discover all top-level sessions independently of any port or view.
    async function workspaces() {
        const active = [];
        for (const name of await names()) {
            try { active.push((await open(name)).ws); }
            catch (error) { if (!trash?.has(name)) console.warn("Unable to open scheduled session", name, error); }
        }
        return active;
    }

    const summary = name => read(store, name, async ws => sessionSummary(await metaOf(ws)));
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
        stop(name) {
            chat(name).session.cancel();
            approvals.cancel(name);
        },
    };

    // What goes on beside a session's turn (`port-host.js`).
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
        const name = newName();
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

    /** A session's variables, and which its agent has a key in place of. */
    async function variables(name) {
        await known(name);
        const view = await store.resolve(name);
        try {
            const values = variablesOf(await view.plane(PLANE).get(VARIABLES_KEY));
            return { values, hidden: Object.keys(keys.agentSecrets(name)).filter(key => Object.hasOwn(values, key)) };
        } finally { await view.close(); }
    }

    async function setVariables(name, changes) {
        await known(name);
        await (await open(name)).setVariables(changes);
    }

    async function recap(name) {
        const recapped = await chat(name).recapped();
        let summarizer;
        // Without a model, it's the last request and the last words.
        try { summarizer = modelFor?.(name, `${name}:recap`); } catch {}
        return recapFor(recapped, { model: summarizer });
    }

    async function recordCall(name, record) {
        await known(name);
        await (await open(name)).recordCall(record);
    }

    async function rename(name, title) {
        const next = title.trim().slice(0, TITLE_LIMIT);
        if (!next) throw new Error("Enter a name for the session.");
        await known(name);
        await (await open(name)).rename(next);
    }

    // `copyState` gives the fork what's kept outside the workspace, before
    // it exists, so nothing can open it without its own app data.
    async function fork(name, inherit, copyState) {
        await known(name);
        const suffix = { full: "fork", compact: "compact", fresh: "files" }[inherit];
        if (!suffix) throw new Error("Unknown kind of fork");
        const to = newName();
        const chat = await open(name);
        await chat.hold(async () => {
            const { ws } = chat;
            const title = `${(await metaOf(ws)).title || "Untitled"} (${suffix})`;
            const discard = await copyState(to);
            try {
                if (ws.uncommitted) await ws.commit({ tool: "studio.fork" });
                const now = Date.now();
                const child = inherit === "compact" ? await compacted(ws, to) : await ws.fork(to, { inherit });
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

    /** The session as it is now, without the history behind it. */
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

    /** For good, with its delegates' and its calls' sessions. */
    async function erase(name) {
        const doomed = (await store.sessions()).filter(other => other === name || other.startsWith(name + "."));
        if (doomed.length) await store.delete(doomed);
        await store.repo.store.remove(prefix + name);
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
        const records = [];
        for await (const [key, bytes] of store.repo.store.items(prefix)) {
            const record = decode(bytes);
            if (key !== prefix + record.snapshot.session) throw new Error("Invalid checkpoint key");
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
        hub, activity, workspaces, opened: name => chats.get(name), beingDeleted: name => !!trash?.has(name), close,
        busy: () => [...chats.values()].some(chat => chat.busy || chat.delegates.busy),
        /** Also counts calls running on in the background. */
        idle: async () => {
            if ([...chats.values()].some(chat => chat.busy)) return false;
            return !(await Promise.all([...chats.values()].map(chat => chat.working()))).some(Boolean);
        },
        summary, start, rename, variables, setVariables, recap, recordCall, fork, retire, erase, known,
    };
}

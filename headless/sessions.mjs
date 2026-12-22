// The same world, conversation format and turn events as Local Studio.
// No DOM, Spoke lifetime or ambient Node execution.
import { Wake } from "@agex-ts/world";
import { Agent, RunStream, ScriptedProvider, Session, readRuns } from "agex-ts";
import { sessionSummary } from "../src/lib/hub/contract.js";
import { metaOf, newName, PLANE, settleFork } from "../src/lib/store.js";
import { snapshotBranch } from "../src/lib/snapshot.js";
import { VARIABLES_KEY, variablesOf } from "../src/lib/variables.js";
import { hubPrimer, hubProfile } from "./agent.mjs";

const prefix = "studio/checkpoints/";
const TITLE_LIMIT = 200;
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
    #waiting = false;
    /** What the last undo took away, while nothing has followed it. */
    #undone = null;

    constructor(ws, session, calls, ledger, background, { bindModel, modelReady } = {}) {
        this.#bindModel = bindModel;
        this.#modelReady = modelReady;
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
            if (!turn.woken && turn.resumeId === undefined) {
                this.#wake.heard();
                this.#background?.allowance(this.ws.session).heard();
            }
            turn.admitted.resolve({ type: "started", runId: snapshot.runId });
        }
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
        // What follows is the owner's. Don't wake over it.
        await this.#wake.ended("cancelled");
    }

    /** Back to where run `runId` began, taking the later ones with it. */
    async undo(runId, check) {
        const head = await this.hold(async () => {
            await check(this.ws);
            if (!(await this.session.runs()).some(run => run.runId === runId)) throw new Error("Unknown run");
            const turn = await this.ws.plane(PLANE).get("turns/" + runId);
            if (!turn?.before) throw new Error("This turn’s starting point isn’t recorded, so it can’t be undone.");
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
            this.#undone = null;
            return this.ws.head;
        });
        this.#emit({ type: "ended", status: "cancelled", reply: "", error: null });
        return next;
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

    // A tick, a new note and a reconnect may coincide. Do not hold the
    // chat busy while reading an idle inbox. A foreground turn taking the
    // slot invalidates this check even if it finishes before the read.
    checkWake() {
        if (!this.#background || this.#closing || this.#blocked || this.#active) return;
        this.#checking ??= this.#checkWake().finally(() => { this.#checking = null; });
        return this.#checking;
    }

    async #checkWake() {
        const { allowance, paused } = this.#background;
        const name = this.ws.session;
        const generation = this.#generation;
        if (paused() || !allowance(name).status().left) return;
        // Each wake is a durable admission. Without a provider, every tick
        // would record another one that can only fail. The note waits.
        const ready = this.#modelReady?.() ?? true;
        if (ready) this.#waiting = false;
        const decision = await this.#wake.next(this.session.inbox);
        if (decision.kind !== "woken" || !decision.notes.some(note => note.hold && note.origin)) return;
        if (!ready) {
            if (!this.#waiting) console.warn(`${name}: scheduled notes are waiting. The selected model is unavailable.`);
            this.#waiting = true;
            return;
        }
        if (generation !== this.#generation || this.#closing || this.#blocked) return;
        if ((await this.session.runs()).at(-1)?.status === "interrupted") return;
        if (generation !== this.#generation || this.#closing || this.#blocked || paused()) return;
        const id = "wake-" + crypto.randomUUID();
        return this.ledger.run(id, { method: "wake", name, args: decision.notes.map(n => n.id) }, () => {
            if (generation !== this.#generation || this.#closing || this.#blocked) return;
            return this.start(id, "(scheduled wake)", undefined, true);
        });
    }

    start(requestId, prompt, resumeId, woken = false) {
        if (this.#blocked) throw new Error("Restart the Hub to reconcile the last turn");
        if (this.#active) return { type: "not-sent", message: "Session busy" };
        this.#generation++;
        const turn = { requestId, prompt, resumeId, woken, notes: [], admitted: Promise.withResolvers() };
        this.#active = turn;
        turn.done = this.#run(turn);
        return turn.admitted.promise;
    }

    async #run(turn) {
        const { prompt, resumeId, admitted, woken } = turn;
        const unlisten = this.session.inbox.listen(notes => {
            for (const note of notes) if (note.hold && note.origin) turn.notes.push(note.id);
        });
        try {
            const last = (await this.session.runs()).at(-1);
            if (resumeId !== undefined) assertCurrent(last, resumeId);
            else if (last?.status === "interrupted") throw new Error("Resume or abandon the interrupted turn first");
            if (this.#closing) throw new Error("Hub closing");
            const meta = await this.ws.plane(PLANE).get("meta");
            turn.meta ??= meta ?? {};
            if (this.#closing) throw new Error("Hub closing");
            // Bind once for all model calls in this run. An unavailable
            // selection must leave the inbox and wake allowance intact.
            if (this.#bindModel) this.session = this.#bindModel();
            if (woken && (this.#background.paused() || !this.#background.allowance(this.ws.session).take())) {
                admitted.resolve({ type: "not-sent", message: "Background work is paused or out of starts" });
                return;
            }
            turn.live = { prompt, events: [] };
            this.#emit({ type: "started", prompt });
            const onEvent = event => {
                if (event.kind === "RunStarted" && resumeId === undefined) {
                    const plane = this.ws.plane(PLANE);
                    const now = Date.now();
                    const { meta } = turn;
                    plane.set("turns/" + event.runId, { before: this.ws.head, at: now });
                    plane.set("meta", { ...meta, updatedAt: now, createdAt: meta.createdAt || now,
                        title: meta.title || prompt.slice(0, 80) });
                }
                turn.live.events.push(event);
                this.#emit({ type: "event", event });
            };
            const input = woken ? { wake: true } : resumeId === undefined ? { prompt } : { resume: true };
            const result = await new RunStream(this.session, { ...input, onEvent }).wait();
            await this.#wake.ended(result.status, { woken });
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
            this.#active = null;
        }
    }

    async close() {
        this.#closing = true;
        this.session.cancel();
        await this.#checking?.catch(() => {});
        await this.#active?.done?.catch(() => {});
        await this.session.close();
        this.calls.close();
        await this.ws.close();
    }
}

export async function openSessions({ store, model, modelFor, modelReady, compaction = null, ledger, runner, browser, allowedSites = [], apps, appAgent, approvals, background, trash }) {
    if (typeof Session.prototype.recover !== "function") throw new Error("Session recovery requires agex-ts 0.15.2 or newer");
    const worker = runner?.worker;
    if (worker?.target !== "browser" || typeof worker.factory !== "function") throw new Error("Missing Chromium worker");
    const chats = new Map();
    const opening = new Map();
    let closed = false;

    async function create(name) {
        if (name.includes(".") || !await store.exists(name)) throw new Error("No such session");
        const profile = hubProfile({ worker, db: apps?.dbHost(name), hold: background?.hold });
        const ws = await store.open(name, { profile });
        const calls = store.calls(name);
        try {
            ws.attachCalls(calls);
            await calls.reconcile();
            const sites = () => [...allowedSites, ...approvals.sites(name)];
            // What an app under test reaches, as in its preview.
            const reach = {
                database: options => apps.testCopy(name, options),
                task: (call, options) => appAgent.task(name, call, { ...options, prompt: false }),
                model: (call, options) => appAgent.model(name, call, { ...options, prompt: false }),
                variables: async () => variablesOf(await ws.plane(PLANE).get(VARIABLES_KEY)),
            };
            const tools = browser ? [...browser.tools({ ws, allowedSites: sites, reach, asks: approvals }), approvals.tool(name)] : [];
            // agex sessions share the workspace, inbox and call table
            // between agents. Close only when the workspace is done.
            const options = {
                inbox: ws.inbox(), tools, toolOptions: { vision: true, detach: false },
                checkpoint: snapshot => chat.checkpoint(snapshot),
            };
            const primer = hubPrimer(profile, tools);
            const agentFor = model => new Agent({ model, settings: { maxTokens: 16000 }, primer, compaction });
            // Keep an idle session for history, recovery and abandon even when
            // the selected provider is gone. Only bindModel supplies live turns.
            const agent = agentFor(modelFor ? new ScriptedProvider([]) : model);
            const bindModel = modelFor ? () => agentFor(modelFor(name, name)).session(ws, options) : null;
            const chat = new Chat(ws, agent.session(ws, options), calls, ledger, background, {
                bindModel, modelReady: modelReady && (() => modelReady(name)),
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
        stop(name) {
            chat(name).session.cancel();
            approvals.cancel(name);
        },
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
        hub, workspaces, opened: name => chats.get(name), beingDeleted: name => !!trash?.has(name), close,
        busy: () => [...chats.values()].some(chat => chat.busy),
        summary, start, rename, fork, retire, erase, known,
    };
}

import { errorText } from "../errors.js";
import { RequestLedger } from "./admission.js";
import { replicaTransfers } from "./replica-source.js";
import { TurnJournal } from "./journal.js";
import { portChannels } from "./port-channels.js";
import { CAPABILITIES, checkCall, identifier, isModelRevision, isModelSpec, negotiate } from "./protocol.js";
import { stagedUploads } from "./uploads.js";
import { workspaceActions } from "./workspace.js";

/** @typedef {import("./protocol.js").Call} Call */
/** @typedef {ReturnType<typeof import("./replica-source.js").replicaSource>} Replicas */
/** @typedef {import("../session.svelte.js").ChatSession} ChatSession */
/** @typedef {ReturnType<typeof import("./controls.js").controlActions> & {pauseBackground(name: string, paused: boolean): Promise<null>}} Controls */
/** @typedef {import("./contract.js").SendResult} SendResult */
/** @typedef {import("./remote.js").ModelOptions} ModelOptions */
/** @typedef {import("../model-catalog.js").CatalogModel} CatalogModel */
/** @typedef {{
 *   modelOptions(name: string): ModelOptions | Promise<ModelOptions>,
 *   chooseModel(name: string, spec: string, revision: string): ModelOptions | Promise<ModelOptions>,
 *   modelList?(provider: string): Promise<CatalogModel[]>
 * }} Models */
/** The owner's keys on the Hub, without their values, and sessions'
 * variables. `giveKey` answers an agent's question for one.
 * @typedef {{ id: string, label: string, origins: string[] }} KeyEntry
 * @typedef {{ session: string, who: "agent" | "app", name: string, origins: string[] }} KeyGrant
 * @typedef {{
 *   keys(): Promise<(KeyEntry & { grants: KeyGrant[] })[]>,
 *   removeKey(id: string): Promise<void>,
 *   revokeKey(name: string, who: "agent" | "app", secret: string): Promise<void>,
 *   giveKey(name: string, id: string, pick: import("../key-fields.js").KeyPick): Promise<null>,
 *   variables(name: string): Promise<{ values: Record<string, string>, hidden: string[] }>,
 *   setVariables(name: string, changes: Record<string, string | null>): Promise<void>
 * }} Config */
/** Whole sessions, open on this port or not.
 * @typedef {import("./contract.js").SessionSummary & { trashedAt: number }} Trashed
 * @typedef {{
 *   createSession(): Promise<string>,
 *   renameSession(name: string, title: string): Promise<void>,
 *   forkSession(name: string, inherit: string): Promise<string>,
 *   trash(): Promise<{ sessions: Trashed[], gone: string[] }>,
 *   trashSession(name: string): Promise<void>,
 *   restoreSession(name: string): Promise<void>,
 *   emptyTrash(names: string[]): Promise<void>,
 *   redo(name: string, head: string): Promise<string>
 * }} Manage */
/** What a session's app asks of the Hub, on a port of its own: its calls,
 *  or with a database's ID, the exchange with a device's copy of it.
 *  @typedef {{ open(port: MessagePort, name: string, databaseId: string): Promise<void> }} Apps */
/** What goes on in a session beside its turn: its delegates, the calls
 * running on in the background and the messages waiting.
 * @typedef {{ name: string, task: string, status: import("@agex-ts/world").Job["status"], started: number, unread: boolean, doing: string | null }} DelegateRow
 * @typedef {{
 *   delegates: DelegateRow[],
 *   background: { id: string, tool: string, summary: string, started: number }[],
 *   queued: { id: string, text: string }[]
 * }} ActivityReport
 * @typedef {{
 *   activity(name: string): Promise<ActivityReport>,
 *   withdraw(name: string, id: string): Promise<boolean>,
 *   stopCall(name: string, id: string): Promise<void>,
 *   delegateRuns(name: string, child: string): Promise<readonly import("./contract.js").StoredRun[]>,
 *   delegateFile(name: string, child: string, path: string): Promise<Uint8Array>,
 *   watchDelegate(name: string, child: string, listener: (update: import("./contract.js").Observation) => void): () => void
 * }} Activity */
/** Voice calls, which the owner's device makes: the services there is a key
 * for, a token for one (Phonic, Nuance Live) or an answer to its offer
 * (GPT-Live), a port the
 * session's turns reach it over, what its voice is told of the session,
 * and the call kept there.
 * @typedef {{
 *   services(): Promise<{ id: string, setups?: { name: string, description: string }[] }[]>,
 *   token(): Promise<string>,
 *   phonicVoices(): Promise<{ id: string, name: string, description: string }[]>,
 *   nuanceToken(setup: string): Promise<string>,
 *   liveAnswer(model: string, voice: string, offer: string): Promise<string>,
 *   join(port: MessagePort, name: string, voice: string): void,
 *   recap(name: string): Promise<import("../call-recap.js").Recap>,
 *   record(name: string, record: import("../persona-call.svelte.js").CallRecord): Promise<void>
 * }} Calls */
/** The size of the next request in tokens, or null while a turn runs or
 * before the first. Past `budget`, earlier turns fold into a summary (0:
 * they never do). `folds` counts those so far.
 * @typedef {{ tokens: number | null, budget: number, folds: number }} ContextReport */
/**
 * The runtime must check the expected interrupted run under the session
 * lock when admitting resume or abandon. The port only checks the wire
 * shape. Repeating a request asks the ledger before consulting live state.
 *
 * @typedef {Pick<import("./contract.js").Hub, "listSessions" | "openSession" | "getRuns" | "watch" | "stop"> & {
 *    sendTracked(name: string, prompt: string, requestId: string): Promise<SendResult>,
 *    resume?(name: string, runId: string, requestId: string): Promise<SendResult>,
 *    abandon?(name: string, runId: string, requestId: string): Promise<void>,
 *    context?(name: string): Promise<ContextReport>
 * }} PortHub
 * @typedef {Pick<import("../studio.svelte.js").Studio, "opened" | "beingDeleted" | "refresh"> & {hub: PortHub}} HostStudio
 */

/** Copy only display fields before replying or recording a mutation in
 * the ledger. Never forward provider objects or raw provider errors.
 * @param {() => ModelOptions | Promise<ModelOptions>} read
 * @returns {Promise<ModelOptions>} */
async function publicModels(read) {
    try {
        const { providers, defaultModel, current, revision, available } = await read();
        if (!Array.isArray(providers) || !isModelSpec(defaultModel) || !isModelSpec(current)
            || !isModelRevision(revision) || typeof available !== "boolean") throw new Error();
        const choices = providers.map(({ id, label, models }) => {
            if (!identifier(id) || !/^[a-z][a-z0-9-]*$/.test(id) || !identifier(label)
                || !Array.isArray(models) || !models.every(model => typeof model === "string" && isModelSpec(`${id}:${model}`))) {
                throw new Error();
            }
            return { id, label, models: [...models] };
        });
        return { providers: choices, defaultModel, current, revision, available };
    } catch (error) {
        const safe = [
            "Session busy", "Session unavailable", "Resume or abandon the interrupted turn first",
            "The model choice changed. Refresh and try again.", "Model unavailable on this Hub.",
            "Selected model unavailable. Choose another model on the Hub.",
        ];
        const message = error?.message;
        throw new Error(safe.includes(message) ? message : "Hub model options unavailable");
    }
}

/** A provider's models as a device may have them: only the fields it
 * reads, and never why a list couldn't be had beyond its status.
 * @param {string} provider @param {() => Promise<CatalogModel[]>} read */
async function publicModelList(provider, read) {
    const listed = await read().catch((error) => {
        throw new Error(/^(HTTP \d{3}|no answer)$/.test(error?.message) ? error.message : "Model list unavailable");
    });
    const number = (/** @type {unknown} */ value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    const flag = (/** @type {unknown} */ value) => (typeof value === "boolean" ? value : null);
    return listed.filter(({ id }) => isModelSpec(provider + ":" + id)).slice(0, 5000).map(({ id, name, context, input, output, images, tools }) => ({
        id, name: String(name).slice(0, 200), context: number(context), input: number(input), output: number(output), images: flag(images), tools: flag(tools),
    }));
}

/**
 * A trusted port host for one Studio. A connection only owns its
 * subscriptions. All ports share admission outcomes and the same stream.
 * Replacing this host rotates its identity, even on the same store.
 */
export class PortHost {
    #id = crypto.randomUUID();
    #studio;
    #workspace;
    #controls;
    #models;
    #manage;
    #replicas;
    #apps;
    #activity;
    #config;
    #calls;
    #limit;
    #ledger;
    /** @type {Map<string, { chat: ChatSession, journal: TurnJournal }>} */
    #sessions = new Map();
    /** @type {Set<() => void>} */
    #links = new Set();
    #closed = false;

    /** @param {HostStudio} studio
     * @param {{ ledger?: Pick<RequestLedger, "run">, controls?: Partial<Controls>, models?: Models, manage?: Manage, replicas?: Replicas, apps?: Apps, activity?: Activity, config?: Config, calls?: Calls, replayLimit?: number }} [options] */
    constructor(studio, { ledger = new RequestLedger(), controls = {}, models, manage, replicas, apps, activity, config, calls, replayLimit = 256 } = {}) {
        this.#studio = studio;
        this.#workspace = workspaceActions(studio);
        this.#controls = controls;
        this.#models = models;
        this.#manage = manage;
        this.#replicas = replicas;
        this.#apps = apps;
        this.#activity = activity;
        this.#config = config;
        this.#calls = calls;
        this.#ledger = ledger;
        this.#limit = replayLimit;
    }

    get hubId() {
        return this.#id;
    }

    /** @param {string} name */
    async #open(name) {
        const row = await this.#studio.hub.openSession(name);
        const chat = this.#studio.opened(name);
        if (this.#closed || !chat?.ws || this.#studio.beingDeleted(name)) throw new Error("session closed");
        const prior = this.#sessions.get(name);
        if (prior?.chat !== chat) {
            prior?.journal.close();
            const journal = new TurnJournal(this.#id, name, this.#studio.hub, this.#limit);
            this.#sessions.set(name, { chat, journal });
        }
        return { row, chat };
    }

    /** Bind only an explicitly trusted port. No global message listener.
     * @param {MessagePort} port @param {readonly string[]} [capabilities] */
    serve(port, capabilities = CAPABILITIES) {
        if (this.#closed) throw new Error("Hub closed");
        const { hub } = this.#studio;
        const offered = capabilities.filter((capability) => {
            switch (capability) {
                case "replicas": return !!this.#replicas;
                case "apps": return !!this.#apps;
                case "config": return !!this.#config;
                case "calls": return capabilities.includes("turns") && !!this.#calls;
                case "activity": return capabilities.includes("turns") && !!this.#activity;
                case "manage": return capabilities.includes("sessions") && !!this.#manage;
                case "models": return capabilities.includes("sessions") && typeof this.#models?.modelOptions === "function"
                    && typeof this.#models?.chooseModel === "function";
                case "catalog": return capabilities.includes("models") && typeof this.#models?.modelList === "function";
                case "approvals": return this.#controls.approvals && this.#controls.answer;
                case "schedules": return this.#controls.schedules && this.#controls.controlSchedule;
                case "background": return this.#controls.pauseBackground;
                case "context": return capabilities.includes("sessions") && !!hub.context;
                case "recovery": return capabilities.includes("turns") && hub.resume && hub.abandon;
                default: return true;
            }
        });
        /** @type {ReturnType<typeof negotiate> | undefined} */
        let peer;
        /** @type {Map<string, ChatSession>} */
        const opened = new Map();
        /** @type {Map<string, () => void>} */
        const watches = new Map();
        const channels = portChannels((message) => port.postMessage(message));
        const uploads = stagedUploads();
        const transfers = this.#replicas && replicaTransfers(this.#replicas);
        const dispose = () => {
            if (!this.#links.delete(dispose)) return;
            for (const leave of watches.values()) leave();
            watches.clear();
            transfers?.close();
            uploads.close();
            channels.close();
            port.onmessage = null;
            port.removeEventListener("close", dispose);
            port.postMessage({ type: "disconnect" });
            port.close();
        };
        this.#links.add(dispose);

        /** @param {Call} call */
        const dispatch = async (call) => {
            if (!peer) throw new Error("handshake required");
            const { mutation } = checkCall(peer, call);
            const { method, args, name, id, requestId } = call;
            if (method.startsWith("replica")) return transfers.dispatch(method, name, args);
            if (method === "appPort" || method === "callPort") {
                // Named by its call. It goes with this connection.
                const inner = channels.open(id);
                try {
                    if (method === "callPort") this.#calls.join(inner, name, args[0]);
                    else await this.#apps.open(inner, name, args[0]);
                } catch (error) {
                    channels.drop(id);
                    throw error;
                }
                return;
            }
            if (method === "listSessions") return this.#studio.hub.listSessions();
            if (method === "openSession") {
                const { chat, row } = await this.#open(name);
                opened.set(name, chat);
                return row;
            }
            if (method === "unwatch") {
                watches.get(id)?.();
                watches.delete(id);
                return;
            }
            const managed = this.#managed(call);
            if (managed) {
                return mutation ? this.#ledger.run(/** @type {string} */ (requestId), { method, name, args }, managed) : managed();
            }
            const entry = this.#sessions.get(name);
            if (!entry || opened.get(name) !== entry.chat || this.#studio.opened(name) !== entry.chat ||
                !entry.chat.ws || this.#studio.beingDeleted(name)) throw new Error("open the session first");
            const { journal } = entry;
            if (method === "watch") {
                if (watches.has(id)) throw new Error("duplicate watch");
                watches.set(id, journal.watch(args[0], (frame) => port.postMessage({ type: "frame", id, frame })));
                return;
            }
            if (method === "watchDelegate") {
                if (watches.has(id)) throw new Error("duplicate watch");
                const child = args[0];
                // One per view: a delegate's turns are few and short, so a
                // device that reconnects starts from the turn as it is.
                const turns = new TurnJournal(this.#id, child, { watch: (_, listener) => this.#activity.watchDelegate(name, child, listener) }, 0);
                watches.set(id, () => turns.close());
                turns.watch(null, (frame) => port.postMessage({ type: "frame", id, frame }));
                return;
            }
            if (method === "uploadPart") return uploads.add(name, args[0], args[1]);
            const execute = method === "importFiles"
                ? async () => this.#workspace.importFiles(name, await uploads.take(name, args[0], args[1]))
                : () => this.#operate(call, journal);
            return mutation ? this.#ledger.run(/** @type {string} */ (requestId), { method, name, args }, execute) : execute();
        };

        port.addEventListener("close", dispose);
        port.onmessageerror = dispose;
        port.onmessage = async ({ data }) => {
            if (data?.type === "disconnect") return dispose();
            if (data?.type === "port") return channels.receive(data);
            try {
                if (data?.type === "hello") {
                    if (peer) throw new Error("already connected");
                    peer = negotiate(this.#id, offered, data);
                    port.postMessage({ type: "welcome", ...peer });
                    return;
                }
                const value = await dispatch(data);
                if (this.#links.has(dispose)) port.postMessage({ type: "reply", id: data.id, value });
            } catch (error) {
                if (this.#links.has(dispose)) port.postMessage({ type: "failure", id: data?.id, message: errorText(error) });
            }
        };
        return dispose;
    }

    /** One for a whole session, which needn't be open on this port.
     * @param {Call} call @returns {(() => Promise<any>) | null} */
    #managed({ method, name, args: [a, b, c] }) {
        const manage = this.#manage;
        const config = this.#config;
        switch (method) {
            case "createSession": return async () => manage.createSession();
            case "renameSession": return async () => manage.renameSession(name, a);
            case "forkSession": return async () => manage.forkSession(name, a);
            case "trash": return async () => manage.trash();
            case "trashSession": return async () => manage.trashSession(name);
            case "restoreSession": return async () => manage.restoreSession(name);
            case "emptyTrash": return async () => manage.emptyTrash(a);
            case "keys": return async () => config.keys();
            case "removeKey": return async () => config.removeKey(a);
            case "revokeKey": return async () => config.revokeKey(name, a, b);
            case "giveKey": return async () => config.giveKey(name, a, b);
            case "variables": return async () => config.variables(name);
            case "setVariables": return async () => config.setVariables(name, a);
            case "callToken": return async () => this.#calls.token();
            case "modelList": return () => publicModelList(a, async () => this.#models?.modelList?.(a) ?? []);
            case "callServices": return async () => this.#calls.services();
            case "phonicVoices": return async () => this.#calls.phonicVoices();
            case "nuanceToken": return async () => this.#calls.nuanceToken(a);
            case "liveAnswer": return async () => this.#calls.liveAnswer(a, b, c);
            case "recordCall": return async () => this.#calls.record(name, a);
            default: return null;
        }
    }

    /** @param {Call} call @param {TurnJournal} journal */
    async #operate({ method, name, requestId, args: [a, b, c] }, journal) {
        const hub = this.#studio.hub;
        switch (method) {
            case "getRuns": return hub.getRuns(name);
            case "modelOptions": return publicModels(() => this.#models.modelOptions(name));
            case "chooseModel": return publicModels(() => this.#models.chooseModel(name, a, b));
            case "send": return hub.sendTracked(name, a, requestId);
            case "resume": return hub.resume(name, a, requestId);
            case "abandon": return hub.abandon(name, a, requestId);
            case "stop":
                if (!a || journal.currentRunId !== a) throw new Error("turn changed");
                return hub.stop(name);
            case "head": return this.#workspace.head(name);
            case "files": return this.#workspace.files(name);
            case "readFile": return this.#workspace.readFile(name, a);
            case "removeFile": return this.#workspace.removeFile(name, a);
            case "context": return hub.context(name);
            case "recap": return this.#calls.recap(name);
            case "fork": return this.#workspace.fork(name, a, b);
            case "undo": return this.#workspace.undo(name, a, b);
            case "redo": return this.#manage.redo(name, a);
            case "activity": return this.#activity.activity(name);
            case "withdraw": return this.#activity.withdraw(name, a);
            case "stopCall": return this.#activity.stopCall(name, a);
            case "delegateRuns": return this.#activity.delegateRuns(name, a);
            case "delegateFile": return this.#activity.delegateFile(name, a, b);
            case "approvals": return this.#controls.approvals(name);
            case "answer": return this.#controls.answer(name, a, b);
            case "schedules": return this.#controls.schedules(name);
            case "pauseBackground": return this.#controls.pauseBackground(name, a);
            case "controlSchedule": return this.#controls.controlSchedule(name, a, b, c);
            default: throw new Error("unknown Hub operation");
        }
    }

    /** End the connection service. Studio still owns its local sessions. */
    close() {
        this.#closed = true;
        for (const dispose of this.#links) dispose();
        for (const { journal } of this.#sessions.values()) journal.close();
        this.#sessions.clear();
    }
}

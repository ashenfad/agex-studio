import { folding, isFoldBudget } from "../folding.js";
import { errorText } from "../errors.js";
import { RequestLedger } from "./admission.js";
import { replicaTransfers } from "./replica-source.js";
import { TurnJournal } from "./journal.js";
import { portChannels } from "./port-channels.js";
import { CAPABILITIES, capabilities, checkCall, identifier, isModelRevision, isModelSpec, negotiate, operationOf, operations } from "./protocol.js";
import { stagedUploads } from "./uploads.js";
import { workspaceActions } from "./workspace.js";

/** @typedef {import("./protocol.js").Call} Call */
/** @typedef {ReturnType<typeof import("./replica-source.js").replicaSource>} Replicas */
/** @typedef {import("./workspace.js").OpenChat} ChatSession */
/** A question for the owner. The Hub's agent waits for its answer.
 * @typedef {{ id: string } & import("../../../headless/approvals.mjs").Asked} Approval */
/** @typedef {{
 *   approvals(name: string): Promise<Approval[]>,
 *   answer(name: string, approvalId: string, allowed: boolean): Promise<null>,
 *   schedules(name: string): Promise<import("./remote.js").ScheduleReport>,
 *   controlSchedule(name: string, scheduleName: string, revision: string, action: string): Promise<{ state: string, exit: number | null } | null>,
 *   pauseBackground(name: string, paused: boolean): Promise<null>,
 *   mail?(): Promise<import("./mail.js").MailChoice>,
 *   setMail?(choice: import("./mail.js").MailChoice): Promise<null>
 * }} Controls */
/** @typedef {import("./contract.js").SendResult} SendResult */
/** @typedef {import("./remote.js").ModelOptions} ModelOptions */
/** @typedef {import("../model-catalog.js").CatalogModel} CatalogModel */
/** @typedef {{
 *   modelOptions(name: string): ModelOptions | Promise<ModelOptions>,
 *   chooseModel(name: string, spec: string | null, revision: string): ModelOptions | Promise<ModelOptions>,
 *   chooseFold?(name: string, budget: number | null, revision: string): ModelOptions | Promise<ModelOptions>,
 *   chatgptStatus?(): import("./contract.js").PlanStatus,
 *   modelList?(provider: string): Promise<CatalogModel[]>
 * }} Models */
/** Sessions' variables.
 * @typedef {{
 *   variables(name: string): Promise<{ values: Record<string, string> }>,
 *   setVariables(name: string, changes: Record<string, string | null>): Promise<void>
 * }} Config */
/** What a session takes up, in bytes: as it is now, what only its earlier
 *  commits have, and at least what the Hub gets back when a copy without
 *  history takes its place.
 *  @typedef {{ current: number, history: number, freed: number }} SessionSize */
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
 *   sessionSize?(name: string): Promise<SessionSize>,
 *   redo(name: string, head: string): Promise<string>
 * }} Manage */
/** What a session's app asks of the Hub, on a port of its own: its calls,
 *  or with a database's ID, the exchange with a device's copy of it.
 *  @typedef {{ open(port: MessagePort, name: string, databaseId: string): Promise<void> }} Apps */
/** A device shows a session's app: what the agent does in it comes over the
 *  port (`headless/apps/live.mjs`).
 *  @typedef {{ join(port: MessagePort, name: string): void }} Live */
/** What goes on in a session beside its turn: its delegates, the calls
 * running on in the background, and the messages and other sessions' notes
 * waiting. A `scheduled` delegate is a schedule's own. `folding`: it's being
 * folded on request. An older Hub says nothing of notes or folding.
 * @typedef {{ name: string, task: string, status: import("@agex-ts/world").Job["status"], started: number, unread: boolean, doing: string | null, scheduled?: boolean }} DelegateRow
 * @typedef {{
 *   delegates: DelegateRow[],
 *   background: { id: string, tool: string, summary: string, started: number }[],
 *   queued: { id: string, text: string }[],
 *   notes?: import("../peers.js").PeerNote[],
 *   folding?: boolean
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
 *   callServices(): Promise<{ id: string, setups?: { name: string, description: string }[] }[]>,
 *   callToken(): Promise<string>,
 *   phonicVoices(): Promise<{ id: string, name: string, description: string }[]>,
 *   nuanceToken(setup: string): Promise<string>,
 *   liveAnswer(model: string, voice: string, offer: string): Promise<string>,
 *   join(port: MessagePort, name: string, voice: string): void,
 *   recap(name: string): Promise<import("../call-recap.js").Recap>,
 *   recordCall(name: string, record: import("../persona-call.svelte.js").CallRecord): Promise<void>
 * }} Calls */
/** Sessions as secret gists, on the Hub's own GitHub sign-in: whose gists
 * they are and what's in the way, where a session and its app alone went,
 * and sending it there, again unless `fresh` (`headless/publish.mjs`).
 * @typedef {import("../gist.js").GistRef & { url: string, replaced: boolean, size: number }} Published
 * @typedef {{
 *   publisher(): Promise<{ account: string, problem: string }>,
 *   published(name: string): Promise<import("../gist.js").GistRef | null>,
 *   publishedApp(name: string): Promise<import("../gist.js").GistRef | null>,
 *   publishSession(name: string, shape: import("../publishing.js").Shape, fresh: boolean): Promise<Published>
 * }} Publish */
/** The owner's view of the Hub's own browser, over a port
 * (`headless/browser/views.js`).
 * @typedef {{ view(port: MessagePort, device: string): void }} HubBrowser */
/** The size of the next request in tokens, or null while a turn runs or
 * before the first. Past `budget`, earlier turns fold into a summary (0:
 * they never do). `folds` counts those so far, and `foldable` says whether
 * there's anything new to fold.
 * @typedef {{ tokens: number | null, budget: number, folds: number, foldable?: boolean }} ContextReport */
/**
 * The runtime must check the expected interrupted run under the session
 * lock when admitting resume or abandon. The port only checks the wire
 * shape. Repeating a request asks the ledger before consulting live state.
 *
 * @typedef {Pick<import("./contract.js").Hub, "listSessions" | "openSession" | "getRuns" | "watch"> & {
 *    stop(name: string): void | Promise<void>,
 *    sendTracked(name: string, prompt: string, requestId: string): SendResult | Promise<SendResult>,
 *    resume?(name: string, runId: string, requestId: string): SendResult | Promise<SendResult>,
 *    abandon?(name: string, runId: string, requestId: string): Promise<void>,
 *    context?(name: string): Promise<ContextReport>,
 *    foldNow?(name: string): Promise<void>,
 *    stopFold?(name: string): void
 * }} PortHub
 * @typedef {import("./workspace.js").OpenStudio & {hub: PortHub}} HostStudio
 */

/** What answers each operation (`protocol.js`), by its own name. The hub
 * and its workspaces are always there. A Hub offers what the rest it has
 * can answer.
 * @typedef {{
 *   hub: PortHub, workspace: ReturnType<typeof workspaceActions>, controls: Controls, models: Models, manage: Manage,
 *   replicas: Replicas, apps: Apps, live: Live, activity: Activity, config: Config, calls: Calls, browser: HubBrowser, publish: Publish,
 *   news: import("./news.js").News
 * }} Services */

/** Copy only display fields before replying or recording a mutation in
 * the ledger. Never forward provider objects or raw provider errors.
 * @param {() => ModelOptions | Promise<ModelOptions>} read
 * @returns {Promise<ModelOptions>} */
async function publicOptions(read) {
    try {
        const { providers, defaultModel, current, inherited, revision, available, folding: policy } = await read();
        if (!Array.isArray(providers) || !isModelSpec(defaultModel) || !isModelSpec(current)
            || !isModelRevision(revision) || typeof available !== "boolean") throw new Error();
        const choices = providers.map(({ id, label, models }) => {
            if (!identifier(id) || !/^[a-z][a-z0-9-]*$/.test(id) || !identifier(label)
                || !Array.isArray(models) || !models.every(model => typeof model === "string" && isModelSpec(`${id}:${model}`))) {
                throw new Error();
            }
            return { id, label, models: [...models] };
        });
        let threshold;
        if (policy) {
            const { defaultBudget, override, window } = policy;
            if (!isFoldBudget(defaultBudget) || (override !== null && !isFoldBudget(override))
                || (window !== null && (!Number.isSafeInteger(window) || window <= 0))) throw new Error();
            threshold = folding(defaultBudget, override, window);
        }
        return { providers: choices, defaultModel, current, revision, available, ...(threshold && { folding: threshold }), ...(typeof inherited === "boolean" && { inherited }) };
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

/** Models as a device may have them. @param {Models} models @returns {Models} */
function publicModels({ modelOptions, chooseModel, chooseFold, modelList, chatgptStatus }) {
    return {
        modelOptions: modelOptions && ((name) => publicOptions(() => modelOptions(name))),
        chooseModel: chooseModel && ((name, spec, revision) => publicOptions(() => chooseModel(name, spec, revision))),
        chooseFold: chooseFold && ((name, budget, revision) => publicOptions(() => chooseFold(name, budget, revision))),
        chatgptStatus: chatgptStatus && (() => {
            try {
                const { state, lastSuccess } = chatgptStatus();
                if (!["disabled", "sign-in", "permission", "limit", "ready", "unavailable"].includes(state)) throw new Error();
                return { state, lastSuccess: Number.isSafeInteger(lastSuccess) && lastSuccess > 0 ? lastSuccess : null };
            } catch {
                throw new Error("ChatGPT status unavailable");
            }
        }),
        modelList: modelList && ((provider) => publicModelList(provider, async () => await modelList(provider) ?? [])),
    };
}

/**
 * A trusted port host for one Studio. A connection only owns its
 * subscriptions. All ports share admission outcomes and the same stream.
 * Replacing this host rotates its identity, even on the same store.
 */
export class PortHost {
    #id = crypto.randomUUID();
    #studio;
    /** @type {Partial<Services> & Pick<Services, "hub" | "workspace">} */
    #services;
    #limit;
    #ledger;
    /** @type {Map<string, { chat: ChatSession, journal: TurnJournal }>} */
    #sessions = new Map();
    /** @type {Set<() => void>} */
    #links = new Set();
    #closed = false;

    /** @param {HostStudio} studio
     * @param {Partial<Omit<Services, "hub" | "workspace" | "controls">> & {
     *   controls?: Partial<Controls>, ledger?: Pick<RequestLedger, "run">, replayLimit?: number
     * }} [options] */
    constructor(studio, { ledger = new RequestLedger(), replayLimit = 256, models, ...services } = {}) {
        this.#studio = studio;
        this.#services = /** @type {any} what's missing isn't offered */ ({
            ...services, models: models && publicModels(models), hub: studio.hub, workspace: workspaceActions(studio),
        });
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

    /** Whether everything a capability covers has something to answer it.
     *  @param {string} capability @param {readonly string[]} allowed @returns {boolean} */
    #offers(capability, allowed) {
        if (!allowed.includes(capability)) return false;
        // Every Hub has these.
        if (capability === "sessions" || capability === "turns") return true;
        const { needs } = capabilities[capability];
        if (needs && !this.#offers(needs, allowed)) return false;
        return Object.entries(operations).every(([method, listed]) => {
            const operation = /** @type {import("./protocol.js").Operation} */ (listed);
            if (operation.capability !== capability) return true;
            const service = /** @type {any} */ (this.#services)[operation.service];
            return operation.own ? !!service : typeof service?.[method] === "function";
        });
    }

    /** Bind only an explicitly trusted port. No global message listener.
     * @param {MessagePort} port @param {readonly string[]} [allowed] no more than these */
    serve(port, allowed = CAPABILITIES) {
        if (this.#closed) throw new Error("Hub closed");
        const { hub, replicas, apps, live, calls, browser, news } = this.#services;
        const offered = CAPABILITIES.filter((capability) => this.#offers(capability, allowed));
        /** @type {ReturnType<typeof negotiate> | undefined} */
        let peer;
        /** @type {Map<string, ChatSession>} */
        const opened = new Map();
        /** @type {Map<string, () => void>} */
        const watches = new Map();
        const channels = portChannels((message) => port.postMessage(message));
        const uploads = stagedUploads();
        const transfers = replicas && replicaTransfers(replicas);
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
            if (method === "appPort" || method === "livePort" || method === "callPort" || method === "browserPort") {
                // Named by its call. It goes with this connection.
                const inner = channels.open(id);
                try {
                    if (method === "callPort") calls.join(inner, name, args[0]);
                    else if (method === "browserPort") browser.view(inner, args[0]);
                    else if (method === "livePort") live.join(inner, name);
                    else await apps.open(inner, name, args[0]);
                } catch (error) {
                    channels.drop(id);
                    throw error;
                }
                return;
            }
            if (method === "openSession") {
                const { chat, row } = await this.#open(name);
                opened.set(name, chat);
                return row;
            }
            if (method === "listen") {
                if (watches.has(id)) throw new Error("duplicate watch");
                watches.set(id, news.listen(() => port.postMessage({ type: "news" })));
                return;
            }
            if (method === "unwatch") {
                watches.get(id)?.();
                watches.delete(id);
                return;
            }
            /** @param {() => Promise<any>} execute */
            const run = (execute) => (mutation ? this.#ledger.run(/** @type {string} */ (requestId), { method, name, args }, execute) : execute());
            if (operationOf(method).about !== "open") {
                const value = await run(() => this.#answer(call));
                // One may have come or gone. What an open one does, it tells itself.
                if (mutation) news?.changed();
                return value;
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
                const turns = new TurnJournal(this.#id, child, { watch: (_, listener) => this.#services.activity.watchDelegate(name, child, listener) }, 0);
                watches.set(id, () => turns.close());
                turns.watch(null, (frame) => port.postMessage({ type: "frame", id, frame }));
                return;
            }
            if (method === "uploadPart") return uploads.add(name, args[0], args[1]);
            return run(async () => {
                if (method === "send") return hub.sendTracked(name, args[0], /** @type {string} */ (requestId));
                if (method === "stop") {
                    if (!args[0] || journal.currentRunId !== args[0]) throw new Error("turn changed");
                    return hub.stop(name);
                }
                if (method === "importFiles") return this.#services.workspace.importFiles(name, await uploads.take(name, args[0], args[1]));
                return this.#answer(call);
            });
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

    /** Ask the operation's service. @param {Call} call */
    async #answer({ method, name, args, requestId }) {
        const { service, about, tracked } = operationOf(method);
        const given = [...(about === "hub" ? [] : [name]), ...args, ...(tracked ? [requestId] : [])];
        return /** @type {any} */ (this.#services)[service][method](...given);
    }

    /** End the connection service. Studio still owns its local sessions. */
    close() {
        this.#closed = true;
        for (const dispose of this.#links) dispose();
        for (const { journal } of this.#sessions.values()) journal.close();
        this.#sessions.clear();
    }
}

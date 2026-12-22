import { cborCodec } from "@agex-ts/kvgit";
import { decodePack } from "@agex-ts/kvgit/github";
import { errorText } from "../errors.js";
import { sendFailure } from "./contract.js";
import { portChannels } from "./port-channels.js";
import { LATER, VERSION, checkCall, negotiate } from "./protocol.js";
import { uploadParts } from "./uploads.js";

/** @typedef {import("./journal.js").Frame} Frame */
/** @typedef {import("./contract.js").Observation} Observation */
/** @typedef {{name: string, listener: (update: Observation) => void, resume?: (error?: Error) => void, cursor: import("./journal.js").Cursor | null, delegate?: string}} Watch
 *  `delegate`: one of the session's, watched in its place. */
/** @typedef {import("./contract.js").Hub} Hub */
/** @typedef {ReturnType<typeof import("./workspace.js").workspaceActions>} Workspace */
/** @typedef {ReturnType<typeof import("./controls.js").controlActions>} Controls */
/** @typedef {import("./port-host.js").Manage} Manage */
/** @typedef {import("./port-host.js").Activity} Activity */
/** @typedef {import("./port-host.js").Config} Config */
/** @typedef {import("./port-host.js").Calls} Calls */

/** @typedef {{
 *   providers: {id: string, label: string, models: string[]}[],
 *   defaultModel: string, current: string, revision: string, available: boolean
 * }} ModelOptions */

/** @typedef {Awaited<ReturnType<Controls["schedules"]>>} ScheduleView */
/** @typedef {Omit<ScheduleView, "schedules"> & {
 *   globalPaused?: boolean,
 *   budget?: {left: number, capacity: number, nextAt: number | null},
 *   schedules: (ScheduleView["schedules"][number] & {held?: boolean})[]
 * }} ScheduleReport */

/**
 * A Spoke-side Hub on a trusted, ordered MessagePort. Only subscriptions
 * resume automatically. Keep the request ID with the original intent
 * across page reloads if an explicit retry must survive a closed tab.
 * @implements {Hub}
 */
export class RemoteHub {
    /** @type {string | undefined} */
    #hubId;
    /** @type {ReturnType<typeof negotiate> | undefined} */
    #peer;
    /** @type {MessagePort | undefined} */
    #port;
    /** @type {Map<string, {resolve: (value: any) => void, reject: (error: Error) => void}>} */
    #pending = new Map();
    /** @type {Map<string, Watch>} */
    #watches = new Map();
    /** @type {Map<string, string>} */
    #runs = new Map();
    /** @type {ReturnType<typeof portChannels> | undefined} */
    #channels;

    get hubId() { return this.#hubId; }
    get capabilities() { return this.#peer?.capabilities.slice() ?? []; }

    /** @param {MessagePort} port @param {{hubId?: string, requires?: string[]}} [options] */
    async connect(port, { hubId = this.#hubId, requires = ["sessions", "turns"] } = {}) {
        if (this.#port) throw new Error("already connected");
        if (this.#hubId && hubId !== this.#hubId) throw new Error("wrong Hub");
        this.#port = port;
        const channels = this.#channels = portChannels((message) => port.postMessage(message));
        const lost = () => {
            if (this.#port === port) this.disconnect();
        };
        port.addEventListener("close", lost, { once: true });
        port.onmessageerror = lost;
        port.onmessage = ({ data }) => {
            if (this.#port !== port) return;
            if (data.type === "disconnect") return lost();
            if (data.type === "port") return channels.receive(data);
            if (data.type === "frame") return this.#deliver(data.id, data.frame);
            const id = data.id ?? "";
            const pending = this.#pending.get(id);
            if (!pending) return;
            this.#pending.delete(id);
            if (data.type === "failure") pending.reject(new Error(data.message));
            else if (!id && data.type === "welcome") pending.resolve(data);
            else if (id && data.type === "reply") pending.resolve(data.value);
            else pending.reject(new Error("invalid Hub reply"));
        };

        try {
            const hello = { type: "hello", version: VERSION, hubId, requires, supports: LATER };
            const welcome = await this.#request("", hello);
            if (port !== this.#port) throw new Error("disconnected");
            this.#peer = negotiate(welcome.hubId, welcome.capabilities, { ...hello, version: welcome.version });
            this.#hubId = this.#peer.hubId;
            const watches = [...this.#watches];
            // Share each open, but isolate failures. A deleted session must
            // not prevent another view from resuming on this connection.
            const opens = new Map();
            await Promise.all(watches.map(async ([id, view]) => {
                if (!opens.has(view.name)) opens.set(view.name, this.openSession(view.name));
                try {
                    await opens.get(view.name);
                    if (this.#port !== port || !this.#watches.has(id)) return;
                    await this.#subscribe(id, view);
                } catch (error) {
                    if (this.#port === port) this.#unavailable(id, view, error);
                    return;
                }
                // Even a zero-length replay may follow an interrupted history read.
                if (this.#port === port && this.#watches.has(id)) this.#resume(view);
            }));
            if (port !== this.#port) throw new Error("disconnected");
        } catch (error) {
            lost();
            throw error;
        }
    }

    disconnect() {
        const port = this.#port;
        if (!port) return;
        this.#port = this.#peer = undefined;
        port.onmessage = port.onmessageerror = null;
        for (const pending of this.#pending.values()) pending.reject(new Error("Hub disconnected"));
        this.#pending.clear();
        this.#channels?.close();
        port.postMessage({ type: "disconnect" });
        port.close();
    }

    /** @param {string} id @param {object} message @returns {Promise<any>} */
    #request(id, message) {
        return new Promise((resolve, reject) => {
            if (!this.#port) throw new Error("Hub disconnected");
            this.#port.postMessage(message);
            this.#pending.set(id, { resolve, reject });
        });
    }

    /** @param {string} method @param {string} name @param {any[]} [args]
     *  @param {string} [requestId] @param {string} [id] */
    async #call(method, name, args = [], requestId, id = crypto.randomUUID()) {
        if (!this.#peer) throw new Error("Hub disconnected");
        /** @type {import("./protocol.js").Call} */
        const call = { type: "call", id, hubId: this.#peer.hubId, method, name, args, requestId };
        checkCall(this.#peer, call);
        try {
            return await this.#request(id, call);
        } catch (error) {
            // A caller can recover a generated mutation ID on a lost reply.
            if (requestId) throw Object.assign(new Error(error.message), { requestId });
            throw error;
        }
    }

    /** @param {string} id @param {Frame} frame */
    #deliver(id, frame) {
        const view = this.#watches.get(id);
        if (!view) return;
        const runId = frame.cursor?.runId;
        const active = frame.type === "reset" ? frame.live : frame.update.type !== "ended";
        if (view.delegate === undefined) {
            if (runId && active) this.#runs.set(view.name, runId);
            else this.#runs.delete(view.name);
        }
        try {
            view.listener(frame.type === "reset" ? { type: "snapshot", live: frame.live } : frame.update);
            view.cursor = frame.cursor;
        } catch (error) {
            view.cursor = null;
            console.warn("a remote observer failed", error);
        }
    }

    /** @param {string} id @param {Watch} view */
    #subscribe(id, view) {
        return view.delegate === undefined ? this.#call("watch", view.name, [view.cursor], undefined, id)
            : this.#call("watchDelegate", view.name, [view.delegate], undefined, id);
    }

    /** @param {Watch} view @param {Error} [error] */
    #resume(view, error) {
        try {
            view.resume?.(error);
        } catch (cause) {
            console.warn("a remote observer failed", cause);
        }
    }

    /** @param {string} id @param {Watch} view @param {Error} error */
    #unavailable(id, view, error) {
        if (!this.#watches.delete(id)) return;
        if (view.delegate === undefined) this.#runs.delete(view.name);
        if (view.resume) this.#resume(view, error);
        else console.warn("watch failed", error);
    }

    /** @param {string} name @param {(update: Observation) => void} listener @param {(error?: Error) => void} [resume] */
    watch(name, listener, resume) {
        return this.#watch({ name, listener, resume, cursor: null });
    }

    /** @param {Watch} view */
    #watch(view) {
        if (!this.#peer?.capabilities.includes("turns")) throw new Error("turns unavailable");
        const { name } = view;
        const id = crypto.randomUUID();
        this.#watches.set(id, view);
        const port = this.#port;
        this.#subscribe(id, view).catch((error) => {
            if (port === this.#port) this.#unavailable(id, view, error);
        });
        return () => {
            if (!this.#watches.delete(id) || !this.#peer) return;
            // The subscription and unwatch share an ID. The latter needs
            // no reply and must never overwrite a pending watch request.
            this.#port?.postMessage({ type: "call", id, hubId: this.#hubId, method: "unwatch", name, args: [] });
        };
    }

    /** A pull belongs to this connection only. No replay on reconnect.
     * @param {string} method @param {string} name @param {string[]} args
     * @param {(bytes: number) => void} [received] */
    async *#replicaBlocks(method, name, args, received) {
        const port = this.#port;
        const cursor = await this.#call(method, name, args);
        let complete = false;
        try {
            const parts = [];
            let length = 0;
            while (port === this.#port) {
                const page = await this.#call("replicaRead", "", [cursor]);
                if (page === null) {
                    complete = true;
                    if (length) throw new Error("Incomplete replica transfer");
                    return;
                }
                const { bytes, last } = page;
                if (!(bytes instanceof Uint8Array) || !bytes.length || typeof last !== "boolean") {
                    throw new Error("Invalid replica page");
                }
                parts.push(bytes);
                length += bytes.length;
                received?.(bytes.length);
                if (!last) continue;
                const block = new Uint8Array(length);
                let offset = 0;
                for (const part of parts) {
                    block.set(part, offset);
                    offset += part.length;
                }
                parts.length = 0;
                length = 0;
                yield block;
            }
            throw new Error("Hub disconnected");
        } finally {
            if (!complete && port === this.#port) {
                await this.#call("replicaCancel", "", [cursor]).catch(() => {});
            }
        }
    }

    /** Durable installation identity and committed top-level sessions.
     * @returns {Promise<import("./replica-source.js").ReplicaRoster>} */
    async replicaRoster() {
        for await (const bytes of this.#replicaBlocks("replicaRoster", "", [])) {
            return /** @type {import("./replica-source.js").ReplicaRoster} */ (cborCodec.decode(bytes));
        }
        throw new Error("Missing replica roster");
    }

    /** @param {string} name @param {string} head @param {string | null} [have]
     * @returns {AsyncGenerator<import("@agex-ts/kvgit").WireCommit>} */
    async *replicaCommits(name, head, have = null) {
        for await (const bytes of this.#replicaBlocks("replicaStart", name, [head, have ?? ""])) {
            yield* (await decodePack(bytes)).commits;
        }
    }

    /**
     * What `head` holds that `have` doesn't: a header, then the values.
     * `received` counts bytes on the wire, for progress within a value.
     * @param {string} name @param {string} head @param {string | null} [have]
     * @param {(bytes: number) => void} [received]
     * @returns {AsyncGenerator<import("./replica-state.js").ReplicaBlock>}
     */
    async *replicaChanges(name, head, have = null, received) {
        try {
            for await (const bytes of this.#replicaBlocks("replicaChanges", name, [head, have ?? ""], received)) {
                yield /** @type {import("./replica-state.js").ReplicaBlock} */ (cborCodec.decode(bytes));
            }
        } catch (error) {
            if (/unknown Hub operation/.test(errorText(error))) throw new Error("Update the Hub to download sessions.");
            throw error;
        }
    }

    /** @returns {ReturnType<Hub["listSessions"]>} */
    listSessions() { return this.#call("listSessions", ""); }
    /** @param {string} name @returns {ReturnType<Hub["openSession"]>} */
    openSession(name) { return this.#call("openSession", name); }
    /** @param {string} name @returns {ReturnType<Hub["getRuns"]>} */
    getRuns(name) { return this.#call("getRuns", name); }

    /** @param {string} name @returns {Promise<ModelOptions>} */
    modelOptions(name) { return this.#call("modelOptions", name); }
    /** What `provider` lists, as the Hub last asked. @param {string} provider
     *  @returns {Promise<import("../model-catalog.js").CatalogModel[]>} */
    modelList(provider) { return this.#call("modelList", "", [provider]); }
    /** @param {string} name @param {string} spec @param {string} revision
     * @param {string} [requestId] @returns {Promise<ModelOptions>} */
    chooseModel(name, spec, revision, requestId = crypto.randomUUID()) {
        return this.#call("chooseModel", name, [spec, revision], requestId);
    }

    /** @param {string} name @param {string} prompt @param {string} [requestId]
     * @returns {Promise<import("./contract.js").SendResult & {requestId?: string}>} */
    async send(name, prompt, requestId = crypto.randomUUID()) {
        if (!this.#peer) return sendFailure("not-sent", "Hub disconnected");
        try {
            return await this.#call("send", name, [prompt], requestId);
        } catch (error) {
            return { ...sendFailure("error", error), requestId };
        }
    }

    /** @param {string} name @param {string} runId @param {string} [id]
     * @returns {Promise<import("./contract.js").SendResult>} */
    resume(name, runId, id = crypto.randomUUID()) { return this.#call("resume", name, [runId], id); }
    /** @param {string} name @param {string} runId @param {string} [id] @returns {Promise<void>} */
    abandon(name, runId, id = crypto.randomUUID()) { return this.#call("abandon", name, [runId], id); }

    /** @param {string} name @param {string} [runId] @param {string} [requestId] @returns {ReturnType<Hub["stop"]>} */
    async stop(name, runId = this.#runs.get(name), requestId = crypto.randomUUID()) {
        if (!runId) throw new Error("no observed turn");
        return this.#call("stop", name, [runId], requestId);
    }
    /** @param {string} name @returns {ReturnType<Workspace["head"]>} */
    head(name) { return this.#call("head", name); }
    /** @param {string} name @returns {ReturnType<Workspace["files"]>} */
    files(name) { return this.#call("files", name); }
    /** @param {string} name @param {string} path @returns {ReturnType<Workspace["readFile"]>} */
    readFile(name, path) { return this.#call("readFile", name, [path]); }
    /** Add files under the session's uploads/, all at once when the last
     * part is there. Their paths.
     * @param {string} name @param {readonly { name: string, bytes: Uint8Array }[]} files @param {string} [id]
     * @returns {ReturnType<Workspace["importFiles"]>} */
    async importFiles(name, files, id = crypto.randomUUID()) {
        const port = this.#port;
        for (const part of uploadParts(files)) {
            await this.#call("uploadPart", name, [id, part]);
            // What was sent went with that connection.
            if (port !== this.#port) throw new Error("Hub disconnected");
        }
        return this.#call("importFiles", name, [id, files.map((file) => ({ name: file.name, size: file.bytes.length }))], id);
    }
    /** @param {string} name @param {string} path @param {string} [id] @returns {ReturnType<Workspace["removeFile"]>} */
    removeFile(name, path, id = crypto.randomUUID()) { return this.#call("removeFile", name, [path], id); }
    /** @param {string} name @returns {Promise<import("./port-host.js").ContextReport>} */
    context(name) { return this.#call("context", name); }
    /** @param {string} name @param {string} title @param {string} head @param {string} [id] @returns {ReturnType<Workspace["fork"]>} */
    fork(name, title, head, id = crypto.randomUUID()) { return this.#call("fork", name, [title, head], id); }
    /** @param {string} name @param {string} runId @param {string} head @param {string} [id] @returns {ReturnType<Workspace["undo"]>} */
    undo(name, runId, head, id = crypto.randomUUID()) { return this.#call("undo", name, [runId, head], id); }
    /** Take back the undo that left the session at `head`.
     * @param {string} name @param {string} head @param {string} [id] @returns {Promise<string>} */
    redo(name, head, id = crypto.randomUUID()) { return this.#call("redo", name, [head], id); }

    /** A new, empty session's name. @param {string} [id] @returns {ReturnType<Manage["createSession"]>} */
    createSession(id = crypto.randomUUID()) { return this.#call("createSession", "", [], id); }
    /** @param {string} name @param {string} title @param {string} [id] @returns {ReturnType<Manage["renameSession"]>} */
    renameSession(name, title, id = crypto.randomUUID()) { return this.#call("renameSession", name, [title], id); }
    /** With its history, as it is now, or only its files. The fork's name.
     * @param {string} name @param {"full" | "compact" | "fresh"} inherit @param {string} [id] @returns {ReturnType<Manage["forkSession"]>} */
    forkSession(name, inherit, id = crypto.randomUUID()) { return this.#call("forkSession", name, [inherit], id); }
    /** @returns {ReturnType<Manage["trash"]>} */
    trash() { return this.#call("trash", ""); }
    /** @param {string} name @param {string} [id] @returns {ReturnType<Manage["trashSession"]>} */
    trashSession(name, id = crypto.randomUUID()) { return this.#call("trashSession", name, [], id); }
    /** @param {string} name @param {string} [id] @returns {ReturnType<Manage["restoreSession"]>} */
    restoreSession(name, id = crypto.randomUUID()) { return this.#call("restoreSession", name, [], id); }
    /** For good, on every device: the ones the person was shown.
     * @param {string[]} names @param {string} [id] @returns {ReturnType<Manage["emptyTrash"]>} */
    emptyTrash(names, id = crypto.randomUUID()) { return this.#call("emptyTrash", "", [names], id); }

    /**
     * A port for a session's app: its calls to the Hub, or with a
     * database's ID, the exchange with this device's copy of it. It
     * closes with the connection.
     * @param {string} name @param {string} [databaseId] @returns {Promise<MessagePort>}
     */
    appPort(name, databaseId = "") { return this.#open("appPort", name, databaseId); }

    /** @param {string} method @param {string} name @param {string} arg */
    async #open(method, name, arg) {
        const id = crypto.randomUUID();
        const channels = this.#channels;
        if (!this.#peer || !channels) throw new Error("Hub disconnected");
        // Before the reply, which the Hub's first message may follow at once.
        const port = channels.open(id);
        try {
            await this.#call(method, name, [arg], undefined, id);
            return port;
        } catch (error) {
            channels.drop(id);
            throw error;
        }
    }

    /** What goes on beside session `name`'s turn.
     * @param {string} name @returns {ReturnType<Activity["activity"]>} */
    activity(name) { return this.#call("activity", name); }
    /** Take back a message the agent hasn't read: whether it still could.
     * @param {string} name @param {string} note @param {string} [id] @returns {ReturnType<Activity["withdraw"]>} */
    withdraw(name, note, id = crypto.randomUUID()) { return this.#call("withdraw", name, [note], id); }
    /** Stop a call running on in the background.
     * @param {string} name @param {string} row @param {string} [id] @returns {ReturnType<Activity["stopCall"]>} */
    stopCall(name, row, id = crypto.randomUUID()) { return this.#call("stopCall", name, [row], id); }
    /** @param {string} name @param {string} child @param {string} path @returns {ReturnType<Activity["delegateFile"]>} */
    delegateFile(name, child, path) { return this.#call("delegateFile", name, [child, path]); }

    /** Session `name`'s delegates, to read and follow as sessions are.
     * @param {string} name @returns {Pick<Hub, "getRuns" | "watch" | "send" | "stop">} */
    delegatesOf(name) {
        const refuse = () => { throw new Error("A delegate takes no messages."); };
        return {
            getRuns: (child) => this.#call("delegateRuns", name, [child]),
            watch: (delegate, listener, resume) => this.#watch({ name, delegate, listener, resume, cursor: null }),
            send: async () => refuse(),
            stop: async () => refuse(),
        };
    }

    /** The owner's keys on the Hub, and what may use each. @returns {ReturnType<Config["keys"]>} */
    keys() { return this.#call("keys", ""); }
    /** @param {string} key @param {string} [id] @returns {ReturnType<Config["removeKey"]>} */
    removeKey(key, id = crypto.randomUUID()) { return this.#call("removeKey", "", [key], id); }
    /** @param {string} name @param {"agent" | "app"} who @param {string} secret @param {string} [id] @returns {ReturnType<Config["revokeKey"]>} */
    revokeKey(name, who, secret, id = crypto.randomUUID()) { return this.#call("revokeKey", name, [who, secret], id); }
    /** Answer question `question` for a key with one.
     * @param {string} name @param {string} question @param {import("../key-fields.js").KeyPick} pick @returns {ReturnType<Config["giveKey"]>} */
    giveKey(name, question, pick) { return this.#call("giveKey", name, [question, pick]); }
    /** @param {string} name @returns {ReturnType<Config["variables"]>} */
    variables(name) { return this.#call("variables", name); }
    /** @param {string} name @param {Record<string, string | null>} changes @param {string} [id] @returns {ReturnType<Config["setVariables"]>} */
    setVariables(name, changes, id = crypto.randomUUID()) { return this.#call("setVariables", name, [changes], id); }

    /** The services voice calls can be made on. @returns {ReturnType<Calls["services"]>} */
    callServices() { return this.#call("callServices", ""); }
    /** @returns {ReturnType<Calls["phonicVoices"]>} */
    phonicVoices() { return this.#call("phonicVoices", ""); }
    /** @param {string} setup @returns {ReturnType<Calls["nuanceToken"]>} */
    nuanceToken(setup) { return this.#call("nuanceToken", "", [setup]); }
    /** Start a GPT-Live call on this device's WebRTC offer.
     * @param {string} model @param {string} voice @param {string} offer @returns {ReturnType<Calls["liveAnswer"]>} */
    liveAnswer(model, voice, offer) { return this.#call("liveAnswer", "", [model, voice, offer]); }
    /** A token to start one voice call on Phonic with. @returns {ReturnType<Calls["token"]>} */
    callToken() { return this.#call("callToken", ""); }
    /** A port that stays open while this device is on a call about session
     * `name` with `voice`. What the agent asks of the call comes over it.
     * @param {string} name @param {string} voice @returns {Promise<MessagePort>} */
    callPort(name, voice) { return this.#open("callPort", name, voice); }
    /** @param {string} name @returns {ReturnType<Calls["recap"]>} */
    recap(name) { return this.#call("recap", name); }
    /** @param {string} name @param {import("../persona-call.svelte.js").CallRecord} record @param {string} [id] @returns {ReturnType<Calls["record"]>} */
    recordCall(name, record, id = crypto.randomUUID()) { return this.#call("recordCall", name, [record], id); }

    /** @param {string} name @returns {ReturnType<Controls["approvals"]>} */
    approvals(name) { return this.#call("approvals", name); }
    /** @param {string} name @param {string} key @param {boolean} allowed @param {string} [id] @returns {ReturnType<Controls["answer"]>} */
    answer(name, key, allowed, id = crypto.randomUUID()) { return this.#call("answer", name, [key, allowed], id); }
    /** @param {string} name @returns {Promise<ScheduleReport>} */
    schedules(name) { return this.#call("schedules", name); }
    /** Hub-wide switch on a trusted connection with the background capability.
     * @param {string} name @param {boolean} paused @param {string} [id] @returns {Promise<null>} */
    pauseBackground(name, paused, id = crypto.randomUUID()) {
        return this.#call("pauseBackground", name, [paused], id);
    }
    /** @param {string} name @param {string} job @param {string} revision @param {"pause" | "resume" | "run"} action @param {string} [id] @returns {ReturnType<Controls["controlSchedule"]>} */
    controlSchedule(name, job, revision, action, id = crypto.randomUUID()) {
        return this.#call("controlSchedule", name, [job, revision, action], id);
    }
}

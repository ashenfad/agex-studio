import { cborCodec } from "@agex-ts/kvgit";
import { decodePack } from "@agex-ts/kvgit/github";
import { errorText } from "../errors.js";
import { sendFailure } from "./contract.js";
import { portChannels } from "./port-channels.js";
import { LATER, VERSION, checkCall, negotiate, operations } from "./protocol.js";
import { uploadParts } from "./uploads.js";

/** @typedef {import("./journal.js").Frame} Frame */
/** @typedef {import("./contract.js").Observation} Observation */
/** @typedef {{name: string, listener: (update: Observation) => void, resume?: (error?: Error) => void, cursor: import("./journal.js").Cursor | null, delegate?: string}} Watch
 *  `delegate`: one of the session's, watched in its place. */
/** @typedef {import("./contract.js").Hub} Hub */
/** @typedef {import("./port-host.js").Services} Services */
/** @typedef {typeof operations} Operations */
/** @typedef {{
 *   providers: {id: string, label: string, models: string[]}[],
 *   folding?: ReturnType<typeof import("../folding.js").folding>,
 *   defaultModel: string, current: string, inherited?: boolean, revision: string, available: boolean
 * }} ModelOptions */

/** @typedef {ReturnType<typeof import("./schedule-view.js").scheduleView>} ScheduleView */
/** @typedef {Omit<ScheduleView, "schedules"> & {
 *   globalPaused?: boolean,
 *   budget?: {left: number, capacity: number, nextAt: number | null},
 *   schedules: (ScheduleView["schedules"][number] & {held?: boolean})[]
 * }} ScheduleReport */

/** An operation's service, as its method takes and answers.
 *  @template {keyof Operations} M
 *  @typedef {Operations[M]["service"] extends infer S extends keyof Services ? M extends keyof Services[S] ? Services[S][M] : never : never} Method */
/** Those the ports leave to the service.
 *  @typedef {{ [M in keyof Operations]: Operations[M] extends { own: true } ? never : M }[keyof Operations]} Plain */
/** @template {any[]} A @typedef {A extends [...infer Rest, any] ? Rest : never} ButLast */
/** The same call from here. One that changes something can be given the ID
 *  of its request, to ask again without doing it twice.
 *  @template {keyof Operations} M
 *  @typedef {Method<M> extends (...given: infer A) => infer R ? Operations[M] extends { tracked: true }
 *      ? (...given: [...ButLast<A>, requestId?: string]) => Promise<Awaited<R>>
 *      : Operations[M] extends { changes: true } ? (...given: [...A, requestId?: string]) => Promise<Awaited<R>>
 *      : (...given: A) => Promise<Awaited<R>> : never} Asked */
/** @typedef {{ [M in Plain]: Asked<M> }} PlainOperations */

/** A method for each plain operation in `protocol.js`: what its service
 *  takes, asked over the port. */
const Asking = /** @type {abstract new () => PlainOperations} */ (/** @type {unknown} */ (class {}));
for (const [method, operation] of Object.entries(operations)) {
    const { about, takes, changes, own } = /** @type {import("./protocol.js").Operation} */ (operation);
    if (own) continue;
    /** @this {RemoteHub} @param {any[]} given */
    Asking.prototype[method] = function (...given) {
        const name = about === "hub" ? "" : given.shift();
        const requestId = changes && (given[takes.length] ?? crypto.randomUUID());
        return this.ask(method, name, given.slice(0, takes.length), requestId || undefined);
    };
}

/**
 * A Spoke-side Hub on a trusted, ordered MessagePort. Only subscriptions
 * resume automatically. Keep the request ID with the original intent
 * across page reloads if an explicit retry must survive a closed tab.
 * @implements {Hub}
 */
export class RemoteHub extends Asking {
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
    /** @type {(() => void) | undefined} */
    #news;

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
            if (data.type === "news") return this.#news?.();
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
        this.#port = this.#peer = this.#news = undefined;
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

    /** One operation, as `protocol.js` has it.
     *  @param {string} method @param {string} name @param {any[]} [args]
     *  @param {string} [requestId] @param {string} [id] @returns {Promise<any>} */
    async ask(method, name, args = [], requestId, id = crypto.randomUUID()) {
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
        return view.delegate === undefined ? this.ask("watch", view.name, [view.cursor], undefined, id)
            : this.ask("watchDelegate", view.name, [view.delegate], undefined, id);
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
        const cursor = await this.ask(method, name, args);
        let complete = false;
        try {
            const parts = [];
            let length = 0;
            while (port === this.#port) {
                const page = await this.ask("replicaRead", "", [cursor]);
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
                await this.ask("replicaCancel", "", [cursor]).catch(() => {});
            }
        }
    }

    /** Hear when what the roster lists has changed, on this connection.
     *  @param {() => void} listener */
    async listen(listener) {
        this.#news = listener;
        await this.ask("listen", "");
    }

    /** Durable installation identity and committed top-level sessions.
     * @returns {Promise<import("./replica-source.js").LiveRoster>} */
    async replicaRoster() {
        for await (const bytes of this.#replicaBlocks("replicaRoster", "", [])) {
            return /** @type {import("./replica-source.js").LiveRoster} */ (cborCodec.decode(bytes));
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

    /** @param {string} name @returns {ReturnType<Hub["openSession"]>} */
    openSession(name) { return this.ask("openSession", name); }

    /** @param {string} name @param {string} prompt @param {string} [requestId]
     * @returns {Promise<import("./contract.js").SendResult & {requestId?: string}>} */
    async send(name, prompt, requestId = crypto.randomUUID()) {
        if (!this.#peer) return sendFailure("not-sent", "Hub disconnected");
        try {
            return await this.ask("send", name, [prompt], requestId);
        } catch (error) {
            return { ...sendFailure("error", error), requestId };
        }
    }

    /** @param {string} name @param {string} [runId] @param {string} [requestId] @returns {ReturnType<Hub["stop"]>} */
    async stop(name, runId = this.#runs.get(name), requestId = crypto.randomUUID()) {
        if (!runId) throw new Error("no observed turn");
        return this.ask("stop", name, [runId], requestId);
    }

    /** Add files under the session's uploads/, all at once when the last
     * part is there. Their paths.
     * @param {string} name @param {readonly { name: string, bytes: Uint8Array }[]} files @param {string} [id]
     * @returns {Promise<string[]>} */
    async importFiles(name, files, id = crypto.randomUUID()) {
        const port = this.#port;
        for (const part of uploadParts(files)) {
            await this.ask("uploadPart", name, [id, part]);
            // What was sent went with that connection.
            if (port !== this.#port) throw new Error("Hub disconnected");
        }
        return this.ask("importFiles", name, [id, files.map((file) => ({ name: file.name, size: file.bytes.length }))], id);
    }

    /**
     * A port for a session's app: its calls to the Hub, or with a
     * database's ID, the exchange with this device's copy of it. It
     * closes with the connection.
     * @param {string} name @param {string} [databaseId] @returns {Promise<MessagePort>}
     */
    appPort(name, databaseId = "") { return this.#open("appPort", name, [databaseId]); }

    /** A port that stays open while this device shows session `name`'s app.
     * What the agent does in it comes over it (`live-port.js`).
     * @param {string} name @returns {Promise<MessagePort>} */
    livePort(name) { return this.#open("livePort", name, []); }

    /** @param {string} method @param {string} name @param {string[]} args */
    async #open(method, name, args) {
        const id = crypto.randomUUID();
        const channels = this.#channels;
        if (!this.#peer || !channels) throw new Error("Hub disconnected");
        // Before the reply, which the Hub's first message may follow at once.
        const port = channels.open(id);
        try {
            await this.ask(method, name, args, undefined, id);
            return port;
        } catch (error) {
            channels.drop(id);
            throw error;
        }
    }

    /** Session `name`'s delegates, to read and follow as sessions are.
     * @param {string} name @returns {Pick<Hub, "getRuns" | "watch" | "send" | "stop">} */
    delegatesOf(name) {
        const refuse = () => { throw new Error("A delegate takes no messages."); };
        return {
            getRuns: (child) => this.delegateRuns(name, child),
            watch: (delegate, listener, resume) => this.#watch({ name, delegate, listener, resume, cursor: null }),
            send: async () => refuse(),
            stop: async () => refuse(),
        };
    }

    /** A port that stays open while this device is on a call about session
     * `name` with `voice`. What the agent asks of the call comes over it.
     * @param {string} name @param {string} voice @returns {Promise<MessagePort>} */
    callPort(name, voice) { return this.#open("callPort", name, [voice]); }

    /** A port to see and use the Hub's own browser over. `device` names this
     * page, which keeps the tabs it took over if the connection drops.
     * @param {string} device @returns {Promise<MessagePort>} */
    browserPort(device) { return this.#open("browserPort", "", [device]); }
}

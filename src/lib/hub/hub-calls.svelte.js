import { untrack } from "svelte";
import { KEY_NAMES, SERVICES } from "../call-services.js";
import { errorText } from "../errors.js";
import { layout } from "../layout.svelte.js";
import { LIVE_VOICE, LiveError, liveModelOf, liveOn } from "../live-channel.js";
import { MinterError } from "../minter-client.js";
import { lastWords } from "../notify.js";
import { MARKER, NO_CALL, liveCall } from "../persona-bridge.js";
import { personaCall } from "../persona-call.svelte.js";
import { nuanceOn } from "../nuance-service.js";
import { PhonicError, phonicOn } from "../phonic-service.js";
import { getSettings } from "../settings.js";
import { showView } from "../view-tool.js";

/**
 * @typedef {import("./remote.js").RemoteHub} RemoteHub
 * @typedef {import("./contract.js").Observation} Observation
 * @typedef {import("./contract.js").LiveTurn} LiveTurn
 * @typedef {import("./contract.js").StoredRun} StoredRun
 * @typedef {import("../persona-bridge.js").TurnHappening} TurnHappening
 * @typedef {import("../persona-call.svelte.js").CallSession} CallSession
 * @typedef {import("../asks.svelte.js").Ask} Ask
 */

/** How often the Hub is asked what waits on the person. */
const ASKS_MS = 750;
/** How long what the person said waits for the connection to come back. */
const SAY_MS = 60_000;
/** The same for a token. Phonic holds a dropped call for 30 seconds. */
const TOKEN_MS = 20_000;

/**
 * A service the Hub starts calls on: `setups`, Nuance Live's personas.
 * @typedef {{ id: string, label: string, setups: { name: string, description: string }[] }} HubService
 */

/** @param {{ id: string, setups?: HubService["setups"] }[]} offered @returns {HubService[]} */
function known(offered) {
    return offered.flatMap(({ id, setups = [] }) => {
        const service = SERVICES.find((s) => s.id === id);
        return service ? [{ id, label: service.label, setups }] : [];
    });
}

/** @param {LiveTurn | null} live */
function runIdOf(live) {
    const start = live?.events.find((event) => event.kind === "RunStarted");
    return start?.kind === "RunStarted" ? start.runId : null;
}

/** @param {StoredRun} run @param {string} role */
function textsOf(run, role) {
    return run.messages.filter((message) => message.role === role).flatMap((message) => message.parts)
        .map((part) => (part.kind === "text" ? part.text : part.kind === "tool_result" ? String(part.content) : ""));
}

/**
 * Voice calls about a Hub's sessions: what `personaCall` needs of them.
 * The call runs between this device and its service, and the Hub starts it.
 * What the person asks for goes to the Hub as a message, its turns are
 * followed whichever session shows, and while the call runs a port stays
 * open for what the agent asks of it.
 */
export class HubCalls {
    #hub;
    #call;
    /** This call's sessions. The bridge knows one by its identity.
     *  @type {Map<string, CalledSession>} */
    #sessions = new Map();
    /** Told when the connection changes. @type {Set<() => void>} */
    #waiting = new Set();
    /** Where each session's turns reach this call. @type {Set<MessagePort>} */
    #lines = new Set();
    /** @type {Record<string, Ask>} */
    #asking = {};
    /** @type {Set<(session: string, ask: Ask) => void>} */
    #listeners = new Set();
    /** The last question the voice was told of. */
    #told = "";
    /** What the Hub can call with, the default first, once it has said.
     *  @type {HubService[] | null} */
    services = $state.raw(null);

    /** @param {import("./hub-sessions.svelte.js").HubSessions} hub */
    constructor(hub, call = personaCall) {
        this.#hub = hub;
        this.#call = call;
    }

    /** Why a call can't start now, or empty. */
    get why() {
        const { remote } = this.#hub.sync;
        if (!remote) return "Reconnect to the Hub to start a call.";
        if (!remote.capabilities.includes("calls")) return `Restart ${this.#hub.name} on the latest version to call from here.`;
        if (this.services === null) return "Asking the Hub what it can call with…";
        return this.services.length > 0 ? "" : `To call from here, put ${Object.values(KEY_NAMES).join(", ").replace(/, (?=[^,]*$)/, " or ")} in the Hub’s .env and restart it.`;
    }

    /** The service the settings choose, or the Hub's first. Undefined when
     *  it has none. @param {import("../settings.js").Settings} settings */
    serviceOf(settings) {
        return this.services?.find(({ id }) => id === settings.callService) ?? this.services?.[0];
    }

    /** @type {import("../persona-call.svelte.js").CallDeps} */
    get deps() {
        return {
            open: () => {
                this.#sessions = new Map();
                this.#told = "";
                return this.#open(getSettings());
            },
            find: async (name) => this.session(name),
            brief: async (name) => {
                const remote = await this.#connection(0);
                await remote.openSession(name);
                return remote.recap(name);
            },
            working: async (name) => {
                const { remote } = this.#hub.sync;
                // A connection that stays away must not keep a quiet call open.
                if (!remote) return false;
                if (this.#sessions.get(name)?.running) return true;
                return remote.capabilities.includes("activity")
                    && (await remote.activity(name)).delegates.some((job) => job.status === "running");
            },
            asks: {
                asking: this.#asking,
                listen: (fn) => {
                    this.#listeners.add(fn);
                    return () => this.#listeners.delete(fn);
                },
            },
            // Sites are allowed on screen here: the Hub can't take one back.
            sites: async () => ({ open: () => undefined, answer() {}, vault: { revokeSites() {} } }),
            approvals: () => false,
        };
    }

    /** A channel for one call. @param {import("../settings.js").Settings} settings */
    #open(settings) {
        const id = this.serviceOf(settings)?.id;
        if (id === "gpt-live") return liveOn(settings, { begin: (offer, signal) => this.#answerTo(settings, offer, signal) });
        if (id === "nuance") return nuanceOn(async () => {
            try {
                return await (await this.#connection(TOKEN_MS)).nuanceToken(settings.callSetup);
            } catch (error) {
                throw new MinterError(errorText(error));
            }
        });
        return phonicOn(settings, () => this.token());
    }

    /** OpenAI's answer to this device's offer, which the Hub sends on. Never
     *  sent twice: each starts a call.
     *  @param {import("../settings.js").Settings} settings @param {string} offer @param {AbortSignal} signal @returns {Promise<string>} */
    async #answerTo(settings, offer, signal) {
        const gone = Promise.withResolvers();
        const stop = () => gone.reject(signal.reason);
        signal.addEventListener("abort", stop, { once: true });
        try {
            const remote = await Promise.race([this.#connection(TOKEN_MS), gone.promise]);
            return await Promise.race([remote.liveAnswer(liveModelOf(settings), settings.liveVoice || LIVE_VOICE, offer), gone.promise]);
        } catch (error) {
            throw error instanceof LiveError ? error : new LiveError(errorText(error));
        } finally {
            signal.removeEventListener("abort", stop);
        }
    }

    /** A token to start or resume a call on Phonic with. */
    async token() {
        try {
            return await (await this.#connection(TOKEN_MS)).callToken();
        } catch (error) {
            throw new PhonicError(errorText(error));
        }
    }

    /** The voices Phonic has for the Hub's account. */
    async phonicVoices() {
        return (await this.#connection(0)).phonicVoices();
    }

    /** Whether the Hub can start calls as `settings` have them, in words for
     *  the person. @param {{ service: string, model: string, voice: string, setup: string }} settings
     *  @returns {Promise<{ ok: boolean, text: string }>} */
    async check({ service, model, voice, setup }) {
        try {
            const remote = await this.#connection(0);
            if (service === "gpt-live") return await remote.liveCheck(model, voice);
            if (service === "nuance") {
                // A token would count against the hour's calls.
                const ok = this.services?.some(({ setups }) => setups.some(({ name }) => name === setup)) === true;
                return { ok, text: ok ? "The Hub has a Nuance key, which the first call tries." : `The Hub has no persona named ${setup}.` };
            }
            await remote.callToken();
            return { ok: true, text: "The Hub answers, and Phonic takes its key." };
        } catch (error) {
            return { ok: false, text: errorText(error) };
        }
    }

    /** Session `name`, while a copy of it is here. @param {string} name @returns {CallSession | null} */
    session(name) {
        const found = this.#sessions.get(name);
        if (found) return found;
        const { sessions } = this.#hub;
        if (!sessions.some((s) => s.name === name)) return null;
        const session = new CalledSession(name, {
            title: () => this.#hub.sessions.find((s) => s.name === name)?.title ?? "",
            remote: () => this.#hub.sync.remote,
            steadily: (act, patience) => this.#steadily(act, patience),
            runs: async (fresh) => {
                if (fresh) await this.#hub.sync.bring(name);
                return await this.#hub.sync.library?.runs(name) ?? [];
            },
        });
        this.#sessions.set(name, session);
        return session;
    }

    /** Keep up with the call and the connection. Call from a component. */
    follow() {
        const call = this.#call;
        const { sync } = this.#hub;
        const active = $derived(call.active && call.phase !== "ending");
        const name = $derived(active ? call.session : null);
        const voice = $derived(call.name);
        $effect(() => {
            if (sync.remote) untrack(() => this.#connected());
        });
        $effect(() => {
            if (!sync.remote || !active) return;
            return () => {
                for (const port of this.#lines) port.postMessage({ type: "disconnect" });
                this.#lines.clear();
            };
        });
        $effect(() => {
            const { remote } = sync;
            if (!remote?.capabilities.includes("calls") || name === null) return;
            const [session, by] = [name, voice];
            return untrack(() => this.#answer(remote, session, by));
        });
        $effect(() => {
            const { remote } = sync;
            if (!remote?.capabilities.includes("approvals") || name === null) return;
            const session = name;
            return untrack(() => this.#listen(remote, session));
        });
    }

    #connected() {
        for (const look of [...this.#waiting]) look();
        for (const session of this.#sessions.values()) session.rejoin();
        const { remote } = this.#hub.sync;
        if (!remote?.capabilities.includes("voices")) return void (this.services = known([{ id: "phonic" }]));
        remote.callServices().then(known, (error) => {
            console.warn("What the Hub can call with isn't known:", error);
            return known([{ id: "phonic" }]);
        }).then((services) => {
            if (this.#hub.sync.remote === remote) this.services = services;
        });
    }

    /** The connection, once there is one. @param {number} patience @returns {Promise<RemoteHub>} */
    #connection(patience) {
        const now = () => {
            const { remote } = this.#hub.sync;
            // One just lost has none left, before the page knows.
            return remote?.capabilities.length ? remote : null;
        };
        const remote = now();
        if (remote) return Promise.resolve(remote);
        return new Promise((resolve, reject) => {
            /** @type {ReturnType<typeof setTimeout> | undefined} */
            let timer;
            const look = () => {
                const found = now();
                if (!found) return;
                clearTimeout(timer);
                this.#waiting.delete(look);
                resolve(found);
            };
            this.#waiting.add(look);
            if (patience === Infinity) return;
            timer = setTimeout(() => {
                this.#waiting.delete(look);
                reject(new Error("The Hub isn’t connected."));
            }, patience);
        });
    }

    /** `act` on the connection, and again on the next should it drop
     *  meanwhile. Only for what the Hub does once however often asked.
     *  @template T @param {(remote: RemoteHub) => Promise<T>} act @param {number} patience */
    async #steadily(act, patience) {
        for (;;) {
            const remote = await this.#connection(patience);
            try {
                return await act(remote);
            } catch (error) {
                if (remote === this.#hub.sync.remote && remote.capabilities.length) throw error;
            }
        }
    }

    /** Do what the agent of `name` asks of the call, for as long as the
     *  call is about it, and for a turn begun by then.
     *  @param {RemoteHub} remote @param {string} name @param {string} voice */
    #answer(remote, name, voice) {
        let here = true;
        /** @type {MessagePort | undefined} */
        let port;
        void (async () => {
            await remote.openSession(name);
            const opened = await remote.callPort(name, voice);
            if (!here) return opened.postMessage({ type: "disconnect" });
            port = opened;
            this.#lines.add(opened);
            opened.onmessage = async ({ data }) => {
                if (data?.closed) return void this.#lines.delete(opened);
                if (typeof data?.id === "string") opened.postMessage({ id: data.id, ...await this.#asked(name, data) });
            };
        })().catch((error) => console.warn(`${name}: the call's port failed:`, error));
        return () => {
            here = false;
            port?.postMessage({ left: true });
        };
    }

    /** @param {string} name @param {any} asked @returns {Promise<{ text: string, isError: boolean }>} */
    async #asked(name, { type, text, show, hasApp }) {
        const session = this.#sessions.get(name);
        if (type === "say") {
            const said = session && typeof text === "string"
                && await session.inOrder(() => liveCall.bridge?.speak(session, text));
            return { text: said || NO_CALL, isError: false };
        }
        if (type === "view") return showView(name, show, hasApp === true, { layout, onScreen: async () => this.#hub.current?.name ?? null });
        return { text: "This device can't do that.", isError: true };
    }

    /** Tell the call what the agent of `name` asks on screen.
     *  @param {RemoteHub} remote @param {string} name */
    #listen(remote, name) {
        let stopped = false;
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let timer;
        const poll = async () => {
            try {
                const [question] = await remote.approvals(name);
                if (stopped) return;
                if (!question) delete this.#asking[name];
                else {
                    /** @type {Ask} */
                    const ask = { ...question, kind: question.hostOnly ? "host" : question.kind, answer() {} };
                    this.#asking[name] = ask;
                    if (this.#told !== question.id) {
                        this.#told = question.id;
                        for (const fn of this.#listeners) fn(name, ask);
                    }
                }
            } catch {
                // The next asks again, or the connection says it's gone.
            }
            if (!stopped) timer = setTimeout(poll, ASKS_MS);
        };
        void poll();
        return () => {
            stopped = true;
            clearTimeout(timer);
            delete this.#asking[name];
        };
    }
}

/**
 * @typedef {object} CalledDeps
 * @property {() => string} title
 * @property {() => RemoteHub | null} remote
 * @property {<T>(act: (remote: RemoteHub) => Promise<T>, patience: number) => Promise<T>} steadily
 * @property {(fresh: boolean) => Promise<readonly StoredRun[]>} runs  the copy's, brought up to date first when `fresh`
 */

/**
 * A session of the Hub's as a call has it. What its turns did while the
 * connection was away is told when it's back, from the session's record.
 *
 * @implements {CallSession}
 */
class CalledSession {
    name;
    #deps;
    /** @type {Set<(happening: TurnHappening) => void>} */
    #watchers = new Set();
    /** @type {RemoteHub | null} */
    #remote = null;
    /** @type {Promise<void>} */
    #joined = Promise.resolve();
    #leave = () => {};
    /** What came over the connection, told in order. */
    #work = Promise.resolve();
    /** The last turn known of: undefined before the first look.
     *  @type {string | null | undefined} */
    #last;
    /** The turn running. @type {{ runId: string | null, delivered: number } | null} */
    #turn = null;

    /** @param {string} name @param {CalledDeps} deps */
    constructor(name, deps) {
        this.name = name;
        this.#deps = deps;
    }

    get title() { return this.#deps.title(); }
    get running() { return this.#turn !== null; }

    /** @param {string} text */
    async say(text) {
        const id = crypto.randomUUID();
        await this.#deps.steadily(async (remote) => {
            // Followed first, so the turn it starts is seen from its start.
            await this.#join(remote);
            const result = await remote.send(this.name, text, id);
            if (result.type === "not-sent" || result.type === "error") throw new Error(result.message);
        }, SAY_MS);
    }

    /** @param {import("../persona-call.svelte.js").CallRecord} record */
    async recordCall(record) {
        const id = crypto.randomUUID();
        await this.#deps.steadily(async (remote) => {
            await remote.openSession(this.name);
            await remote.recordCall(this.name, record, id);
        }, Infinity);
    }

    /** @param {(happening: TurnHappening) => void} watcher */
    watchTurns(watcher) {
        this.#watchers.add(watcher);
        this.rejoin();
        return () => {
            this.#watchers.delete(watcher);
            if (this.#watchers.size > 0) return;
            this.#leave();
            this.#leave = () => {};
            this.#remote = null;
        };
    }

    /** Follow it on the connection there is now. */
    rejoin() {
        const remote = this.#deps.remote();
        if (!remote || this.#watchers.size === 0) return;
        this.#join(remote).catch((error) => console.warn(`${this.name}: following it for the call failed:`, error));
    }

    /** @param {RemoteHub} remote */
    #join(remote) {
        if (this.#remote === remote) return this.#joined;
        this.#leave();
        this.#leave = () => {};
        this.#remote = remote;
        return this.#joined = (async () => {
            try {
                await remote.openSession(this.name);
                if (this.#remote !== remote) return;
                /** Turns that began on this connection, some perhaps still
                 *  to be told. @type {Set<string>} */
                const seen = new Set();
                this.#leave = remote.watch(this.name, (update) => {
                    if (update.type === "event" && update.event.kind === "RunStarted") seen.add(update.event.runId);
                    this.#work = this.#work.then(() => (this.#remote === remote ? this.#take(remote, update, seen) : undefined))
                        .catch((error) => console.warn(`${this.name}: telling the call failed:`, error));
                });
            } catch (error) {
                // Asked for again, it tries again.
                if (this.#remote === remote) this.#remote = null;
                throw error;
            }
        })();
    }

    /** `act` once all that came before it is told: a turn's words said
     *  ahead of its start would be forgotten at it. Undefined when the
     *  connection went meanwhile, which leaves the turn to the record.
     *  @template T @param {() => T} act @returns {Promise<T | undefined>} */
    async inOrder(act) {
        const remote = this.#remote;
        await this.#joined.catch(() => {});
        const done = this.#work.then(() => (this.#remote === remote ? act() : undefined));
        this.#work = done.then(() => {}, () => {});
        return done;
    }

    /** @param {TurnHappening} happening */
    #tell(happening) {
        for (const watcher of [...this.#watchers]) watcher(happening);
    }

    /** Messages the agent got during a turn, or that opened one of its own.
     *  @param {string[]} texts */
    #deliver(texts) {
        const notes = texts.map((text) => ({ id: "", kind: /** @type {const} */ ("mechanism"), label: "", text, call: null, answer: null }));
        if (notes.length > 0) this.#tell({ type: "event", event: { kind: "Delivered", notes } });
    }

    /** @param {RemoteHub} remote @param {Observation} update @param {ReadonlySet<string>} seen */
    async #take(remote, update, seen) {
        if (update.type === "snapshot") {
            if (this.#last !== undefined) return this.#catchUp(remote, update.live, seen);
            // A turn running already is told when it ends.
            const runs = await this.#deps.runs(false);
            this.#last = runIdOf(update.live) ?? runs.at(-1)?.runId ?? null;
            this.#turn = update.live && { runId: runIdOf(update.live), delivered: deliveries(update.live).length };
            return;
        }
        if (update.type === "started") {
            this.#turn = { runId: null, delivered: 0 };
            this.#tell({ type: "started", prompt: update.prompt });
        } else if (update.type === "ended") {
            this.#turn = null;
            this.#tell({ type: "ended", status: update.status, reply: update.reply, error: update.error });
        } else {
            const { event, prompt } = update;
            if (event.kind === "RunStarted") {
                this.#last = event.runId;
                if (this.#turn) this.#turn.runId = event.runId;
            }
            if (event.kind === "Delivered" && this.#turn) this.#turn.delivered++;
            if (prompt) this.#deliver([prompt]);
            this.#tell({ type: "event", event });
        }
    }

    /** What happened while the connection was away, then the turn running
     *  now. The record may hold turns `seen` meanwhile, which what came of
     *  them tells. @param {RemoteHub} remote @param {LiveTurn | null} live
     *  @param {ReadonlySet<string>} seen */
    async #catchUp(remote, live, seen) {
        const runs = await this.#deps.runs(true);
        // Gone again: the next connection looks from where this one did.
        if (this.#remote !== remote) return;
        const liveId = runIdOf(live);
        const before = this.#turn;
        const same = before?.runId != null && before.runId === liveId;
        if (before?.runId != null && !same && !seen.has(before.runId)) this.#finish(runs.find((run) => run.runId === before.runId));
        const at = runs.findIndex((run) => run.runId === this.#last);
        // One that an undo took away says nothing of what followed.
        const since = at >= 0 || this.#last === null ? runs.slice(at + 1) : [];
        for (const run of since) {
            if (run.runId === liveId || seen.has(run.runId)) continue;
            this.#tell({ type: "started", prompt: textsOf(run, "user").join("\n") });
            this.#finish(run);
        }
        this.#last = liveId ?? runs.findLast((run) => !seen.has(run.runId))?.runId ?? this.#last;
        const delivered = live ? deliveries(live) : [];
        this.#turn = live && { runId: liveId, delivered: delivered.length };
        if (!live) return;
        if (!same) this.#tell({ type: "started", prompt: live.prompt });
        for (const event of delivered.slice(same ? before.delivered : 0)) this.#tell({ type: "event", event });
    }

    /** A turn that ended unseen. @param {StoredRun | undefined} run */
    #finish(run) {
        if (!run) return this.#tell({ type: "ended", status: "cancelled", reply: "", error: null });
        this.#deliver(textsOf(run, "tool").filter((text) => text.includes(MARKER)));
        this.#tell({ type: "ended", status: run.status ?? "interrupted", reply: lastWords(run), error: null });
    }
}

/** @param {LiveTurn} live */
function deliveries(live) {
    return live.events.filter((event) => event.kind === "Delivered");
}

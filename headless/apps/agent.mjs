// An app's agent calls (`agex.task`, `agex.model`), run on the model of
// its session. The person at the app is asked before an app from
// elsewhere spends it, and when one calls so often it may be a loop.
import { Agent, aiSdk, isLanguageModel } from "agex-ts";
import { CODE_TIMEOUT } from "../../src/lib/abilities.js";
import { AppModelError, TASK_STEPS, TASK_TOKENS, checkModelCall, checkSpec, modelSettings, taskOf } from "../../src/lib/app-agent-core.js";
import { RATE, overRate } from "../../src/lib/app-meter.js";
import { Questions } from "../../src/lib/questions.js";
import { metaOf } from "../../src/lib/store.js";

const STOPPED = "The person stopped this app's agent calls. They can let it go on from the app's preview.";
const ON_PLAN = "Apps' agents don't run on a ChatGPT plan: it pays for the studio's own agent only. Choose another model for this session.";

/** Why a test's call is refused, with nobody looking at it to ask. */
const UNSEEN = "This app came from elsewhere, so the person has to allow its agent calls first, in the app's preview.";
const BUSY = "This app made so many agent calls inside a minute that they pause until the person says to go on, and a test has nobody to ask. Make fewer.";

/** @typedef {import("agex-ts").AgentOptions["model"]} Model */
/** @typedef {import("../../src/lib/hub/app-port.js").AppQuestion} AppQuestion */
/** @typedef {AppQuestion & { answer: (yes: boolean) => void }} OpenQuestion */
/** What a session's app may do, and when its calls of the last minute began.
 * @typedef {{ allowed: boolean, stopped: boolean, tasks: number[], models: number[] }} AppState */
/** `prompt` false: a test's, which asks nobody.
 * @typedef {{ signal: AbortSignal, prompt?: boolean }} CallOptions */

export class HubAppAgent {
    #store;
    #worker;
    #modelFor;
    #modelOf;
    #now;
    /** What each session's app may do, until the Hub restarts. @type {Map<string, AppState>} */
    #apps = new Map();
    /** @type {Set<{ name: string, listener: (question: AppQuestion | null) => void }>} */
    #watchers = new Set();
    /** Told of here as they open and close. */
    #asking = new Proxy(/** @type {Record<string, OpenQuestion>} */ ({}), {
        set: (table, /** @type {string} */ name, question) => {
            table[name] = question;
            this.#tell(name);
            return true;
        },
        deleteProperty: (table, /** @type {string} */ name) => {
            delete table[name];
            this.#tell(name);
            return true;
        },
    });
    #questions = new Questions(this.#asking);

    /** @param {{
     *    store: import("@agex-ts/world").Store,
     *    worker: import("@agex-ts/world").CodeSettings["worker"],
     *    modelFor: (name: string, session: string) => Model,
     *    modelOf: (name: string) => string,
     *    now?: () => number,
     *  }} options  `modelOf`: how the session's model is chosen, `provider:model` */
    constructor({ store, worker, modelFor, modelOf, now = Date.now }) {
        this.#store = store;
        this.#worker = worker;
        this.#modelFor = modelFor;
        this.#modelOf = modelOf;
        this.#now = now;
    }

    /** @param {string} name @returns {AppState} */
    #app(name) {
        let app = this.#apps.get(name);
        if (!app) this.#apps.set(name, app = { allowed: false, stopped: false, tasks: [], models: [] });
        return app;
    }

    /** @param {string} name */
    #tell(name) {
        for (const watcher of this.#watchers) if (watcher.name === name) watcher.listener(this.question(name));
    }

    /** What the person at session `name`'s app is asked.
     *  @param {string} name @returns {AppQuestion | null} */
    question(name) {
        const open = this.#asking[name];
        if (open) return { kind: open.kind, calls: open.calls, model: open.model };
        return this.#apps.get(name)?.stopped ? { kind: "stopped", calls: 0, model: false } : null;
    }

    /** @param {string} name @param {(question: AppQuestion | null) => void} listener */
    watch(name, listener) {
        const watcher = { name, listener };
        this.#watchers.add(watcher);
        listener(this.question(name));
        return () => this.#watchers.delete(watcher);
    }

    /** Their answer: go on, counting afresh, or stop.
     *  @param {string} name @param {boolean} yes */
    answer(name, yes) {
        const app = this.#app(name);
        app.stopped = !yes;
        if (yes) {
            app.allowed = true;
            app.tasks = [];
            app.models = [];
        }
        const open = this.#asking[name];
        if (open) open.answer(yes);
        else this.#tell(name);
    }

    /** @param {string} name */
    forget(name) {
        this.#asking[name]?.answer(false);
        this.#apps.delete(name);
    }

    /** @param {string} name */
    async #fromElsewhere(name) {
        const view = await this.#store.resolve(name);
        try { return (await metaOf(view)).source !== undefined; }
        finally { await view.close(); }
    }

    /** Hold a call until it may go. Counted as it goes, so calls that
     *  start together can't all pass on one count.
     *  @param {string} name @param {boolean} model @param {AbortSignal} signal @param {boolean} prompt */
    async #admit(name, model, signal, prompt) {
        if (this.#modelOf(name).startsWith("chatgpt:")) throw new Error(ON_PLAN);
        const app = this.#app(name);
        const ask = async (/** @type {"allow" | "pause"} */ kind, /** @type {number} */ calls) => {
            if (!prompt) throw new Error(kind === "allow" ? UNSEEN : BUSY);
            if (!await this.#questions.wait(name, { kind, calls, model }, signal)) throw new Error(STOPPED);
        };
        if (app.stopped) throw new Error(STOPPED);
        if (!app.allowed) {
            if (await this.#fromElsewhere(name)) await ask("allow", 0);
            app.allowed = true;
        }
        signal.throwIfAborted();
        const kind = model ? "models" : "tasks";
        const now = this.#now();
        app[kind] = app[kind].filter(at => now - at < RATE.windowMs);
        if (overRate(app[kind], now, model ? RATE.modelCalls : RATE.calls)) await ask("pause", app[kind].length);
        app[kind].push(this.#now());
    }

    /** @param {string} name @param {{ spec?: unknown, inputs?: unknown } | undefined} call @param {CallOptions} options */
    async task(name, { spec, inputs } = {}, { signal, prompt = true }) {
        const task = checkSpec(spec);
        if (inputs === null || typeof inputs !== "object" || Array.isArray(inputs)) {
            throw new Error(`agex.task ${task.name}: call it with an object of its inputs`);
        }
        await this.#admit(name, false, signal, prompt);
        const agent = new Agent({
            model: this.#modelFor(name, `${name}:app`), settings: { maxTokens: TASK_TOKENS }, maxSteps: TASK_STEPS,
            // A world of its own. Nothing of the session is in it.
            profile: { code: { worker: this.#worker, timeout: CODE_TIMEOUT } },
        });
        return agent.task(taskOf(task))(/** @type {Record<string, object>} */ (inputs), { signal });
    }

    /** @param {string} name @param {any} call  checked here @param {CallOptions & { onEvent: (event: import("agex-ts").ProviderEvent) => void }} options */
    async model(name, call, { signal, onEvent, prompt = true }) {
        const { messages, tools, settings } = checkModelCall(call ?? {});
        await this.#admit(name, true, signal, prompt);
        const base = this.#modelFor(name, `${name}:app`);
        const provider = isLanguageModel(base) ? aiSdk(base) : base;
        try {
            for await (const event of provider.stream(messages, tools, modelSettings(settings, undefined), { signal })) onEvent(event);
        } catch (error) {
            throw new AppModelError(error, provider);
        }
    }
}

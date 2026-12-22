import { NO_CALL } from "../src/lib/persona-bridge.js";
import { sayTool } from "../src/lib/persona-say.js";
import { viewToolOver } from "../src/lib/view-words.js";
import { createHandler } from "../minter/handler.js";
import { createPhonicHandler } from "../minter/phonic.js";
import { loadSetups, localUserId } from "../minter/setups.mjs";
import { EMPTY_OFFER, LiveError, sessionConfig, startSession } from "../src/lib/live-channel.js";

/** How long a device may take to do what the agent asked of the call. */
const ANSWER_MS = 10_000;
const SILENT = "The person's device didn't answer in time, so it may not have been done. The person reads your reply on screen.";

/** How long OpenAI may take to answer an offer. The device waits longer. */
const START_MS = 15_000;
/** The minters answer requests, which here never leave the process. */
const MINT = "http://hub.invalid";

/** A service's own word for a refusal, when it is a plain one. Its message
 *  could quote the key. @param {unknown} code */
const plain = code => typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? `, ${code}` : "";

/** Why a minter gave no token. */
function refusal(service, variable, body) {
    return {
        no_key: `This Hub has no ${service} key. Set ${variable} in its .env and restart it.`,
        setup: `This Hub has no such persona for ${service}.`,
        too_many: `Too many calls started in the last minute. Try again in ${body.retry_after_seconds}s.`,
        timeout: `${service} didn’t answer the Hub in time. Try again.`,
        unreachable: `The Hub couldn’t reach ${service}.`,
        no_voices: `${service} answered the Hub without its voices.`,
        refused: `${service} refused the Hub’s key (${body.status}${plain(body.nuance?.code ?? body.nuance?.error?.code)}).`,
    }[body.error] ?? `${service} answered the Hub without a token.`;
}

/**
 * Voice calls about this Hub's sessions. The call itself, its microphone and
 * its voice, is between the owner's device and the service. The Hub starts
 * it on the account's key, which stays here: Phonic and Nuance Live take a
 * short-lived token the Hub mints, and GPT-Live, which has none, the
 * device's WebRTC offer, which the Hub sends on. While it runs the device
 * holds a port open here, over which a turn's `say` and `view` reach it.
 * The port goes with the device's connection, and the call's tools with it.
 */
export class HubCalls {
    #phonic;
    #nuance;
    #openaiKey;
    #fetch;
    /** The services there is a key for, the default first. */
    #services;
    /** The call about each session: a later device's takes an earlier one's place. */
    #lines = new Map();
    #answerMs;

    constructor({ phonicKey, openaiKey, nuanceKey, setups, fetch = globalThis.fetch, answerMs = ANSWER_MS } = {}) {
        this.#answerMs = answerMs;
        // A redirect must never forward the key.
        this.#fetch = (url, init) => fetch(url, { ...init, redirect: "error" });
        const [phonic, nuance] = [phonicKey?.trim(), nuanceKey?.trim()];
        this.#openaiKey = openaiKey?.trim();
        this.#phonic = createPhonicHandler({ apiKey: phonic, fetch: this.#fetch });
        const personas = nuance ? setups ?? loadSetups() : {};
        this.#nuance = createHandler({ apiKey: nuance, setups: personas, endUserId: localUserId(), hosts: [new URL(MINT).host], fetch: this.#fetch });
        this.#services = [
            ...phonic ? [{ id: "phonic" }] : [],
            ...this.#openaiKey ? [{ id: "gpt-live" }] : [],
            ...nuance ? [{ id: "nuance", setups: Object.entries(personas).map(([name, { description = "" }]) => ({ name, description })) }] : [],
        ];
    }

    /** What a device starts a call with. */
    get starts() {
        return {
            services: async () => this.#services,
            token: () => this.token(),
            phonicVoices: () => this.phonicVoices(),
            nuanceToken: setup => this.nuanceToken(setup),
            liveAnswer: (model, voice, offer) => this.liveAnswer(model, voice, offer),
            liveCheck: (model, voice) => this.liveCheck(model, voice),
        };
    }

    /** A refusal keeps its status, never its body. */
    async #askPhonic(method, path) {
        const response = await this.#phonic(new Request(MINT + path, { method }));
        const body = await response.json();
        if (!response.ok) throw new Error(refusal("Phonic", "PHONIC_API_KEY", body));
        return body;
    }

    /** A Phonic token for one call. */
    async token() {
        return (await this.#askPhonic("POST", "/phonic/token")).token;
    }

    /** The voices Phonic has for this Hub's account, its own among them. */
    async phonicVoices() {
        return (await this.#askPhonic("GET", "/phonic/voices")).voices;
    }

    /** A Nuance Live token for one call with persona `setup`. */
    async nuanceToken(setup) {
        if (!this.#services.some(({ id }) => id === "nuance")) throw new Error(refusal("Nuance", "NUANCE_API_KEY", { error: "no_key" }));
        const response = await this.#nuance(new Request(MINT + "/token", {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ setup }),
        }));
        const body = await response.json();
        if (!response.ok) throw new Error(refusal("Nuance", "NUANCE_API_KEY", body));
        return body.token;
    }

    /** Starts a GPT-Live call on the device's WebRTC offer: OpenAI's answer to it. */
    async liveAnswer(model, voice, offer) {
        if (!this.#openaiKey) throw new Error(refusal("OpenAI", "OPENAI_API_KEY", { error: "no_key" }));
        const waiting = new AbortController();
        const timer = setTimeout(() => waiting.abort(new LiveError(refusal("OpenAI", "", { error: "timeout" }))), START_MS);
        try {
            return (await startSession(this.#openaiKey, sessionConfig({ model, voice }), offer, this.#fetch, waiting.signal)).answer;
        } catch (error) {
            if (waiting.signal.aborted) throw error;
            const { status, code } = error;
            if (status === undefined) throw new Error(error.message.replace("The studio", "The Hub"));
            const why = status === 401 ? "refused the Hub’s key" : status === 403 ? "doesn’t let the Hub’s key use GPT-Live"
                : status === 429 ? "turned the call away: too many at once, or the account is out of credit" : "refused the call";
            throw Object.assign(new Error(`OpenAI ${why} (${status}${plain(code)}).`), { code });
        } finally {
            clearTimeout(timer);
        }
    }

    /** Whether the key can start a GPT-Live call. The empty offer starts none. */
    async liveCheck(model, voice) {
        try {
            await this.liveAnswer(model, voice, EMPTY_OFFER);
        } catch (error) {
            // The key and model passed. Only the offer was refused.
            if (error.code !== "invalid_offer") return { ok: false, text: error.message };
        }
        return { ok: true, text: `OpenAI takes the Hub’s key, for ${model}.` };
    }

    /** A device's call about session `name`, until its port closes. */
    join(port, name, voice) {
        const waiting = new Map();
        const line = { voice, ask: null, left: false };
        const leave = () => {
            if (this.#lines.get(name) === line) this.#lines.delete(name);
            for (const resolve of waiting.values()) resolve(null);
            waiting.clear();
            port.onmessage = null;
            port.close();
        };
        line.ask = (asked) => {
            const id = crypto.randomUUID();
            const { promise, resolve } = Promise.withResolvers();
            const timer = setTimeout(resolve, this.#answerMs, { text: SILENT, isError: false });
            waiting.set(id, resolve);
            port.postMessage({ id, ...asked });
            return promise.finally(() => {
                clearTimeout(timer);
                waiting.delete(id);
            });
        };
        port.onmessage = ({ data }) => {
            if (data?.closed || data?.type === "disconnect") return leave();
            // Moved to another session: only a turn begun by now still reaches it.
            if (data?.left) line.left = true;
            if (typeof data?.text === "string") waiting.get(data.id)?.({ text: data.text, isError: data.isError === true });
        };
        port.addEventListener("close", leave, { once: true });
        this.#lines.set(name, line);
    }

    /** The voice on the call about session `name`, or null. */
    voice(name) {
        const line = this.#lines.get(name);
        return line && !line.left ? line.voice : null;
    }

    async #ask(name, asked) {
        return await this.#lines.get(name)?.ask(asked) ?? { text: NO_CALL, isError: false };
    }

    /** What a turn of the session gets while a call runs. */
    tools(name, ws) {
        const voice = this.voice(name);
        if (voice === null) return [];
        return [
            { ...sayTool({ name }, voice, async words => (await this.#ask(name, { type: "say", text: words })).text), summary: () => "say it on the call" },
            { ...viewToolOver(ws, (show, hasApp) => this.#ask(name, { type: "view", show, hasApp })), summary: () => "change the view" },
        ];
    }
}

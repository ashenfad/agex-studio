import { NO_CALL } from "../src/lib/persona-bridge.js";
import { sayTool } from "../src/lib/persona-say.js";
import { viewToolOver } from "../src/lib/view-words.js";
import { createPhonicHandler } from "../minter/phonic.js";

/** How long a device may take to do what the agent asked of the call. */
const ANSWER_MS = 10_000;
const SILENT = "The person's device didn't answer in time, so it may not have been done. The person reads your reply on screen.";

/**
 * Voice calls about this Hub's sessions. The call itself, its microphone and
 * its voice, is between the owner's device and the service. The Hub mints
 * it a short-lived token on the account's key, and while it runs the device
 * holds a port open here, over which a turn's `say` and `view` reach it.
 * The port goes with the device's connection, and the call's tools with it.
 */
export class HubCalls {
    #mint;
    /** The call about each session: a later device's takes an earlier one's place. */
    #lines = new Map();
    #answerMs;

    constructor({ phonicKey, fetch = globalThis.fetch, answerMs = ANSWER_MS } = {}) {
        this.#answerMs = answerMs;
        // A redirect must never forward the key.
        this.#mint = createPhonicHandler({ apiKey: phonicKey?.trim(), fetch: (url, init) => fetch(url, { ...init, redirect: "error" }) });
    }

    /** A token for one call. A refusal keeps its status, never its body. */
    async token() {
        const response = await this.#mint(new Request("http://hub.invalid/phonic/token", { method: "POST" }));
        const body = await response.json();
        if (response.ok) return body.token;
        throw new Error({
            no_key: "This Hub has no Phonic key. Set PHONIC_API_KEY in its .env and restart it.",
            too_many: `Too many calls started in the last minute. Try again in ${body.retry_after_seconds}s.`,
            timeout: "Phonic didn’t answer the Hub in time. Try again.",
            unreachable: "The Hub couldn’t reach Phonic.",
            refused: `Phonic refused the Hub’s key (${body.status}).`,
        }[body.error] ?? "Phonic answered the Hub without a token.");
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

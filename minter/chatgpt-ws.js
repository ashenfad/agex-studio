/**
 * The ChatGPT helper's WebSocket connections to OpenAI: one per studio
 * session, so a session's requests share a prompt cache.
 *
 * On a ChatGPT plan, OpenAI's Responses API caches prompts only within
 * one WebSocket connection (`wss://…/v1/responses`): never over HTTP,
 * and never across connections. An agent resends its whole history
 * every step, so without the connection every step is billed in full;
 * with it, each step reads the previous step's input from the cache.
 *
 * The page still talks HTTP to the helper and gets server-sent events
 * back: each request becomes a `response.create` on its session's
 * connection, and the connection's events are written back as SSE, in
 * the same shape OpenAI's HTTP stream has.
 */

import { planError, planEvent } from "./chatgpt.js";

/** OpenAI closes a connection at 60 minutes; one this old isn't started on. */
const MAX_AGE_MS = 55 * 60_000;
/** A connection idle this long is closed: its cache is cold by then anyway. */
const IDLE_MS = 30 * 60_000;
/** The most connections kept open at once; past it, the least recently used goes. */
const MAX_CONNECTIONS = 16;
/** The events that end a response. */
const TERMINAL = new Set(["response.completed", "response.failed", "response.incomplete", "error"]);

/**
 * A response begun on a connection: its events as SSE bytes, or the
 * refusal OpenAI sent before any of them.
 *
 * @typedef {{ status: 200, stream: ReadableStream<Uint8Array> } | { status: number, error: unknown }} Started
 */

/**
 * @typedef {object} Connection
 * @property {WebSocket} ws
 * @property {number} openedAt
 * @property {number} usedAt
 * @property {boolean} closed
 * @property {Promise<void>} free  settles when the response running on it ends
 * @property {((message: any) => void) | null} listener  the running response's
 */

/**
 * @param {object} options
 * @param {string} options.url  `wss://api.openai.com/v1/responses`
 * @param {typeof WebSocket} [options.WebSocket]  one that takes `{ headers }` as its second argument, as Node's does
 * @param {() => number} [options.now]
 * @param {(line: string) => void} [options.log]
 */
export function createSockets(options) {
    const { url, WebSocket: Socket = globalThis.WebSocket, now = Date.now, log = () => {} } = options;
    /** @type {Map<string, Connection>} */
    const open = new Map();
    /** Connections being opened: a second request for the session waits for the first's.
     *  @type {Map<string, Promise<Connection>>} */
    const opening = new Map();

    /** @param {string} key @param {Connection} connection */
    function drop(key, connection) {
        if (open.get(key) === connection) open.delete(key);
        if (!connection.closed) {
            connection.closed = true;
            connection.ws.close();
        }
    }

    /** Closes the connections too old or idle to keep, and the least recently used past the limit. */
    function sweep() {
        const at = now();
        for (const [key, connection] of open) {
            if (connection.closed || at - connection.openedAt > MAX_AGE_MS || at - connection.usedAt > IDLE_MS) drop(key, connection);
        }
        while (open.size >= MAX_CONNECTIONS) {
            const [key, connection] = [...open].reduce((a, b) => (a[1].usedAt <= b[1].usedAt ? a : b));
            drop(key, connection);
        }
    }

    /** @param {string} key @param {string} token @returns {Promise<Connection>} */
    async function connect(key, token) {
        // Node's WebSocket takes headers; a browser's never could
        const ws = new Socket(url, /** @type {any} */ ({ headers: { authorization: `Bearer ${token}` } }));
        /** @type {Connection} */
        const connection = { ws, openedAt: now(), usedAt: now(), closed: false, free: Promise.resolve(), listener: null };
        ws.addEventListener("message", (event) => {
            let message;
            try {
                message = JSON.parse(String(event.data));
            } catch {
                return;
            }
            connection.listener?.(message);
        });
        ws.addEventListener("close", (event) => {
            connection.closed = true;
            if (open.get(key) === connection) open.delete(key);
            connection.listener?.({ type: "__closed", code: event.code, reason: event.reason });
        });
        await new Promise((resolve, reject) => {
            ws.addEventListener("open", resolve, { once: true });
            ws.addEventListener("error", () => reject(new Error("the WebSocket to OpenAI didn't open")), { once: true });
        });
        log(`socket ${key}: opened`);
        return connection;
    }

    /**
     * Runs one Responses request on `key`'s connection, opening it first
     * if there is none, and after any response already running on it.
     * Throws when a connection can't be opened, for the caller to go
     * over HTTP instead.
     *
     * @param {string} key  the studio session's name
     * @param {string} token  the plan's access token, for a new connection
     * @param {Record<string, any>} body  a Responses request, as plan usage takes it
     * @param {AbortSignal} signal  the page's request: when it goes, so does the response
     * @returns {Promise<Started>}
     */
    async function run(key, token, body, signal) {
        sweep();
        let connection = open.get(key);
        if (connection === undefined) {
            let pending = opening.get(key);
            if (pending === undefined) {
                pending = connect(key, token).finally(() => opening.delete(key));
                opening.set(key, pending);
            }
            connection = await pending;
            if (!connection.closed && open.get(key) === undefined) open.set(key, connection);
        }
        const mine = connection;
        const before = mine.free;
        /** @type {() => void} */
        let release = () => {};
        mine.free = new Promise((resolve) => (release = resolve));
        await before;
        if (mine.closed) {
            release();
            // it closed while this waited: once more, on a new one
            return run(key, token, body, signal);
        }
        mine.usedAt = now();

        const { stream: _stream, background: _background, ...payload } = body;
        const encoder = new TextEncoder();
        return new Promise((resolve) => {
            /** @type {ReadableStreamDefaultController<Uint8Array>} */
            let controller;
            let started = false;
            let done = false;
            const stream = new ReadableStream({
                start(c) {
                    controller = c;
                },
                cancel() {
                    stop();
                },
            });
            const end = () => {
                if (done) return;
                done = true;
                mine.listener = null;
                signal.removeEventListener("abort", stop);
                mine.usedAt = now();
                release();
            };
            // the page went: closing the connection stops the response
            // (and its spending); the next request opens a cold one
            function stop() {
                if (done) return;
                log(`socket ${key}: the page went; closing it to stop the response`);
                end();
                drop(key, mine);
                try {
                    controller.close();
                } catch {
                    // closed already
                }
            }
            /** @param {any} message */
            const write = (message) => controller.enqueue(encoder.encode(`event: ${message.type}\ndata: ${JSON.stringify(message)}\n\n`));
            mine.listener = (message) => {
                if (message.type === "__closed") {
                    log(`socket ${key}: closed by OpenAI (${message.code} ${message.reason})`);
                    if (!started) resolve({ status: 502, error: { error: "socket_closed", detail: `OpenAI closed the connection (${message.code} ${message.reason})` } });
                    else {
                        write({ type: "error", error: { code: "stream_interrupted", message: "OpenAI closed the connection mid-response" } });
                        controller.close();
                    }
                    end();
                    return;
                }
                if (message.type === "error" && !started) {
                    // a refusal before the response began: an HTTP error, as over HTTP
                    log(`socket ${key}: refused: ${JSON.stringify(message).slice(0, 300)}`);
                    const refused = planError(typeof message.status === "number" ? message.status : 400, message.error ? { error: message.error } : message);
                    resolve({ status: refused.status, error: refused.body });
                    end();
                    return;
                }
                if (!started) {
                    started = true;
                    resolve({ status: 200, stream });
                }
                if (message.type === "response.completed") {
                    const usage = message.response?.usage;
                    const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
                    if (usage) log(`socket ${key}: input ${usage.input_tokens}, cached ${cached} (${Math.round((100 * cached) / Math.max(1, usage.input_tokens))}%), output ${usage.output_tokens}`);
                }
                write(planEvent(message));
                if (TERMINAL.has(message.type)) {
                    controller.close();
                    end();
                }
            };
            if (signal.aborted) {
                // gone before anything was sent: the connection stays as it was
                end();
                resolve({ status: 499, error: { error: "cancelled" } });
                return;
            }
            signal.addEventListener("abort", stop, { once: true });
            mine.ws.send(JSON.stringify({ type: "response.create", ...payload }));
        });
    }

    /** Closes every connection. */
    function close() {
        for (const [key, connection] of open) drop(key, connection);
    }

    return { run, close, get size() {
        return open.size;
    } };
}

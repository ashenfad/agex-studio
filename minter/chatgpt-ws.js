/**
 * The ChatGPT helper's WebSocket connections to OpenAI, by studio
 * session, so a session's requests share a prompt cache.
 *
 * On a ChatGPT plan, OpenAI's Responses API caches prompts only within
 * one WebSocket connection (`wss://…/v1/responses`): never over HTTP,
 * and never across connections. An agent resends its whole history
 * every step, so without the connection every step is billed in full;
 * with it, each step reads the previous step's input from the cache.
 *
 * The page still talks HTTP to the helper and gets server-sent events
 * back: each request becomes a `response.create` on one of its
 * session's connections, and that connection's events are written back
 * as SSE, in the same shape OpenAI's HTTP stream has.
 *
 * A connection runs one response at a time. A session's steps come one
 * after another, so they keep to its first connection, which holds
 * their prefix. Requests at once (the agent's tasks, many in parallel)
 * each get a connection of their own, up to a few per session.
 */

import { planError, planEvent, SocketUnavailable } from "./chatgpt.js";

/** OpenAI closes a connection at 60 minutes; one this old isn't started on. */
const MAX_AGE_MS = 55 * 60_000;
/** A connection idle this long is closed: its cache is cold by then anyway. */
const IDLE_MS = 30 * 60_000;
/** The most connections kept open at once; past it, the least recently used idle one goes. */
const MAX_CONNECTIONS = 16;
/** The most one session uses at once; more requests wait for one to come free. */
const PER_SESSION = 4;
/** How long a connection may take to open before the request goes over HTTP instead. */
const OPEN_MS = 15_000;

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
 * @property {boolean} busy  a response is running on it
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
    /** Each session's connections, its first (the one its steps keep to) first.
     *  @type {Map<string, Connection[]>} */
    const open = new Map();
    /** How many connections each session has being opened. @type {Map<string, number>} */
    const opening = new Map();
    /** Requests waiting for a session's connection to come free. @type {Map<string, (() => void)[]>} */
    const waiting = new Map();
    /** Advanced by `close()`: a connection opened, or a request admitted, under an
     *  earlier one belongs to a sign-in that has since changed. */
    let generation = 0;
    /** Connections being opened, every session's: they count toward `MAX_CONNECTIONS` too. */
    let openingTotal = 0;

    /** @param {string} key @param {Connection} connection */
    function forget(key, connection) {
        const pool = (open.get(key) ?? []).filter((c) => c !== connection);
        if (pool.length > 0) open.set(key, pool);
        else open.delete(key);
        wake(key);
    }

    /** @param {string} key @param {Connection} connection */
    function drop(key, connection) {
        forget(key, connection);
        if (!connection.closed) {
            connection.closed = true;
            connection.ws.close();
        }
    }

    /** Lets the next request waiting on `key` look again. @param {string} key */
    function wake(key) {
        waiting.get(key)?.shift()?.();
    }

    /** Closes the idle connections too old or idle to keep, and the least
     *  recently used idle ones past the limit. */
    function sweep() {
        const at = now();
        for (const [key, pool] of open) {
            for (const connection of pool) {
                if (connection.closed || (!connection.busy && (at - connection.openedAt > MAX_AGE_MS || at - connection.usedAt > IDLE_MS))) drop(key, connection);
            }
        }
        for (;;) {
            const all = [...open].flatMap(([key, pool]) => pool.map((connection) => /** @type {const} */ ([key, connection])));
            const idle = all.filter(([, c]) => !c.busy);
            if (all.length + openingTotal < MAX_CONNECTIONS || idle.length === 0) break;
            const [key, connection] = idle.reduce((a, b) => (a[1].usedAt <= b[1].usedAt ? a : b));
            drop(key, connection);
        }
    }

    /** @param {string} key @param {string} token @returns {Promise<Connection>} */
    async function connect(key, token) {
        // Node's WebSocket takes headers; a browser's never could
        let ws;
        try {
            ws = new Socket(url, /** @type {any} */ ({ headers: { authorization: `Bearer ${token}` } }));
        } catch {
            throw new SocketUnavailable("the WebSocket to OpenAI couldn't be created");
        }
        /** @type {Connection} */
        const connection = { ws, openedAt: now(), usedAt: now(), closed: false, busy: false, listener: null };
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
            forget(key, connection);
            connection.listener?.({ type: "__closed", code: event.code, reason: event.reason });
        });
        try {
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new SocketUnavailable(`the WebSocket to OpenAI didn't open in ${OPEN_MS / 1000}s`)), OPEN_MS);
                ws.addEventListener("open", () => (clearTimeout(timer), resolve(undefined)), { once: true });
                ws.addEventListener("error", () => (clearTimeout(timer), reject(new SocketUnavailable("the WebSocket to OpenAI didn't open"))), { once: true });
            });
        } catch (e) {
            connection.closed = true;
            ws.close();
            throw e;
        }
        log(`socket ${key}: opened`);
        return connection;
    }

    /**
     * A connection of `key`'s to run on, marked busy: its first idle one,
     * a new one while it has fewer than `PER_SESSION`, or else the first
     * to come free. Null when the page goes while it waits. Throws
     * `SocketUnavailable` only if a connection could not be obtained.
     * A change of sign-in cancels a queued request.
     *
     * @param {string} key @param {string} token @param {AbortSignal} signal
     * @returns {Promise<Connection | null>}
     */
    async function acquire(key, token, signal) {
        const admitted = generation;
        for (;;) {
            if (signal.aborted || generation !== admitted) return null;
            sweep();
            const pool = open.get(key) ?? [];
            const idle = pool.find((c) => !c.busy && !c.closed);
            if (idle !== undefined) {
                idle.busy = true;
                return idle;
            }
            const count = pool.length + (opening.get(key) ?? 0);
            if (count < PER_SESSION) {
                // every session's connections, opening ones included, within the cap; past it, over HTTP
                if ([...open.values()].reduce((n, p) => n + p.length, 0) + openingTotal >= MAX_CONNECTIONS) {
                    throw new SocketUnavailable(`${MAX_CONNECTIONS} connections to OpenAI are open already`);
                }
                opening.set(key, (opening.get(key) ?? 0) + 1);
                openingTotal += 1;
                const settle = () => {
                    openingTotal -= 1;
                    const left = (opening.get(key) ?? 1) - 1;
                    if (left > 0) opening.set(key, left);
                    else opening.delete(key);
                };
                // it joins the pool busy, for this request, unless the sign-in changed meanwhile
                const opened = connect(key, token).then(
                    (connection) => {
                        settle();
                        if (generation !== admitted) {
                            connection.closed = true;
                            connection.ws.close();
                        } else if (!connection.closed) {
                            connection.busy = true;
                            open.set(key, [...(open.get(key) ?? []), connection]);
                        }
                        return connection;
                    },
                    (e) => {
                        settle();
                        // a slot came free without a connection: a waiting request tries for one itself
                        wake(key);
                        throw e;
                    },
                );
                /** @type {Promise<null>} */
                const gone = new Promise((resolve) => {
                    if (signal.aborted) resolve(null);
                    else signal.addEventListener("abort", () => resolve(null), { once: true });
                });
                const connection = await Promise.race([opened, gone]);
                if (connection === null) {
                    // the page went mid-handshake: a connection that opens anyway is the next request's
                    opened.then((c) => {
                        c.busy = false;
                        wake(key);
                    }, () => {});
                    return null;
                }
                if (generation !== admitted) return null;
                if (connection.closed) continue;
                return connection;
            }
            await new Promise((resolve) => {
                const done = () => {
                    signal.removeEventListener("abort", gone);
                    resolve(undefined);
                };
                const gone = () => {
                    waiting.set(key, (waiting.get(key) ?? []).filter((w) => w !== done));
                    resolve(undefined);
                };
                waiting.set(key, [...(waiting.get(key) ?? []), done]);
                signal.addEventListener("abort", gone, { once: true });
            });
        }
    }

    /**
     * Runs one Responses request on one of `key`'s connections (`acquire`).
     * Throws `SocketUnavailable` when there is none to be had, for the
     * caller to go over HTTP instead.
     *
     * @param {string} key  the studio session's name
     * @param {string} token  the plan's access token, for a new connection
     * @param {Record<string, any>} body  a Responses request, as plan usage takes it
     * @param {AbortSignal} signal  the page's request: when it goes, so does the response
     * @returns {Promise<Started>}
     */
    async function run(key, token, body, signal) {
        const mine = await acquire(key, token, signal);
        if (mine === null) return { status: 499, error: { error: "cancelled" } };
        const release = () => {
            mine.busy = false;
            wake(key);
        };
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
                // gone before the response began: nobody reads the stream, so the run ends here
                if (!started) resolve({ status: 499, error: { error: "cancelled" } });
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
                    log(`socket ${key}: closed by OpenAI (${message.code})`);
                    // response.create has already been sent. A 5xx could
                    // make the caller submit it a second time.
                    if (!started) resolve({ status: 400, error: { error: { code: "stream_interrupted", type: "invalid_request_error", param: null,
                        message: "ChatGPT closed the connection before replying. Check the conversation before sending again." } } });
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
            try {
                mine.ws.send(JSON.stringify({ type: "response.create", ...payload }));
            } catch (error) {
                end();
                drop(key, mine);
                throw error;
            }
        });
    }

    /** Closes every connection. */
    function close() {
        // connections still opening, and requests still waiting, see it too
        generation += 1;
        for (const [key, pool] of [...open]) for (const connection of pool) drop(key, connection);
        const waiters = [...waiting.values()].flat();
        waiting.clear();
        for (const wakeOne of waiters) wakeOne();
    }

    return {
        run,
        close,
        /** How many connections are open, every session's. */
        get size() {
            return [...open.values()].reduce((n, pool) => n + pool.length, 0);
        },
    };
}

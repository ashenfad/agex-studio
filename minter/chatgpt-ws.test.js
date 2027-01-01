import { describe, expect, it, vi } from "vitest";
import { SocketUnavailable } from "./chatgpt.js";
import { createSockets } from "./chatgpt-ws.js";

const URL = "wss://api.openai.com/v1/responses";

/**
 * Fake WebSockets, each answering a `response.create` as `reply` says,
 * and every one made, in order.
 *
 * @param {(request: any, socket: any) => void} [reply]
 * @param {{ failOpen?: boolean, holdOpen?: boolean }} [options]
 */
function fakeSockets(reply = completeWith("ok"), options = {}) {
    /** @type {any[]} */
    const made = [];
    class FakeSocket extends EventTarget {
        /** @param {string} url @param {any} init */
        constructor(url, init) {
            super();
            this.url = url;
            this.init = init;
            /** @type {any[]} */
            this.sent = [];
            this.closed = false;
            made.push(this);
            // held: the handshake finishes when the test says (`finishOpen`)
            if (!options.holdOpen) queueMicrotask(() => this.dispatchEvent(new Event(options.failOpen ? "error" : "open")));
        }
        finishOpen() {
            this.dispatchEvent(new Event("open"));
        }
        /** @param {string} data */
        send(data) {
            const request = JSON.parse(data);
            this.sent.push(request);
            queueMicrotask(() => reply(request, this));
        }
        close(code = 1000, reason = "") {
            if (this.closed) return;
            this.closed = true;
            queueMicrotask(() => this.dispatchEvent(Object.assign(new Event("close"), { code, reason })));
        }
        /** @param {any} message */
        emit(message) {
            if (!this.closed) this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(message) }));
        }
    }
    return { WebSocket: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (FakeSocket)), made };
}

/** A reply streaming `text` and completing. @param {string} text */
function completeWith(text) {
    return (/** @type {any} */ _request, /** @type {any} */ socket) => {
        socket.emit({ type: "response.created", response: { id: "resp_1" } });
        socket.emit({ type: "response.output_text.delta", delta: text });
        socket.emit({ type: "response.completed", response: { id: "resp_1", usage: { input_tokens: 100, output_tokens: 2, input_tokens_details: { cached_tokens: 80 } } } });
    };
}

/** The `data:` events of an SSE stream. @param {ReadableStream<Uint8Array>} stream */
async function events(stream) {
    const text = await new Response(stream).text();
    return text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
}

const BODY = { model: "gpt-x", store: false, stream: true, input: [{ role: "user", content: "hi" }] };

describe("the helper's WebSockets", () => {
    it("opens a session's connection with the plan's token, and relays its events as SSE", async () => {
        const { WebSocket, made } = fakeSockets();
        const sockets = createSockets({ url: URL, WebSocket });
        const started = await sockets.run("s1", "at_1", BODY, new AbortController().signal);
        if (!("stream" in started)) throw new Error("no stream");
        expect((await events(started.stream)).map((e) => e.type)).toEqual(["response.created", "response.output_text.delta", "response.completed"]);
        expect(made).toHaveLength(1);
        expect(made[0].url).toBe(URL);
        expect(made[0].init).toEqual({ headers: { authorization: "Bearer at_1" } });
        // a WebSocket request has no transport fields
        expect(made[0].sent).toEqual([{ type: "response.create", model: "gpt-x", store: false, input: [{ role: "user", content: "hi" }] }]);
    });

    it("keeps one connection per session", async () => {
        const { WebSocket, made } = fakeSockets();
        const sockets = createSockets({ url: URL, WebSocket });
        for (const key of ["s1", "s1", "s2", "s1"]) {
            const started = await sockets.run(key, "at_1", BODY, new AbortController().signal);
            if ("stream" in started) await events(started.stream);
        }
        expect(made).toHaveLength(2);
        expect(made[0].sent).toHaveLength(3);
        expect(made[1].sent).toHaveLength(1);
        expect(sockets.size).toBe(2);
    });

    it("runs a session's requests at once on connections of their own, and its steps on its first", async () => {
        /** @type {any[]} */
        const pending = [];
        const { WebSocket, made } = fakeSockets((_request, socket) => pending.push(socket));
        const sockets = createSockets({ url: URL, WebSocket });
        const first = sockets.run("s1", "at", BODY, new AbortController().signal);
        const second = sockets.run("s1", "at", { ...BODY, model: "second" }, new AbortController().signal);
        await new Promise((resolve) => setTimeout(resolve, 10));
        // at once: one each, both under way
        expect(made).toHaveLength(2);
        expect(made.map((socket) => socket.sent.map((/** @type {any} */ r) => r.model))).toEqual([["gpt-x"], ["second"]]);
        for (const socket of [...pending]) completeWith("done")(null, socket);
        for (const started of await Promise.all([first, second])) if ("stream" in started) await events(started.stream);
        // one after another: back on the first, which holds the session's prefix
        const running = sockets.run("s1", "at", { ...BODY, model: "third" }, new AbortController().signal);
        await new Promise((resolve) => setTimeout(resolve, 10));
        completeWith("done")(null, pending.at(-1));
        const third = await running;
        if ("stream" in third) await events(third.stream);
        expect(made[0].sent.map((/** @type {any} */ r) => r.model)).toEqual(["gpt-x", "third"]);
        expect(made).toHaveLength(2);
    });

    it("opens at most four connections for a session, the rest waiting for one to come free", async () => {
        /** @type {any[]} */
        const pending = [];
        const { WebSocket, made } = fakeSockets((_request, socket) => pending.push(socket));
        const sockets = createSockets({ url: URL, WebSocket });
        const runs = [1, 2, 3, 4, 5].map((n) => sockets.run("s1", "at", { ...BODY, model: `m${n}` }, new AbortController().signal));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(made).toHaveLength(4);
        expect(pending).toHaveLength(4);
        completeWith("done")(null, pending[0]);
        const done = await runs[0];
        if ("stream" in done) await events(done.stream);
        await new Promise((resolve) => setTimeout(resolve, 10));
        // the fifth goes on the connection that came free
        expect(made).toHaveLength(4);
        expect(made[0].sent.map((/** @type {any} */ r) => r.model)).toEqual(["m1", "m5"]);
        for (const socket of pending.slice(1)) completeWith("done")(null, socket);
        await Promise.all(runs);
    });

    it("answers a refusal before the response began as an HTTP error", async () => {
        const { WebSocket } = fakeSockets((_request, socket) => socket.emit({ type: "error", status: 400, error: { code: "invalid_parameter", message: "no" } }));
        const log = vi.fn();
        const sockets = createSockets({ url: URL, WebSocket, log });
        const started = await sockets.run("s1", "at", BODY, new AbortController().signal);
        expect(JSON.stringify(log.mock.calls)).not.toContain("invalid_parameter");
        expect(started).toEqual({ status: 400, error: { error: { code: "invalid_parameter", message: "no", type: "invalid_request_error", param: null } } });
        // the connection stays for the next request
        expect(sockets.size).toBe(1);
    });

    it("closes the connection when the page goes, and opens a fresh one next time", async () => {
        const { WebSocket, made } = fakeSockets((_request, socket) => socket.emit({ type: "response.created", response: { id: "r" } }));
        const sockets = createSockets({ url: URL, WebSocket });
        const page = new AbortController();
        const started = await sockets.run("s1", "at", BODY, page.signal);
        expect(started.status).toBe(200);
        page.abort();
        expect(made[0].closed).toBe(true);
        const again = await sockets.run("s1", "at", BODY, new AbortController().signal);
        expect(again.status).toBe(200);
        expect(made).toHaveLength(2);
    });

    it("ends a run whose page goes before OpenAI's first event, freeing what it held", async () => {
        const { WebSocket, made } = fakeSockets(() => {});
        const sockets = createSockets({ url: URL, WebSocket });
        const page = new AbortController();
        const running = sockets.run("s1", "at", BODY, page.signal);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(made[0].sent).toHaveLength(1);
        page.abort();
        expect(await running).toEqual({ status: 499, error: { error: "cancelled" } });
        expect(made[0].closed).toBe(true);
        expect(sockets.size).toBe(0);
    });

    it("ends the stream with an error when OpenAI closes the connection mid-response", async () => {
        const { WebSocket } = fakeSockets((_request, socket) => {
            socket.emit({ type: "response.created", response: { id: "r" } });
            socket.close(1011, "gone");
        });
        const sockets = createSockets({ url: URL, WebSocket });
        const started = await sockets.run("s1", "at", BODY, new AbortController().signal);
        if (!("stream" in started)) throw new Error("no stream");
        const all = await events(started.stream);
        expect(all.at(-1)).toMatchObject({ type: "error", error: { code: "stream_interrupted" } });
        expect(sockets.size).toBe(0);
    });

    it("throws when a connection can't be opened, for the caller to go over HTTP", async () => {
        const { WebSocket } = fakeSockets(undefined, { failOpen: true });
        const sockets = createSockets({ url: URL, WebSocket });
        await expect(sockets.run("s1", "at", BODY, new AbortController().signal)).rejects.toThrow(/didn't open/);
    });

    it("doesn't start on a connection near OpenAI's hour", async () => {
        let clock = 0;
        const { WebSocket, made } = fakeSockets();
        const sockets = createSockets({ url: URL, WebSocket, now: () => clock });
        const first = await sockets.run("s1", "at", BODY, new AbortController().signal);
        if ("stream" in first) await events(first.stream);
        clock += 56 * 60_000;
        const second = await sockets.run("s1", "at_2", BODY, new AbortController().signal);
        if ("stream" in second) await events(second.stream);
        expect(made).toHaveLength(2);
        expect(made[0].closed).toBe(true);
        expect(made[1].init.headers.authorization).toBe("Bearer at_2");
    });

    it("says a plan's refusal mid-stream in words", async () => {
        const { WebSocket } = fakeSockets((_request, socket) => {
            socket.emit({ type: "response.created", response: { id: "r" } });
            socket.emit({ type: "response.failed", response: { id: "r", error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } } });
        });
        const sockets = createSockets({ url: URL, WebSocket });
        const started = await sockets.run("s1", "at", BODY, new AbortController().signal);
        if (!("stream" in started)) throw new Error("no stream");
        const failed = (await events(started.stream)).at(-1);
        expect(failed.type).toBe("response.failed");
        expect(failed.response.error.message).toMatch(/usage limit.*chatgpt\.com\/settings\/usage/);
    });

    it("doesn't use a connection that finished opening after the sign-in changed", async () => {
        const { WebSocket, made } = fakeSockets(undefined, { holdOpen: true });
        const sockets = createSockets({ url: URL, WebSocket });
        const running = sockets.run("s1", "at_old", BODY, new AbortController().signal);
        await new Promise((resolve) => setTimeout(resolve, 10));
        // an account signs out, or another signs in, mid-handshake
        sockets.close();
        made[0].finishOpen();
        expect(await running).toEqual({ status: 499, error: { error: "cancelled" } });
        expect(made[0].closed).toBe(true);
        expect(made[0].sent).toHaveLength(0);
        expect(sockets.size).toBe(0);
    });

    it("lets a request waiting for a busy session's connection go when its page does", async () => {
        const { WebSocket, made } = fakeSockets(() => {});
        const sockets = createSockets({ url: URL, WebSocket });
        const busy = [1, 2, 3, 4].map((n) => sockets.run("s1", "at", { ...BODY, model: `m${n}` }, new AbortController().signal));
        await new Promise((resolve) => setTimeout(resolve, 10));
        const page = new AbortController();
        const waiting = sockets.run("s1", "at", { ...BODY, model: "m5" }, page.signal);
        page.abort();
        expect(await waiting).toEqual({ status: 499, error: { error: "cancelled" } });
        expect(made).toHaveLength(4);
        expect(made.flatMap((socket) => socket.sent.map((/** @type {any} */ r) => r.model))).not.toContain("m5");
        sockets.close();
        void busy;
    });

    it("wakes a request waiting on a session whose handshakes all failed", async () => {
        const { WebSocket, made } = fakeSockets(undefined, { holdOpen: true });
        const sockets = createSockets({ url: URL, WebSocket });
        const runs = [1, 2, 3, 4, 5].map((n) => sockets.run("s1", "at", { ...BODY, model: `m${n}` }, new AbortController().signal));
        const settled = runs.map((run) => run.then(() => "ok", (e) => (e instanceof SocketUnavailable ? "unavailable" : String(e))));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(made).toHaveLength(4);
        for (const socket of made) socket.dispatchEvent(new Event("error"));
        await new Promise((resolve) => setTimeout(resolve, 10));
        // the queued fifth was woken and tried a handshake of its own
        expect(made).toHaveLength(5);
        made[4].dispatchEvent(new Event("error"));
        expect(await Promise.all(settled)).toEqual(["unavailable", "unavailable", "unavailable", "unavailable", "unavailable"]);
    });

    it("ends a request whose page goes mid-handshake at once, and keeps the connection for the next", async () => {
        const { WebSocket, made } = fakeSockets(completeWith("ok"), { holdOpen: true });
        const sockets = createSockets({ url: URL, WebSocket });
        const page = new AbortController();
        const running = sockets.run("s1", "at", BODY, page.signal);
        await new Promise((resolve) => setTimeout(resolve, 10));
        page.abort();
        expect(await running).toEqual({ status: 499, error: { error: "cancelled" } });
        // the handshake finishes later: the connection waits, idle, for the session's next request
        made[0].finishOpen();
        await new Promise((resolve) => setTimeout(resolve, 10));
        const next = await sockets.run("s1", "at", BODY, new AbortController().signal);
        if ("stream" in next) await events(next.stream);
        expect(made).toHaveLength(1);
        expect(made[0].sent).toHaveLength(1);
    });

    it("counts connections still opening toward the cap, and sends past it over HTTP", async () => {
        const { WebSocket, made } = fakeSockets(undefined, { holdOpen: true });
        const sockets = createSockets({ url: URL, WebSocket });
        const runs = Array.from({ length: 16 }, (_, n) => sockets.run(`s${n}`, "at", BODY, new AbortController().signal).catch(() => null));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(made).toHaveLength(16);
        await expect(sockets.run("s16", "at", BODY, new AbortController().signal)).rejects.toBeInstanceOf(SocketUnavailable);
        expect(made).toHaveLength(16);
        sockets.close();
        for (const socket of made) socket.dispatchEvent(new Event("error"));
        await Promise.all(runs);
    });
});


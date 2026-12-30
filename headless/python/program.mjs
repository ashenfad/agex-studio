// The Hub's one Python program (`program.py`), and what a script in it asks
// for: its session's files, cache and database, answered from the call that is
// running. The two change together, so there are no versions between them.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FsError } from "@agex-ts/termish";
import { CODE_TIMEOUT } from "../../src/lib/abilities.js";
import { fromWire, toWire } from "./values.mjs";

/** @typedef {import("@agex-ts/termish").FileSystem} FileSystem */
/** @typedef {Pick<import("../../src/lib/agent-db-core.js").DatabaseTools, "query" | "transaction" | "tables">} Database */
/** @typedef {Pick<import("@agex-ts/world").WorkspaceCache, "get" | "has" | "keys" | "set" | "delete">} Cache */
/** A script to run. `file` is where it is, when it's one of the session's.
 * For the `tool`, its last line's value is printed, and long output is cut.
 * @typedef {{ code: Uint8Array, stdin: Uint8Array, cwd: string, argv: readonly string[], file?: string, tool?: boolean }} Script */
/** What it reaches while it runs.
 * @typedef {{ fs: FileSystem, db?: Database, cache?: Cache, signal: AbortSignal }} Reach */
/** @typedef {{ exit: number, stdout: Uint8Array, stderr: string, error: string, notes: string, cut: boolean }} Outcome `error` is what
 *  ended it, `notes` is about its charts, and `cut` says its output was */
/** @typedef {Record<string, any>} Head */
/** @typedef {Reach & { id: number, working: Promise<void>, quiet?: NodeJS.Timeout, ended: PromiseWithResolvers<Outcome> }} Call */

const PROGRAM = fileURLToPath(new URL("program.py", import.meta.url));
const MINUTE = 60_000;
/** Bytes in a message's header, which has a query's parameters. */
const LONGEST = 2 ** 28;

/** The files' operations a script may ask for.
 *  @type {Record<string, (fs: FileSystem, args: any[], body: Uint8Array) => Promise<unknown>>} */
const FILES = {
    read: (fs, [path]) => fs.read(path),
    write: (fs, [path, mode], body) => fs.write(path, body, mode),
    stat: (fs, [path]) => fs.stat(path),
    exists: (fs, [path]) => fs.exists(path),
    isFile: (fs, [path]) => fs.isFile(path),
    isDir: (fs, [path]) => fs.isDir(path),
    list: (fs, [path, options]) => fs.list(path, options),
    mkdir: (fs, [path, options]) => fs.mkdir(path, options),
    remove: (fs, [path]) => fs.remove(path),
    rmdir: (fs, [path]) => fs.rmdir(path),
    rename: (fs, [from, to]) => fs.rename(from, to),
};

/** @param {any} value */
function fromPython(value) {
    if (typeof value !== "object" || value === null) return value;
    const [[kind, text]] = Object.entries(value);
    return kind === "blob" ? new Uint8Array(Buffer.from(text, "hex")) : kind === "int" ? BigInt(text) : Number(text);
}

/** @param {unknown} value */
function toPython(value) {
    if (value instanceof Uint8Array) return { blob: Buffer.from(value).toString("hex") };
    if (typeof value === "bigint") return { int: String(value) };
    return typeof value === "number" && !Number.isFinite(value) ? { float: String(value) } : value;
}

/** @param {any[] | Record<string, any> | null} params */
const paramsOf = (params) => !params ? null : Array.isArray(params) ? params.map(fromPython)
    : Object.fromEntries(Object.entries(params).map(([name, value]) => [name, fromPython(value)]));
/** @param {readonly object[]} rows */
const rowsOf = (rows) => rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, toPython(value)])));

/** @type {Record<string, (db: Database, args: any[]) => Promise<unknown>>} */
const DATABASE = {
    query: async (db, [sql, params]) => rowsOf((await db.query(sql, paramsOf(params))).rows),
    transaction: async (db, [statements]) =>
        (await db.transaction(statements.map((/** @type {any[]} */ [sql, params]) => [sql, paramsOf(params)]))).map(({ rows }) => rowsOf(rows)),
    tables: async (db) => rowsOf(await db.tables()),
};

/** @type {Record<string, (cache: Cache, args: any[], body: Uint8Array) => Promise<unknown>>} */
const CACHE = {
    get: async (cache, [key]) => {
        const value = await cache.get(key);
        return value === undefined ? undefined : new Wired(toWire(value));
    },
    set: async (cache, [key, tree], body) => cache.set(key, fromWire(tree, body)),
    has: (cache, [key]) => cache.has(key),
    keys: (cache) => cache.keys(),
    delete: (cache, [key]) => cache.delete(key),
};

/** A cache value for Python. */
class Wired {
    /** @param {ReturnType<typeof toWire>} value */
    constructor({ tree, parts }) { this.tree = tree; this.parts = parts; }
}

/** @param {Reach} call @param {string} name @param {any[]} args @param {Uint8Array} body */
async function answer({ fs, db, cache }, name, args, body) {
    const [host, method] = name.split(".");
    if (host === "db" && db && Object.hasOwn(DATABASE, method)) return DATABASE[method](db, args);
    if (host === "cache" && cache && Object.hasOwn(CACHE, method)) return CACHE[method](cache, args, body);
    if (host === "fs" && Object.hasOwn(FILES, method)) return FILES[method](fs, args, body);
    throw new Error(`Python can't ask for ${name}`);
}

/** A running `program.py`. */
class Program {
    /** @type {Map<number, Call>} */
    calls = new Map();
    /** @type {Buffer[]} */
    #chunks = [];
    #size = 0;
    /** @type {Head | undefined} */
    #head;
    #patience;
    #child;

    /** @param {{ python: string, env: Record<string, string>, options: object, patience: number, onEnd: () => void }} options */
    constructor({ python, env, options, patience, onEnd }) {
        this.#patience = patience;
        // -I: only its own libraries. A group of its own takes its workers
        // with it, and leaves a Ctrl-C to the Hub.
        const child = this.#child = spawn(python, ["-I", "-X", "utf8", PROGRAM, JSON.stringify(options)], { env, detached: true, stdio: ["pipe", "pipe", "inherit"] });
        child.stdin.on("error", () => {});
        child.stdout.on("data", (/** @type {Buffer} */ chunk) => this.#take(chunk));
        /** @param {string} why */
        const end = (why) => {
            this.kill();
            onEnd();
            for (const call of this.calls.values()) this.#end(call, new Error(`Python stopped (${why}). Files written before that are kept. The next call starts it again`));
        };
        child.on("error", (error) => end(error.message));
        child.on("exit", (code, signal) => end(this.why ?? signal ?? `exit code ${code}`));
    }

    /** Those whose last request may still be under way, by ID. A call that
     *  has ended isn't in `calls`. @type {Map<number, Call>} */
    #asking = new Map();

    /** Why it was ended here. @type {string | undefined} */
    why;

    get pid() { return this.#child.pid; }

    kill() {
        if (!this.pid) return;
        try { process.kill(-this.pid, "SIGKILL"); } catch { /* gone */ }
    }

    /** @param {Head} head @param {Uint8Array[]} parts */
    #send(head, ...parts) {
        const text = Buffer.from(JSON.stringify({ ...head, n: parts.reduce((sum, part) => sum + part.byteLength, 0) }));
        const size = Buffer.alloc(4);
        size.writeUInt32BE(text.length);
        for (const part of [size, text, ...parts]) if (part.byteLength) this.#child.stdin.write(part);
    }

    /** @param {number} n */
    #cut(n) {
        const all = this.#chunks.length === 1 ? this.#chunks[0] : Buffer.concat(this.#chunks);
        this.#chunks = [all.subarray(n)];
        this.#size -= n;
        return all.subarray(0, n);
    }

    /** @param {Buffer} chunk */
    #take(chunk) {
        this.#chunks.push(chunk);
        this.#size += chunk.length;
        try {
            for (;;) {
                if (!this.#head) {
                    if (this.#size < 4) return;
                    const size = this.#cut(4).readUInt32BE();
                    if (size > LONGEST) throw new Error("not a message");
                    this.#head = { size };
                }
                if (this.#head.size !== undefined) {
                    if (this.#size < this.#head.size) return;
                    this.#head = JSON.parse(this.#cut(this.#head.size).toString());
                }
                if (this.#size < this.#head.n) return;
                const head = this.#head;
                this.#head = undefined;
                this.#receive(head, this.#cut(head.n));
            }
        } catch (error) {
            this.why = `it sent something unreadable: ${error.message}`;
            this.kill();
        }
    }

    /** @param {Head} head @param {Buffer} body */
    #receive(head, body) {
        const call = this.calls.get(head.id);
        if (!call) return;
        clearTimeout(call.quiet);
        if (head.t === "ask") call.working = this.#answer(call, head, body);
        else this.#end(call, { exit: head.exit, error: head.error ?? "", notes: head.notes ?? "", cut: !!head.cut, stdout: body.subarray(0, head.out), stderr: body.subarray(head.out).toString() });
    }

    /** @param {Call} call @param {Head} head @param {Buffer} body */
    async #answer(call, { id, ask, args }, body) {
        /** @type {[Head, ...Uint8Array[]]} */
        let reply;
        try {
            // A stopped script changes nothing more.
            call.signal.throwIfAborted();
            const value = await answer(call, ask, args, body);
            reply = value instanceof Uint8Array ? [{ raw: true }, value]
                : value instanceof Wired ? [{ value: value.tree }, ...value.parts] : [{ value }];
        } catch (error) {
            reply = [{ error: error.message, ...(error instanceof FsError && { code: error.code }) }];
        }
        if (this.calls.get(id) !== call) return;
        const [head, ...parts] = reply;
        this.#send({ t: "answer", id, ...head }, ...parts);
        this.#wait(call);
    }

    /** A script stops itself after its time. Hearing nothing long after
     *  that means the program is stuck. @param {Call} call */
    #wait(call) {
        call.quiet = setTimeout(() => {
            this.why = "it stopped answering";
            this.kill();
        }, this.#patience);
    }

    /** @param {Call} call @param {Outcome | Error} outcome */
    #end(call, outcome) {
        clearTimeout(call.quiet);
        this.calls.delete(call.id);
        if (outcome instanceof Error) call.ended.reject(outcome);
        else call.ended.resolve(outcome);
    }

    /** Resolves once its worker is done, which is a little after a stop, and
     *  what it asked for last is over, even when the program ended.
     *  @param {number} id @param {Script} script @param {Reach} reach */
    async run(id, { code, stdin, cwd, argv, file = null, tool = false }, { fs, db, cache, signal }) {
        /** @type {Call} */
        const call = { id, fs, db, cache, signal, working: Promise.resolve(), ended: Promise.withResolvers() };
        this.calls.set(id, call);
        this.#asking.set(id, call);
        const stop = () => this.#send({ t: "stop", id });
        signal.addEventListener("abort", stop, { once: true });
        this.#send({ t: "run", id, cwd, argv, file, tool, db: !!db, cache: !!cache, code: code.byteLength }, code, stdin);
        this.#wait(call);
        try { return await call.ended.promise; } finally {
            signal.removeEventListener("abort", stop);
            await call.working;
            this.#asking.delete(id);
        }
    }

    /** What script `id` asked for last, once it's answered. @param {number} id */
    async settled(id) {
        await this.#asking.get(id)?.working;
    }
}

/** Starts the program with the first script, and ends it after `idle` ms
 *  without one, since it holds about 350 MB. */
export class Python {
    #options;
    #ids = 0;
    #running = 0;
    /** @type {(() => void)[]} */
    #waiting = [];
    /** @type {Program | null} */
    #program = null;
    /** @type {NodeJS.Timeout | undefined} */
    #idle;
    #closed = false;

    /**
     * @param {{ python: string, home: string, workers?: number, timeout?: number, memory?: number, idle?: number, patience?: number }} options
     *   `python` is the interpreter, and `home` a folder for what its libraries
     *   keep. At most `workers` scripts run at once. Each has `timeout` seconds
     *   of its own time and `memory` bytes. `patience` is how long, in ms, one may
     *   say nothing.
     */
    constructor({ python, home, workers = 4, timeout = CODE_TIMEOUT, memory = 4 * 1024 ** 3, idle = 10 * MINUTE, patience = timeout * 1000 + MINUTE / 2 }) {
        this.#options = { python, home, workers, timeout, memory, idle, patience };
    }

    /** The program's process, while it runs. */
    get pid() { return this.#program?.pid; }

    /** @returns {Program} */
    #open() {
        if (this.#closed) throw new Error("Python is closed");
        if (this.#program) return this.#program;
        const { python, home, timeout, memory, patience } = this.#options;
        // None of the Hub's environment, which has its keys.
        const env = { PATH: "/usr/bin:/bin", HOME: home, MPLCONFIGDIR: home };
        for (const name of ["TMPDIR", "TZ"]) if (process.env[name]) env[name] = process.env[name];
        /** @type {Program} */
        const program = new Program({ python, env, options: { timeout, memory }, patience, onEnd: () => {
            if (this.#program === program) this.#program = null;
        } });
        return this.#program = program;
    }

    /** @param {AbortSignal} signal */
    async #turn(signal) {
        if (this.#running < this.#options.workers) { this.#running++; return; }
        // Whoever ends passes its turn on.
        const turn = /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers());
        this.#waiting.push(turn.resolve);
        const leave = () => {
            const at = this.#waiting.indexOf(turn.resolve);
            if (at < 0) return;
            this.#waiting.splice(at, 1);
            turn.reject(signal.reason);
        };
        signal.addEventListener("abort", leave, { once: true });
        try { await turn.promise; } finally { signal.removeEventListener("abort", leave); }
    }

    #leave() {
        const next = this.#waiting.shift();
        if (next) next();
        else if (!--this.#running) {
            this.#idle = setTimeout(() => this.#program?.kill(), this.#options.idle);
            this.#idle.unref();
        }
    }

    /** A stop is answered at once: nothing it asked for is still under way,
     *  and nothing more it asks for is done.
     *  @param {Script} script @param {Reach} reach @returns {Promise<Outcome>} */
    async run(script, reach) {
        const { signal } = reach;
        signal.throwIfAborted();
        await this.#turn(signal);
        // Stopped as its turn came.
        if (signal.aborted) {
            this.#leave();
            throw signal.reason;
        }
        clearTimeout(this.#idle);
        const stopped = Promise.withResolvers();
        const stop = () => stopped.reject(signal.reason);
        const id = ++this.#ids;
        /** @type {Program | undefined} */
        let program;
        const over = (async () => (program = this.#open()).run(id, script, reach))().finally(() => this.#leave());
        signal.addEventListener("abort", stop, { once: true });
        try { return await Promise.race([over, stopped.promise]); } catch (error) {
            over.catch(() => {});
            await program?.settled(id);
            throw error;
        } finally { signal.removeEventListener("abort", stop); }
    }

    close() {
        this.#closed = true;
        clearTimeout(this.#idle);
        this.#program?.kill();
    }
}

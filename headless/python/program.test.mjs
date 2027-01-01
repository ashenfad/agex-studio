// The Hub's side of Python, against a stand-in for the program.
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { FsError } from "@agex-ts/termish";
import { Store, worldTools } from "@agex-ts/world";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pythonCommands } from "./command.mjs";
import { Python } from "./program.mjs";
import { pythonTool } from "./tool.mjs";
import { fromWire, toWire } from "./values.mjs";
import { findPython, installPython } from "./setup.mjs";

/** @type {string} */ let root;
/** @type {string} */ let program;
/** @type {Python[]} */ let open;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "python-"));
    open = [];
    program = join(root, "python");
    await writeFile(program, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "stand-in.mjs")}" "$@"\n`);
    await chmod(program, 0o755);
});
afterEach(async () => {
    vi.restoreAllMocks();
    for (const python of open) python.close();
    await rm(root, { recursive: true, force: true });
});

function start(options = {}) {
    const python = new Python({ python: program, home: root, ...options });
    open.push(python);
    return python;
}

const files = (over = {}) => /** @type {any} */ ({
    read: async (/** @type {string} */ path) => {
        if (path === "/workspace/none") throw new FsError("ENOENT", path);
        return new TextEncoder().encode(`what ${path} holds`);
    }, ...over,
});

/** @param {Python} python @param {unknown[][]} steps */
async function run(python, steps, { fs = files(), db = undefined, cache = undefined, signal = new AbortController().signal } = {}) {
    const out = await python.run({ code: Buffer.from(JSON.stringify(steps)), stdin: Buffer.from("piped"), cwd: "/workspace/a", argv: ["x.py", "1"], file: "/workspace/a/x.py" }, { fs, db: /** @type {any} */ (db), cache: /** @type {any} */ (cache), signal });
    return Buffer.from(out.stdout).toString();
}
it("runs nothing for a script stopped as its turn comes", async () => {
    const python = start({ workers: 1 });
    const early = new AbortController();
    const stopped = run(python, [["print", "ran"]], { signal: early.signal });
    early.abort(new Error("stopped"));
    await expect(stopped).rejects.toThrow("stopped");
    expect(python.pid).toBeUndefined();
    // It gave its place back.
    expect(await run(python, [["print", "next"]])).toBe("next");
});

it("ends no script while something it asked for is under way", async () => {
    const python = start();
    const asked = Promise.withResolvers(), write = Promise.withResolvers();
    const slow = files({ write: () => { asked.resolve(undefined); return write.promise; } });
    /** @type {string[]} */ const order = [];
    const first = run(python, [["ask", "fs.write", ["/workspace/a.txt"], "text"]], { fs: slow }).catch((error) => { order.push(error.message); });
    await asked.promise;
    await expect(run(python, [["die"]])).rejects.toThrow("exit code 7");
    await new Promise((resolve) => setTimeout(resolve, 50));
    order.push("written");
    write.resolve(undefined);
    await first;
    expect(order).toEqual(["written", expect.stringContaining("exit code 7")]);
});

/** Whether a process is still there. @param {number} pid */
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

it("starts one program, without the Hub's environment, and tells it what to run", async () => {
    process.env.SECRET_KEY = "x";
    const python = start({ timeout: 5, memory: 100 });
    const told = JSON.parse(await run(python, [["tell"]]));
    delete process.env.SECRET_KEY;
    expect(told).toMatchObject({ argv: ["x.py", "1"], cwd: "/workspace/a", file: "/workspace/a/x.py", db: false, stdin: "piped", options: { timeout: 5, memory: 100 } });
    expect(told.env.filter((/** @type {string} */ name) => !["HOME", "MPLCONFIGDIR", "PATH", "TMPDIR", "TZ", "PWD", "SHLVL", "OLDPWD", "_", "__CF_USER_TEXT_ENCODING"].includes(name))).toEqual([]);
    expect(JSON.parse(await run(python, [["tell"]])).pid).toBe(told.pid);
});

it("answers each script from its own files", async () => {
    const python = start();
    /** @type {unknown[]} */
    const written = [];
    const mine = files({ write: async (/** @type {unknown[]} */ ...args) => { written.push(args.map((arg) => arg instanceof Uint8Array ? Buffer.from(arg).toString() : arg)); } });
    const out = await Promise.all(["a", "b", "c"].map((name) => run(python, [["ask", "fs.read", [name]], ["ask", "fs.write", [name, "a"], "é"]], { fs: mine })));
    expect(out).toEqual(["a", "b", "c"].map((name) => `what ${name} holds\n`));
    expect(written.sort()).toEqual([["a", "é", "a"], ["b", "é", "a"], ["c", "é", "a"]]);
    expect(await run(python, [["ask", "fs.read", ["/workspace/none"]]])).toMatch(/"code":"ENOENT"/);
    for (const name of ["fs.constructor", "fs.chdir", "db.query", "web.search"]) expect(await run(python, [["ask", name, []]])).toMatch(/Python can't ask for/);
});

it("carries what JSON can't to the database and back", async () => {
    /** @type {any} */
    const db = { query: async (/** @type {string} */ sql, /** @type {any[]} */ params) => ({ rows: [{ sql, blob: params[0], big: params[1], inf: params[2] }] }) };
    const params = [{ blob: "00ff" }, { int: "9007199254740993" }, { float: "-Infinity" }];
    const asked = vi.spyOn(db, "query");
    const [row] = JSON.parse(await run(start(), [["ask", "db.query", ["SELECT", params]]], { db }));
    expect(asked).toHaveBeenCalledWith("SELECT", [new Uint8Array([0, 255]), 9007199254740993n, -Infinity]);
    expect(row).toEqual({ sql: "SELECT", blob: params[0], big: params[1], inf: params[2] });
});

it("reaches its session's cache", async () => {
    const store = await Store.open(new Memory());
    const { cache } = await store.open("home");
    const python = start();
    const ask = async (/** @type {string} */ name, /** @type {unknown[]} */ args = [], bytes = "") => run(python, [["ask", `cache.${name}`, args, bytes]], { cache: /** @type {any} */ (cache) });
    await ask("set", ["a", { o: [["raw", { b: 2 }], ["n", 1]] }], "hi");
    expect(await cache.get("a")).toEqual({ raw: new Uint8Array([104, 105]), n: 1 });
    expect(await ask("get", ["a"])).toBe('{"o":[["raw",{"b":2}],["n",1]]}');
    expect(await ask("keys")).toBe('["a"]');
    expect([await ask("has", ["a"]), await ask("delete", ["a"]), await ask("has", ["a"])]).toEqual(["true", "true", "false"]);
    // Not there, which isn't null.
    expect(await ask("get", ["a"])).toBe("");
    expect(await run(python, [["ask", "cache.keys", []]])).toMatch(/Python can't ask for/);
});

it("carries each kind of value to Python and back", () => {
    const value = {
        list: [1, "a", null, true, 1.5], big: 2n ** 80n, far: [NaN, Infinity], bytes: new Uint8Array([1, 2, 3]), floats: new Float64Array([1.5, 2]),
        longs: new BigInt64Array([-1n]), map: new Map([[1, { o: new Set(["x"]) }]]), day: new Date(5), "": {},
    };
    const { tree, parts } = toWire(value);
    expect(fromWire(JSON.parse(JSON.stringify(tree)), Buffer.concat([Buffer.from("x"), ...parts]).subarray(1))).toEqual(value);
    expect(() => toWire({ a: /x/ })).toThrow("it has a RegExp, which Python has no match for");
});

it("stops one script at once, and lets it change nothing more", async () => {
    const python = start();
    const stop = new AbortController();
    const write = vi.fn();
    const stopped = run(python, [["wait"], ["ask", "fs.write", ["late", "w"]]], { signal: stop.signal, fs: files({ write }) });
    const other = run(python, [["ask", "fs.read", ["b"]], ["print", "fine"]]);
    setTimeout(() => stop.abort(new Error("Stopped")), 50);
    await expect(stopped).rejects.toThrow("Stopped");
    expect(await other).toBe("what b holds\nfine");
    expect(await run(python, [["print", "still here"]])).toBe("still here");
    expect(write).not.toHaveBeenCalled();
});

it("runs so many at once, and the rest wait their turn or leave", async () => {
    const python = start({ workers: 1 });
    /** @type {(value?: unknown) => void} */
    let let_go = () => {};
    const held = new Promise((resolve) => { let_go = resolve; });
    const first = run(python, [["ask", "fs.exists", ["a"]]], { fs: files({ exists: () => held }) });
    const stop = new AbortController();
    const leaves = run(python, [["print", "never"]], { signal: stop.signal });
    const last = run(python, [["print", "last"]]);
    stop.abort(new Error("Stopped"));
    await expect(leaves).rejects.toThrow("Stopped");
    expect(await Promise.race([last, new Promise((resolve) => setTimeout(resolve, 300, "waiting"))])).toBe("waiting");
    let_go(true);
    expect(await first).toBe("true");
    expect(await last).toBe("last");
});

it("tells every script when the program ends, and starts it again", async () => {
    const python = start();
    for (const [step, why] of [["die", /Python stopped \(exit code 7\)/], ["garbage", /it sent something unreadable/]]) {
        const waits = expect(run(python, [["hang"]])).rejects.toThrow(why);
        await expect(run(python, [[step], ["hang"]])).rejects.toThrow(why);
        await waits;
        expect(await run(python, [["print", "again"]])).toBe("again");
    }
    const gone = start({ python: join(root, "missing") });
    await expect(run(gone, [])).rejects.toThrow(/ENOENT/);
});

it("ends a program that stops answering, but not one that waits for an answer", async () => {
    const python = start({ patience: 2000 });
    const slow = files({ exists: () => new Promise((resolve) => setTimeout(resolve, 2500, true)) });
    expect(await run(python, [["ask", "fs.exists", ["a"]]], { fs: slow })).toBe("true");
    await expect(run(python, [["hang"]])).rejects.toThrow("it stopped answering");
});

it("ends the program when it's been idle, and with the Hub", async () => {
    const python = start({ idle: 100 });
    const { pid } = JSON.parse(await run(python, [["tell"]]));
    await vi.waitFor(() => { expect(alive(pid)).toBe(false); expect(python.pid).toBeUndefined(); });
    const next = JSON.parse(await run(python, [["tell"]])).pid;
    python.close();
    await vi.waitFor(() => expect(alive(next)).toBe(false));
    await expect(run(python, [])).rejects.toThrow("Python is closed");
});

/** @param {(script: any, reach: any) => any} run @param {Record<string, unknown>} [options] */
async function session(run, options) {
    const store = await Store.open(new Memory());
    const ws = await store.open("home", { profile: { commands: pythonCommands({ python: { run: async (script, reach) => run(script, reach) }, ...options }) } });
    await ws.files.write("a/x.py", "code");
    return ws;
}
const text = (/** @type {Uint8Array} */ bytes) => Buffer.from(bytes).toString();

it("takes a file, code or a program on stdin", async () => {
    const ws = await session(({ code, stdin, ...script }) => ({ exit: 0, stderr: "", error: "", notes: "", stdout: Buffer.from(JSON.stringify({ ...script, code: text(code), stdin: text(stdin) })) }));
    const told = async (/** @type {string} */ command) => JSON.parse((await ws.terminal(command)).stdout);
    expect(await told("cd a; echo hi | python x.py 1 -v")).toEqual({ code: "code", stdin: "hi\n", cwd: "/workspace/a", argv: ["x.py", "1", "-v"], file: "/workspace/a/x.py" });
    expect(await told("echo hi | python3 -c 'print(1)' z")).toEqual({ code: "print(1)", stdin: "hi\n", cwd: "/workspace", argv: ["-c", "z"] });
    expect(await told("echo 'print(2)' | python")).toEqual({ code: "print(2)\n", stdin: "", cwd: "/workspace", argv: [""] });
    expect(await told("echo 'print(2)' | python - z")).toMatchObject({ code: "print(2)\n", argv: ["-", "z"] });
    for (const [command, why] of [["python", /no code/], ["python -c", /needs code/], ["python -m pip", /-m isn't supported/], ["python b.py", /can't open b.py: No such file/]]) {
        expect(await ws.terminal(/** @type {string} */ (command))).toMatchObject({ exitCode: 2, stderr: expect.stringMatching(why) });
    }
});

it("names charts to the agent, and never in what reads its output", async () => {
    const note = "[ui artifacts: a -> /workspace/ui/a.plotly.json]\n[ui note: too big]";
    let printed = "1";
    const outcome = () => ({ exit: 0, stderr: "careful\n", error: "", notes: note, stdout: Buffer.from(printed) });
    const ws = await session(outcome);
    expect((await ws.terminal("python a/x.py")).stdout).toBe(`careful\n1\n${note}\n`);
    await ws.terminal("python a/x.py > out.txt");
    expect(await ws.files.readText("out.txt")).toBe("1");
    expect((await ws.terminal("python a/x.py | cat")).stdout).toContain("[ui artifacts: a ->");
    // Long output is cut after its start, and what it prints isn't the line.
    printed = "[ui artifacts: b -> /b]\n" + "x".repeat(50_000);
    expect((await ws.terminal("python a/x.py")).stdout).toMatch(/^careful\n\[ui artifacts: a -> .*\n\[ui note: too big\]\n \[ui artifacts: b/);
    const trial = await session(outcome, { kept: false });
    expect((await trial.terminal("python a/x.py")).stdout).toMatch(/\[ui note: too big\]/);
    expect((await trial.terminal("python a/x.py")).stdout).not.toMatch(/\[ui artifacts: a/);
});

it("fails with what went wrong", async () => {
    const ws = await session(({ argv: [, how] }) => {
        if (how === "gone") throw new Error("Python stopped");
        return { exit: 3, stderr: "", error: "Traceback", notes: "", stdout: Buffer.from("before") };
    });
    expect(await ws.terminal("python a/x.py")).toMatchObject({ exitCode: 3, stdout: "before", stderr: "python: Traceback" });
    expect(await ws.terminal("python a/x.py gone")).toMatchObject({ exitCode: 1, stderr: "python: Python stopped" });
});

it("is a tool too, which works on the session as run_ts does", async () => {
    /** @type {any} */ let outcome = {};
    /** @type {any[]} */ const given = [];
    const store = await Store.open(new Memory());
    const ws = await store.open("home");
    await ws.files.write("a/x.txt", "x");
    const tool = pythonTool({ db: (on) => /** @type {any} */ (on.session), python: { run: async (script, reach) => {
        given.push({ ...script, code: text(script.code), db: reach.db });
        if (outcome instanceof Error) throw outcome;
        await reach.fs.write("/workspace/out.txt", script.code);
        reach.cache?.set("n", 1);
        return { exit: 0, stderr: "", error: "", notes: "", cut: false, ...outcome, stdout: Buffer.from(outcome.stdout ?? "") };
    } } });
    const tools = worldTools(ws, { calls: "fork", extra: [tool] });
    const run = tools.at(-1);
    expect(run.description).toContain("Wait for results");
    for (const { description } of tools) expect(description).not.toMatch(/one (terminal )?call per turn/i);
    const answer = async (/** @type {any} */ next, args = {}) => { outcome = next; const { text, isError } = await run.call({ code: "1", ...args }); return [text, isError]; };

    expect(await answer({ stdout: "1\n\n" }, { cwd: "a" })).toEqual(["1", false]);
    expect(given[0]).toMatchObject({ code: "1", cwd: "/workspace/a", argv: [""], tool: true, db: expect.stringMatching(/^home\.call-/) });
    expect([await ws.files.readText("out.txt"), await ws.cache.get("n"), (await ws.log({ limit: 1 }))[0].info?.tool]).toEqual(["1", 1, "run_python"]);
    const note = "[ui artifacts: a -> /workspace/ui/a.plotly.json]";
    expect(await answer({ stdout: `${note}\n`, stderr: "careful\n", cut: true, notes: note })).toEqual([` ${note}\n[stderr]\ncareful\n[output truncated]\n${note}`, false]);
    expect(await answer({ exit: 1, error: "ZeroDivisionError" })).toEqual(["[error]\nZeroDivisionError", true]);
    expect(await answer({ exit: 3 })).toEqual(["[exit code 3]", true]);
    expect(await answer({})).toEqual(["(no output; success)", false]);
    expect(await answer(new Error("Python stopped"))).toEqual(["[error]\nPython stopped", true]);
    expect(await answer({}, { cwd: "none" })).toEqual(["cwd: no such directory: none", true]);
    expect(await answer({}, { code: 1 })).toEqual(["run_python needs `code`, as text", true]);
});

/** A stand-in for uv, which makes a Python that does nothing. @param {string} [extra] */
async function uv(extra = "") {
    const path = join(root, "uv");
    await writeFile(path, `#!/bin/sh\necho "$@" >> "${root}/log"\n${extra}\nif [ "$1" = venv ]; then for last; do :; done; mkdir -p "$last/bin"; printf '#!/bin/sh\\nexit 0\\n' > "$last/bin/python"; chmod +x "$last/bin/python"; fi\n`);
    await chmod(path, 0o755);
    return path;
}

it("installs the exact list once, and replaces an older one", async () => {
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const hub = await mkdtemp(join(root, "hub-"));
    expect(await findPython(hub)).toBeNull();
    expect(warned).not.toHaveBeenCalled();
    await installPython(hub, { uv: await uv() });
    expect(said.mock.calls[0][0]).toMatch(/as you/);
    const found = await findPython(hub);
    expect(found?.python).toMatch(/python\/libraries-[0-9a-f]{12}\/bin\/python$/);

    // As an older version of the Hub left it.
    const [now] = (await readdir(join(hub, "python"))).filter((name) => name.startsWith("libraries-"));
    const { rename } = await import("node:fs/promises");
    await rename(join(hub, "python", now), join(hub, "python", "libraries-000000000000"));
    expect(await findPython(hub)).toBeNull();
    expect(warned.mock.calls[0][0]).toMatch(/python install/);
    await installPython(hub, { uv: await uv() });
    expect(await findPython(hub)).toEqual(found);
    expect((await readdir(join(hub, "python"))).sort()).toEqual(["home", now]);
});

it("leaves nothing half installed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const hub = await mkdtemp(join(root, "hub-"));
    await expect(installPython(hub, { uv: await uv('if [ "$1" = pip ]; then exit 1; fi') })).rejects.toThrow("pip failed");
    expect(await findPython(hub)).toBeNull();
    expect(await readdir(join(hub, "python"))).toEqual(["home"]);
    await expect(installPython(hub, { uv: join(root, "none") })).rejects.toThrow(/needs uv/);
    await expect(installPython(join(root, "nowhere"))).rejects.toThrow("There's no Hub");
});

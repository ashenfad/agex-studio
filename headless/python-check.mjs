// The Hub's `python` command on the real program and libraries, in sessions
// as agents have them. `PYTHON_HUB` is a Hub's folder where
// `cli.mjs python install` has run. CI makes one.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
import { noWorker, step, use } from "./check/scripted.mjs";
import { createChromiumRunner } from "./chromium/index.js";
import { Python } from "./python/program.mjs";
import { findPython } from "./python/setup.mjs";
import { openRuntime } from "./runtime.mjs";
import { openHubStore } from "./store.mjs";

const { PYTHON_HUB, CI } = process.env;
const installed = PYTHON_HUB ? await findPython(PYTHON_HUB) : null;
if (CI) assert.ok(installed, "No Python in PYTHON_HUB");
const skip = !installed && "set PYTHON_HUB to a Hub's folder with Python installed";
const due = Date.parse("2026-04-01T12:00:00Z");

const STATS = `import sys
import pandas as pd
import plotly.express as px
from host import db
from lib.sums import half

def main():
    costs = pd.read_csv(sys.argv[1])
    sales = pd.DataFrame(db.query("SELECT day, n FROM sales WHERE n > ?", [0]))
    both = sales.merge(costs, on="day")
    both.to_csv("margin.csv", index=False)
    print("mean", half(both.n.mean()))
    return {"margin": px.line(both, x="day", y="n"), "rows": both}

if __name__ == "__main__":
    ui = main()
`;
const FILES = {
    "stats.py": STATS, "lib/sums.py": "def half(x):\n    return x / 2\n", "data.csv": "day,cost\nmon,1.5\ntue,2.5\n",
    "stuck.py": "open('before.txt', 'w').write('kept')\nimport numpy as np\nfor _ in range(50):\n    np.linalg.svd(np.random.rand(3000, 3000))\n",
    "add.py": "from host import db\ndb.query(\"INSERT INTO sales (day, n) VALUES ('wed', 9)\")\nprint([row['n'] for row in db.query('SELECT n FROM sales')])\n",
};

/** A Hub with those files in `home`, and what its agent's terminal answers. */
async function openHub(resources, { limits = {}, runner = noWorker, files = {}, delegate } = {}) {
    const root = await mkdtemp(join(tmpdir(), "python-"));
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const storage = await openHubStore(join(root, "hub"), { init: true });
    resources.defer(() => storage.close());
    const ws = await storage.store.open("home");
    for (const [path, text] of Object.entries({ ...FILES, ...files })) await ws.files.write(path, text);
    await ws.close();
    const python = new Python({ ...installed, ...limits });
    resources.defer(() => python.close());
    let calls = [];
    const model = new ScriptedProvider((sent) => {
        if (sent.some(([role, text]) => role === "user" && text.includes("you are a delegate of"))) return delegate(sent);
        return calls.length ? calls.shift() : step({ text: "Done" });
    });
    const scheduling = { now: () => scheduling.at, interval: 0, at: due - 10_000 };
    const runtime = await openRuntime({ ...storage, model, runner, python, scheduling });
    resources.defer(() => runtime.close());
    const { hub } = runtime.studio;
    await hub.openSession("home");
    const db = await runtime.apps.database("home");
    await db.query("CREATE TABLE sales (id INTEGER PRIMARY KEY NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL)");
    await db.query("INSERT INTO sales (day, n) VALUES ('mon', 3), ('tue', 5)");
    async function start(command) {
        calls = [use("terminal", { command })];
        const ended = Promise.withResolvers();
        const { runId } = await runtime.send("home", "Go", crypto.randomUUID());
        const stop = hub.watch("home", (update) => { if (update.type === "ended" || (update.type === "snapshot" && !update.live)) ended.resolve(); });
        return async () => {
            await ended.promise;
            stop();
            const { messages } = (await hub.getRuns("home")).find((run) => run.runId === runId);
            return messages.flatMap(({ parts }) => parts).find(({ kind }) => kind === "tool_result")?.content;
        };
    }
    return { python, runtime, hub, db, start, scheduling, run: async (command) => (await start(command))() };
}

test("scripts use a session's files, its database and charts", { skip, timeout: 120_000 }, async () => {
    await using resources = new AsyncDisposableStack();
    const { run, db } = await openHub(resources);
    const shown = await run("python stats.py data.csv");
    assert.match(shown, /^mean 2\.0$/m);
    assert.match(shown, /^\[ui artifacts: margin -> \/workspace\/ui\/margin\.plotly\.json, rows -> \/workspace\/ui\/rows\.table\.json\]$/m);
    assert.match(await run("cat margin.csv; ls ui"), /mon,3,1\.5\ntue,5,2\.5\nmargin\.plotly\.json\nrows\.table\.json/);
    assert.equal((await run("python stats.py data.csv > out.txt 2>/dev/null; cat out.txt")).trim(), "mean 2.0");

    assert.match(await run(`python -c 'ui["one"] = [{"label": "A", "value": 1}]'`), /ui artifacts: one -> /);
    assert.doesNotMatch(await run("python -c 'print(len(ui))'"), /ui artifacts/);

    // Values SQLite has and JSON doesn't, there and back.
    const values = `import datetime, numpy as np, pandas as pd
from host import db
db.query("CREATE TABLE v (id INTEGER PRIMARY KEY NOT NULL, a, b, c, d, e, f)")
db.transaction([["INSERT INTO v (a, b, c, d, e, f) VALUES (?, ?, ?, ?, ?, ?)", [b"\\x00\\xff", 2**60, float("inf"), pd.Timestamp("2026-01-02"), np.int64(7), pd.NA]], "INSERT INTO v (a) VALUES ('x')"])
one, two = db.query("SELECT * FROM v")
assert (one["a"], one["b"], one["c"], one["d"], one["e"], one["f"]) == (b"\\x00\\xff", 2**60, float("inf"), "2026-01-02 00:00:00", 7, None), one
print([t["name"] for t in db.tables()])
try:
    db.query("SELECT ?", [object()])
except TypeError as error:
    print(error)
`;
    assert.match(await run(`python - <<'END'\n${values}END`), /\['sales', 'v'\]\ndb can't store a object/);

    // Kinds of file its libraries read by parts, beneath Python.
    assert.match(await run(`python -c '
import pandas as pd, matplotlib.pyplot as plt
frame = pd.DataFrame({"n": range(400_000), "word": "abcdefgh"})
for name, read in [("a.parquet", pd.read_parquet), ("a.csv", pd.read_csv), ("a.csv.gz", pd.read_csv)]:
    (frame.to_parquet(name) if name.endswith("parquet") else frame.to_csv(name, index=False))
    assert read(name).equals(frame), name
frame.head().to_excel("a.xlsx", index=False)
print(len(pd.read_excel("a.xlsx")))
plt.plot([1, 2]); plt.savefig("a.png")' && ls -l a.csv && head -c 4 a.png | tail -c 3`), /^5\n[^]*PNG/m);
    assert.equal((await db.query("SELECT count(*) AS n FROM sales")).rows[0].n, 2);
});

test("the skill's examples run as written", { skip, timeout: 120_000 }, async () => {
    await using resources = new AsyncDisposableStack();
    const { run, db } = await openHub(resources, { files: { "uploads/sales.csv": "day,amount\n2026-01-05,10\n2026-01-20,2.5\n2026-02-03,7\n" } });
    const [first, second, ...more] = (await run("cat skills/python-data/SKILL.md")).split("```python\n").slice(1).map((part) => part.split("```")[0]);
    assert.deepEqual(more, []);
    assert.match(await run(`python - <<'END'\n${first}END`), /^\(3, 2\)$[^]*ui artifacts: monthly -> \/workspace\/ui\/monthly\.plotly\.json\]/m);
    assert.equal(await run("cat app/data/monthly.json"), '[{"month":"2026-01","amount":12.5},{"month":"2026-02","amount":7.0}]');
    assert.match(await run(`python - <<'END'\n${second}END`), /2026-01 +12\.5\n1 +2026-02 +7/);
    assert.equal((await db.query("SELECT count(*) AS n FROM totals")).rows[0].n, 2);
    // /tmp needs no making, for the shell or Python.
    assert.match(await run(`cat > /tmp/look.py <<'END' && python /tmp/look.py\nopen("/tmp/seen.txt", "w").write("seen")\nprint(open("/tmp/seen.txt").read())\nEND`), /^seen$/m);
});

test("a script that fails says where, and keeps what it wrote", { skip, timeout: 120_000 }, async () => {
    await using resources = new AsyncDisposableStack();
    const { run } = await openHub(resources, { limits: { timeout: 3, memory: 1024 ** 3 }, files: { "bad.py": "open('kept.txt', 'w').write('kept')\n\n1 / 0\n" } });
    const failed = await run("python bad.py");
    assert.match(failed, /File "bad\.py", line 3[^]*ZeroDivisionError/);
    assert.match(await run("cat kept.txt"), /kept/);
    assert.match(await run("python -c 'import sys; sys.exit(3)' || echo \"left $?\""), /left 3/);
    assert.match(await run("python -c 'open(\"skills/media/SKILL.md\", \"w\").write(\"x\")'"), /Read-only file system/);
    assert.match(await run("python -c 'open(\"/etc/hosts\").read()'"), /FileNotFoundError/);
    for (const code of ["import subprocess", "import socket", "import pandas as pd; pd.read_csv(\"https://example.com/a.csv\")"]) assert.match(await run(`python -c '${code}'`), /Error/);
    assert.match(await run("python -c 'while True: pass'"), /exceeded 3s timeout/);
    assert.match(await run(`python -c '
import numpy as np, time
held = []
for _ in range(40):
    held.append(np.ones(12_500_000)); time.sleep(0.1)'`), /used more than 1 GB of memory/);
    // One is fine after another was ended.
    assert.match(await run("python -c 'print(6 * 7)'"), /42/);
});

test("Stop ends a script in native code", { skip, timeout: 120_000 }, async () => {
    await using resources = new AsyncDisposableStack();
    const { run, start, hub, python } = await openHub(resources);
    await run("python -c 'print(1)'");
    const { pid } = python;
    const ended = await start("python stuck.py");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const since = performance.now();
    await hub.stop("home");
    await ended();
    assert.ok(performance.now() - since < 5000, "It took too long to stop");
    assert.match(await run("python -c 'print(2)'"), /2/);
    assert.equal(python.pid, pid);
});

test("delegates, schedules and test runs reach what they should", { skip, timeout: 120_000 }, async () => {
    await using resources = new AsyncDisposableStack();
    let asked = false;
    const { run, runtime, scheduling, db } = await openHub(resources, {
        files: { "cron/add.cron": "# home=home since=2026-03-01T00:00Z\n@at 2026-04-01T12:00:00Z python add.py > added.txt\n" },
        delegate(sent) {
            if (asked) return step({ text: `It said ${sent.at(-1)[1]}` });
            asked = true;
            return use("terminal", { command: "python add.py" });
        },
    });
    const rows = async () => (await db.query("SELECT n FROM sales")).rows.map(({ n }) => n);

    // A test run has its own data, and its files are dropped.
    assert.match(await run("ws-env run python add.py"), /no such table/);
    assert.match(await run("ws-env run --copy-live python add.py"), /\[3, 5, 9\]/);
    const trial = await run("ws-env run --copy-live python stats.py data.csv");
    assert.match(trial, /mean 2\.0/);
    assert.doesNotMatch(trial, /ui artifacts/);
    assert.deepEqual(await rows(), [3, 5]);

    scheduling.at = due + 1000;
    for (const fire of await runtime.clock.tick()) assert.equal((await fire.result).state, "ok", JSON.stringify(await fire.result));
    assert.deepEqual(await rows(), [3, 5, 9]);
    assert.match(await run("cat added.txt"), /\[3, 5, 9\]/);

    await run("ws-sessions ask --name scout 'Add one'");
    for (let i = 0; i < 300 && (await rows()).length < 4; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(await rows(), [3, 5, 9, 9]);
});

test("a pipe carries everything between Python and TypeScript", { skip, timeout: 120_000 }, async () => {
    await using resources = new AsyncDisposableStack();
    const runner = createChromiumRunner({ executablePath: process.env.CHROME });
    resources.defer(() => runner.close());
    const { run } = await openHub(resources, { runner });
    const shown = await run(`run-ts -e 'for (let i = 0; i < 50000; i++) console.log("row " + i)' | python -c '
import sys
for line in sys.stdin: print(line.split()[1])' | run-ts -e 'const all = stdin.trim().split("\\n"); console.log(all.length, all.at(-1))'`);
    assert.match(shown, /50000 49999/);
});

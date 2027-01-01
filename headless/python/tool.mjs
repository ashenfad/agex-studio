// `run_python`, beside `run_ts`: code on the same Python as `python` in the
// terminal, with no quoting, and its last line's value shown.
import { posix } from "node:path";
import { CODE_TIMEOUT } from "../../src/lib/abilities.js";

const DESCRIPTION = `\
Run Python on this computer's Python, with numpy, pandas, pyarrow, matplotlib, plotly and openpyxl. A last line that is an expression shows its value, as in a notebook; use print() for the rest. Variables don't last between calls: keep what a later call needs in the cache or a file. The code starts at /workspace, or in \`cwd\`.
- files: open() and pandas read and write the workspace's files
- cache: a persistent dict for DATA, the same one run_ts and apps have: cache["totals"] = {...}, cache.get("totals"), "totals" in cache. It keeps numbers, text, bytes, dates, lists, dicts, sets, numpy arrays, DataFrames and Series of up to 32 MB, not other objects. Only Python can read a DataFrame, a Series or an array of more than one dimension, so give run_ts or an app df.to_dict("records")
- db: the app's database: db.query(sql, params) gives rows as dicts, with no await; db.transaction and db.tables too
- ui: ui["name"] = value shows a Plotly or matplotlib figure, a DataFrame or cards, and the result gives the path to embed
- your own modules import by their path from /workspace, where they use \`from host import cache, db\`
- no network (fetch with curl or run_ts first), no subprocess and no pip; each call stops after ${CODE_TIMEOUT}s of its own time

Keep related calculations together. Wait for results before issuing dependent calls.`;

/** Printed, these would read as the lines that name the charts. */
const UI_LINE = /^(?=\[ui (?:artifacts|note):)/gm;

/** @param {string} text @param {boolean} [isError] @returns {import("@agex-ts/world").ToolOutput} */
const said = (text, isError = false) => ({ text, images: [], isError });

/** @param {import("./program.mjs").Outcome} out */
function shown({ stdout, stderr, exit, error, cut, notes }) {
    const printed = new TextDecoder().decode(stdout).replace(/\n+$/, "");
    const parts = [printed, error && `[error]\n${error}`, !error && exit && `[exit code ${exit}]`, stderr.trim() && `[stderr]\n${stderr.trimEnd()}`, cut && "[output truncated]"];
    return [...parts.filter(Boolean).map((part) => /** @type {string} */ (part).replace(UI_LINE, " ")), notes].filter(Boolean).join("\n") || "(no output; success)";
}

/**
 * @param {{
 *   python: Pick<import("./program.mjs").Python, "run">,
 *   db?: (ws: import("@agex-ts/world").Workspace) => import("./program.mjs").Database,
 * }} options `db` gives a workspace's database.
 * @returns {import("@agex-ts/world").Tool}
 */
export function pythonTool({ python, db }) {
    return {
        name: "run_python",
        description: DESCRIPTION,
        parameters: { type: "object", properties: { code: { type: "string" }, cwd: { type: "string" } }, required: ["code"], additionalProperties: false },
        summary: ({ code }) => String(code),
        writes: true,
        async call({ code, cwd }, { ws, signal } = {}) {
            if (!ws || !signal) throw new Error("run_python needs a session to work on");
            if (typeof code !== "string") return said("run_python needs `code`, as text", true);
            const { fs } = ws.files;
            const at = posix.resolve(ws.root, typeof cwd === "string" ? cwd : "");
            if (!await fs.isDir(at)) return said(`cwd: no such directory: ${cwd}`, true);
            try {
                const out = await python.run({ code: new TextEncoder().encode(code), stdin: new Uint8Array(), cwd: at, argv: [""], tool: true }, { fs, db: db?.(ws), cache: ws.cache, signal });
                return said(shown(out), out.exit !== 0);
            } catch (error) {
                // A stop is told by whoever stopped it.
                if (signal.aborted) throw error;
                return said(`[error]\n${error.message}`, true);
            }
        },
    };
}

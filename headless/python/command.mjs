// `python` in a session's terminal, beside `curl`.
import { posix } from "node:path";
import { describeFsError } from "@agex-ts/termish";
import { commandFactory } from "@agex-ts/world";

/** Output longer than this may be cut before what follows it is read. */
const LONG = 20_000;
/** Printed, it would read as the line that names the charts. */
const UI_LINE = /^(?=\[ui (?:artifacts|note):)/gm;

const DESCRIPTION = "python FILE [args...], python -c CODE or python - runs a Python script on this computer's Python, with numpy, pandas, pyarrow, matplotlib, plotly and openpyxl. "
    + "It reads and writes the workspace's files with open() and pandas, and takes piped input on sys.stdin. "
    + "`from host import db` is the app's database: db.query(sql, params) gives rows as dicts, with no await; db.transaction and db.tables too. `cache`, a dict, is the one run_python has. "
    + "Set ui[\"name\"] = value to show a Plotly or matplotlib figure or a DataFrame. "
    + "No network (fetch with curl first), no subprocess and no pip.";

/** @param {string} stderr */
const usage = (stderr) => ({ exitCode: 2, stderr });

/**
 * @param {{
 *   python: Pick<import("./program.mjs").Python, "run">,
 *   db?: (ws: import("@agex-ts/world").Workspace) => import("./program.mjs").Database,
 *   kept?: boolean,
 * }} options `db` gives a workspace's database. `kept` is false where the
 *   files it writes are dropped, so its charts can't be shown.
 * @returns {Record<string, import("@agex-ts/world").CommandFactory>}
 */
export function pythonCommands({ python, db, kept = true }) {
    /** @type {Parameters<typeof commandFactory>[0]} */
    const make = ({ ws }) => async ({ args, stdin, stdout, fs, signal, agentSink }) => {
        const [source, ...rest] = args;
        const cwd = fs.getcwd();
        const script = { code: stdin.bytes, stdin: new Uint8Array(), cwd, argv: args.length ? args : [""] };
        if (source === "-c") {
            const [code, ...argv] = rest;
            if (code === undefined) return usage("python: -c needs code");
            Object.assign(script, { code: new TextEncoder().encode(code), stdin: stdin.bytes, argv: ["-c", ...argv] });
        } else if (source === undefined || source === "-") {
            if (!stdin.text().trim()) return usage("python: no code (use a file, -c CODE or stdin)");
        } else if (source.startsWith("-")) {
            return usage(`python: ${source} isn't supported (use a file, -c CODE or -)`);
        } else {
            const file = posix.resolve(cwd, source);
            try { Object.assign(script, { code: await fs.read(file), stdin: stdin.bytes, file }); }
            catch (error) { return usage(`python: can't open ${source}: ${describeFsError(error)}`); }
        }
        try {
            const out = await python.run(script, { fs, db: db?.(ws), cache: ws.cache, signal });
            const notes = out.notes.split("\n").filter((line) => line && (kept || !line.startsWith("[ui artifacts:"))).join("\n");
            const warnings = (out.stderr + out.error).trimEnd();
            // The line that names its charts is for the agent, never for what reads its output next.
            if (!notes || !agentSink) {
                stdout.writeBytes(out.stdout);
                return { exitCode: out.exit, stderr: [warnings, notes].filter(Boolean).join("\n") };
            }
            const text = new TextDecoder().decode(out.stdout).replace(UI_LINE, " ");
            const ended = !text || text.endsWith("\n") ? text : `${text}\n`;
            stdout.write(text.length > LONG ? `${notes}\n${text}` : `${ended}${notes}\n`);
            return { exitCode: out.exit, stderr: warnings };
        } catch (error) {
            return signal.aborted ? { exitCode: 130, stderr: "cancelled" } : { exitCode: 1, stderr: error.message };
        }
    };
    return { python: commandFactory(make, { description: DESCRIPTION }), python3: commandFactory(make) };
}

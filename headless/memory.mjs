// Where the Hub's memory goes, its browsers' above all: read from the
// system, and kept in a small log beside the store, for `cli.mjs memory`
// to sum up. The log has sizes and sessions' names, and never leaves here.
import { execFile } from "node:child_process";
import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const MINUTE = 60_000;
const FILE = "memory.jsonl";
const OLD = "memory.old.jsonl";
/** The log is at most two files of this size. */
const FILE_MAX = 4_000_000;

/** What a process holds and the most it ever held, in bytes.
 * @typedef {{ now: number, peak: number }} Held */
/** @typedef {{ at: string, kind: string, [key: string]: any }} Entry */

/**
 * What each process holds, those that are gone left out. A Mac's own
 * `footprint` counts what's compressed, swapped out or on the graphics
 * chip, which `ps` doesn't: it can say 40 MB of 5 GB.
 *
 * @param {number[]} pids @returns {Promise<Map<number, Held>>}
 */
export async function heldBy(pids) {
    /** @type {Map<number, Held>} */
    const held = new Map();
    if (!pids.length) return held;
    if (process.platform === "darwin") {
        // It says which are gone and fails, having told of the others.
        const { stdout } = await run("/usr/bin/footprint", ["-f", "bytes", "--noCategories", ...pids.map(String)], { timeout: 10_000, maxBuffer: 10_000_000 }).catch((error) => error);
        readFootprints(String(stdout ?? ""), held);
    } else if (process.platform === "linux") {
        await Promise.all(pids.map(async (pid) => {
            const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
            const kb = (/** @type {string} */ name) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(status)?.[1] ?? 0);
            const now = (kb("RssAnon") + kb("RssShmem") + kb("VmSwap")) * 1024;
            if (now) held.set(pid, { now, peak: Math.max(now, kb("VmHWM") * 1024) });
        }));
    }
    return held;
}

/** @param {string} text what `footprint` says @param {Map<number, Held>} [held] */
export function readFootprints(text, held = new Map()) {
    let pid = 0;
    for (const line of text.split("\n")) {
        const process = /\[(\d+)\]:.*Footprint: (\d+) B/.exec(line);
        if (process) {
            pid = Number(process[1]);
            held.set(pid, { now: Number(process[2]), peak: Number(process[2]) });
        }
        const peak = /phys_footprint_peak: (\d+) B/.exec(line);
        if (peak && held.has(pid)) held.get(pid).peak = Math.max(held.get(pid).now, Number(peak[1]));
    }
    return held;
}

/** The browsers started by this process, each with its processes.
 *  @returns {Promise<{ pid: number, command: string, pids: number[] }[]>} */
async function browsers() {
    const { stdout } = await run("ps", ["-axww", "-o", "pid=,ppid=,command="], { timeout: 10_000, maxBuffer: 50_000_000 }).catch(() => ({ stdout: "" }));
    return browsersIn(stdout, process.pid);
}

/** @param {string} ps @param {number} root */
export function browsersIn(ps, root) {
    const all = ps.split("\n").flatMap((line) => {
        const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
        return pid ? [{ pid: Number(pid), parent: Number(parent), command }] : [];
    });
    /** @param {number} pid @returns {number[]} */
    const within = (pid) => [pid, ...all.filter(({ parent }) => parent === pid).flatMap((child) => within(child.pid))];
    return all.filter(({ parent, command }) => parent === root && /--user-data-dir=/.test(command))
        .map(({ pid, command }) => ({ pid, command, pids: within(pid) }));
}

/** The log. Nothing waits for it or fails with it. */
export class MemoryLog {
    #directory;
    #size = -1;
    #writing = Promise.resolve();

    /** @param {string} directory the Hub's */
    constructor(directory) {
        this.#directory = directory;
    }

    /** @param {string} kind @param {Record<string, unknown>} entry */
    write(kind, entry) {
        const line = JSON.stringify({ at: new Date().toISOString(), kind, ...entry }) + "\n";
        this.#writing = this.#writing.then(async () => {
            const file = join(this.#directory, FILE);
            if (this.#size < 0) this.#size = await stat(file).then(({ size }) => size, () => 0);
            if (this.#size + line.length > FILE_MAX) {
                await rename(file, join(this.#directory, OLD)).catch(() => {});
                this.#size = 0;
            }
            await appendFile(file, line, { mode: 0o600 });
            this.#size += Buffer.byteLength(line);
        }).catch((error) => console.warn("Hub: memory log not written:", error.message));
    }

    /** Once all of it is written. */
    close() {
        return this.#writing;
    }
}

/**
 * Logs what the Hub and each of its browsers hold: every minute while it's
 * `busy`, and every quarter of an hour otherwise.
 *
 * @param {{ log: Pick<MemoryLog, "write">, names: () => Map<number, string>, state: () => { busy: boolean, [key: string]: unknown },
 *   every?: number, quiet?: number }} options `names` has the browsers known by pid
 * @returns {() => void} to stop
 */
export function watchMemory({ log, names, state, every = MINUTE, quiet = 15 }) {
    let skipped = quiet;
    let looking = false;
    const look = async () => {
        const now = state();
        if (looking || (!now.busy && ++skipped < quiet)) return;
        skipped = 0;
        looking = true;
        try {
            const mine = await browsers();
            const held = await heldBy([process.pid, ...mine.flatMap(({ pids }) => pids)]);
            const known = names();
            const { heapUsed, external } = process.memoryUsage();
            log.write("hub", {
                ...now, hub: held.get(process.pid)?.now ?? null, heap: heapUsed, external,
                browsers: mine.map(({ pid, command, pids }) => ({
                    name: known.get(pid) ?? (command.includes("--load-extension=") ? "own" : "connections"),
                    held: pids.reduce((sum, one) => sum + (held.get(one)?.now ?? 0), 0),
                })),
            });
        } catch (error) {
            console.warn("Hub: memory not read:", error.message);
        } finally { looking = false; }
    };
    const timer = setInterval(() => void look(), every);
    timer.unref();
    return () => clearInterval(timer);
}

/** The log's entries, oldest first. @param {string} directory @returns {Promise<Entry[]>} */
export async function readMemoryLog(directory) {
    const files = await Promise.all([OLD, FILE].map((name) => readFile(join(directory, name), "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
    })));
    return files.join("").split("\n").flatMap((line) => {
        // The last may be half written.
        try { return line ? [JSON.parse(line)] : []; } catch { return []; }
    });
}

const NAMES = { tests: "App tests", code: "Code and images", own: "The Hub’s browser", connections: "Device connections" };
const WHY = { idle: "nothing left to do", large: "grown too large", stopping: "the Hub stopped", ended: "it ended by itself" };

const size = (/** @type {number | null | undefined} */ bytes) => bytes == null ? "?" : Math.abs(bytes) < 999.5e6 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
const change = (/** @type {number} */ bytes) => (bytes < 0 ? "−" : "+") + size(Math.abs(bytes));
const when = (/** @type {string} */ at) => new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** What a test added, once closed. @param {Entry} test */
const added = ({ before, after }) => (after ?? 0) - (before ?? 0);

/** The log in a few lines a person can read. @param {Entry[]} entries */
export function summary(entries) {
    if (!entries.length) return "Nothing recorded yet. The Hub records its memory while it runs.";
    /** @param {string} kind */
    const of = (kind) => entries.filter((entry) => entry.kind === kind);
    const lines = [`From ${when(entries[0].at)} to ${when(entries.at(-1).at)}`];

    const readings = of("hub");
    const last = readings.at(-1);
    if (last) {
        const most = Math.max(...readings.map(({ hub }) => hub ?? 0));
        lines.push("", `At ${when(last.at)}`, `  The Hub itself: ${size(last.hub)} (at most ${size(most)})`);
        for (const { name, held } of last.browsers) {
            const top = Math.max(...readings.flatMap(({ browsers }) => browsers.filter((/** @type {any} */ one) => one.name === name).map((/** @type {any} */ one) => one.held)));
            lines.push(`  ${NAMES[/** @type {"own"} */ (name)] ?? name}: ${size(held)} (at most ${size(top)})`);
        }
    }

    const tests = of("test").filter(({ after }) => after != null);
    // Only then is none of it a page's: the next test's may be open already.
    const empty = tests.filter(({ open }) => !open).sort((a, b) => b.after - a.after)[0];
    if (empty) lines.push("", `With no app test open, their browser held at most ${size(empty.after)}, after ${empty.session || "?"} at ${when(empty.at)}`);
    const jumps = tests.filter((test) => added(test) > 50e6).sort((a, b) => added(b) - added(a)).slice(0, 10);
    if (tests.length) lines.push("", jumps.length ? `App tests that added the most graphics memory, of ${tests.length}` : `None of ${tests.length} app tests added more than 50 MB`);
    for (const test of jumps) {
        const canvases = test.canvases ? `, ${test.canvases} 3D ${test.canvases === 1 ? "canvas" : "canvases"} up to ${test.largest}` : "";
        const beside = test.open ? `, with ${test.open} ${test.open === 1 ? "page" : "pages"} still open` : "";
        lines.push(`  ${when(test.at)}  ${change(added(test))} to ${size(test.after)}  ${test.session || "?"}: ${test.seconds}s${test.ahead ? test.used ? ", set up ahead" : ", set up ahead and not used" : ""}${canvases}${beside}`);
    }

    const closed = of("closed").filter(({ why }) => why !== "stopping").slice(-10);
    if (closed.length) lines.push("", "Browsers closed");
    for (const { at, name, why, freed, pages, minutes } of closed) {
        lines.push(`  ${when(at)}  ${NAMES[/** @type {"own"} */ (name)] ?? name}: ${size(freed)} freed, ${WHY[/** @type {"idle"} */ (why)] ?? why}, after ${pages} ${pages === 1 ? "page" : "pages"} in ${minutes} min`);
    }

    const parts = of("breakdown").at(-1);
    if (parts) {
        lines.push("", `What Chromium says it held at ${when(parts.at)}, in ${NAMES[/** @type {"own"} */ (parts.name)] ?? parts.name}`);
        for (const [name, bytes] of parts.parts) lines.push(`  ${size(bytes)}  ${name}`);
    }
    return lines.join("\n");
}

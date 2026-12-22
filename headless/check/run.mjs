// pnpm hub:check [name...]: every check of the Hub and the Studio connected
// to it, or the ones named, on a build of its own. `dist` is left alone.
//   --jobs N   how many run at once    --list   their names
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { glob, mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const test = (...files) => ["--test", ...files];

const vitest = ["node_modules/vitest/vitest.mjs", "run", "headless/browser"];

/** Each check: what node runs, one after another. Slowest first, so none
 *  starts late and keeps the rest waiting. @type {Record<string, string[][]>} */
const checks = {
    "browser-pages": [[...vitest, "-t", "real pages"]],
    browser: [[...vitest, "-t", "^(?!.*real pages)"]],
    pairing: [test("headless/pairing/studio-check.mjs")],
    app: [["headless/app-check.mjs"]],
    sessions: [["headless/sessions-check.mjs"]],
    calls: [["headless/calls-check.mjs"]],
    delegates: [["headless/delegates-check.mjs"]],
    models: [test("headless/providers/studio.mjs")],
    replicas: [["headless/replicas-check.mjs"]],
    studio: [["headless/studio-check.mjs"]],
    // One after another, since each starts a development server and they share its cache.
    development: [["headless/integration.mjs"], ["headless/spoke/check.mjs"], ["scripts/reconnect.mjs"]],
    calendar: [["scripts/calendar.mjs"]],
    "hub-calendar": [test("headless/apps/calendar.mjs")],
    offline: [["scripts/check-offline.mjs"]],
    world: [test("headless/world-check.mjs")],
    worker: [test("headless/chromium/check.mjs")],
    recovery: [test("headless/recovery-test/check.mjs")],
    "schedule-recovery": [test("headless/schedule-recovery/check.mjs")],
    cli: [test("headless/cli-check.mjs")],
    schedule: [test("headless/schedule-check.mjs")],
    manage: [test("headless/manage-check.mjs")],
    providers: [test("headless/providers/runtime-check.mjs")],
    apps: [test("headless/apps/test.mjs")],
    shell: [["scripts/check-hub-shell.mjs"]],
    rtc: [test("headless/pairing/rtc-check.mjs")],
    listener: [test("headless/pairing/listener-check.mjs")],
    runtime: [test("headless/runtime-check.mjs")],
    store: [test("headless/store-check.mjs")],
};

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { jobs: { type: "string" }, list: { type: "boolean" } },
});

function stop(message) {
    console.error(message);
    process.exit(2);
}

if (values.list) {
    console.log(Object.keys(checks).join("\n"));
    process.exit();
}
const unknown = positionals.filter(name => !Object.hasOwn(checks, name));
if (unknown.length) stop(`No check named ${unknown.join(", ")}. There are ${Object.keys(checks).join(", ")}.`);

// A check nobody runs says nothing.
const listed = new Set(Object.values(checks).flat(2));
const forgotten = [];
for await (const file of glob(["headless/**/*check.mjs", "scripts/check-*.mjs"])) if (!listed.has(file)) forgotten.push(file);
if (forgotten.length) stop(`Add ${forgotten.join(", ")} to headless/check/run.mjs.`);

const chrome = process.env.CHROME || chromium.executablePath();
if (!existsSync(chrome)) stop(`No browser at ${chrome}. Run: pnpm exec playwright install chromium`);

const jobs = Number(values.jobs ?? Math.max(1, Math.floor(availableParallelism() / 2)));
if (!Number.isInteger(jobs) || jobs < 1) stop("--jobs takes a whole number from 1");

const built = await mkdtemp(join(tmpdir(), "studio-build-"));
const env = { ...process.env, CHROME: chrome, STUDIO_DIST: built };
const running = new Set();
// Longer than the slowest takes on a busy machine.
const LIMIT = 5 * 60_000;

/** @returns {Promise<{ ok: boolean, output: string }>} */
function node(args) {
    const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    running.add(child);
    let output = "";
    child.stdout.on("data", bytes => { output += bytes; });
    child.stderr.on("data", bytes => { output += bytes; });
    const late = setTimeout(() => {
        output += `\nStopped after ${LIMIT / 60_000} minutes.`;
        child.kill("SIGKILL");
    }, LIMIT);
    return new Promise(resolve => child.on("close", code => {
        clearTimeout(late);
        running.delete(child);
        resolve({ ok: code === 0, output });
    }));
}

process.once("SIGINT", async () => {
    for (const child of running) child.kill();
    await rm(built, { recursive: true, force: true });
    process.exit(130);
});

const seconds = since => ((performance.now() - since) / 1000).toFixed(1) + " s";
const failed = [];
try {
    const began = performance.now();
    const build = await node(["node_modules/vite/bin/vite.js", "build", "--logLevel", "warn"]);
    if (!build.ok) throw new Error("The build failed\n" + build.output);
    console.log(`built in ${seconds(began)}`);

    const waiting = Object.keys(checks).filter(name => !positionals.length || positionals.includes(name));
    const total = waiting.length;
    await Promise.all(Array.from({ length: jobs }, async () => {
        for (let name; name = waiting.shift();) {
            const since = performance.now();
            let output = "", ok = true;
            for (const args of checks[name]) {
                const result = await node(args);
                output += result.output;
                if (!(ok = result.ok)) break;
            }
            console.log(`${ok ? "ok  " : "FAIL"} ${name} ${seconds(since)}`);
            if (ok) continue;
            failed.push(name);
            console.log(output.trimEnd().replace(/^/gm, "     "));
        }
    }));
    console.log(failed.length ? `${failed.length} of ${total} failed: ${failed.join(", ")}` : `All ${total} passed in ${seconds(began)}.`);
} finally {
    await rm(built, { recursive: true, force: true });
}
process.exit(failed.length ? 1 : 0);

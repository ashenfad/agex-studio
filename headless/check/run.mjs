// pnpm hub:check [name...]: every check of the Hub and the Studio connected
// to it, or the ones named, on a build of its own. `dist` is left alone.
//   --jobs N   how many run at once    --list   their names
//   --part 1/3   the first of three shares, as CI's machines take them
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
    pairing: [test("headless/pairing/studio-check.mjs")],
    "browser-acting": [[...vitest, "-t", "real pages acting"]],
    "browser-pages": [[...vitest, "-t", "real pages (?!acting)"]],
    browser: [[...vitest, "-t", "^(?!.*real pages)"]],
    browsing: [["headless/browsing-check.mjs"]],
    cli: [test("headless/cli-check.mjs")],
    delegates: [["headless/delegates-check.mjs"]],
    away: [["headless/away-check.mjs"]],
    studio: [["headless/studio-check.mjs"]],
    app: [["headless/app-check.mjs"]],
    calendar: [["scripts/calendar.mjs"]],
    "hub-calendar": [test("headless/apps/calendar.mjs")],
    sessions: [["headless/sessions-check.mjs"]],
    world: [test("headless/world-check.mjs")],
    offline: [["scripts/check-offline.mjs"]],
    calls: [["headless/calls-check.mjs"]],
    live: [["headless/live-check.mjs"]],
    fullscreen: [["headless/fullscreen-check.mjs"]],
    places: [["headless/places-check.mjs"]],
    reading: [["headless/reading-check.mjs"]],
    catchup: [["headless/catchup-check.mjs"]],
    "reload-catchup": [["headless/reload-catchup-check.mjs"]],
    replicas: [["headless/replicas-check.mjs"]],
    models: [test("headless/providers/studio.mjs")],
    worker: [test("headless/chromium/check.mjs")],
    rtc: [test("headless/pairing/rtc-check.mjs")],
    recovery: [test("headless/recovery-test/check.mjs")],
    shell: [["scripts/check-shell.mjs"]],
    manage: [test("headless/manage-check.mjs")],
    apps: [test("headless/apps/test.mjs")],
    python: [test("headless/python-check.mjs")],
    services: [test("headless/services-check.mjs")],
    schedule: [test("headless/schedule-check.mjs")],
    "schedule-recovery": [test("headless/schedule-recovery/check.mjs")],
    providers: [test("headless/providers/runtime-check.mjs")],
    listener: [test("headless/pairing/listener-check.mjs")],
    runtime: [test("headless/runtime-check.mjs")],
    store: [test("headless/store-check.mjs")],
    compact: [test("headless/compact-check.mjs")],
    publish: [test("headless/publish-check.mjs")],
};
/** Those that open the pages `scripts/offline.mjs` builds. */
const onShells = ["pairing", "calendar", "hub-calendar", "offline"];

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { jobs: { type: "string" }, part: { type: "string" }, list: { type: "boolean" } },
});

function stop(message) {
    console.error(message);
    process.exit(2);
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

// One part of them all, for a machine that shares the work with others.
// Dealt to and fro down the list, so each part has its share of the slow.
const [part, parts] = (values.part ?? "1/1").split("/").map(Number);
if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts)) stop("--part takes one like 1/3");
const waiting = Object.keys(checks).filter((name, at) => (!positionals.length || positionals.includes(name))
    && (Math.floor(at / parts) % 2 ? parts - at % parts : at % parts + 1) === part);

if (values.list) {
    console.log(waiting.join("\n"));
    process.exit();
}

const built = await mkdtemp(join(tmpdir(), "studio-build-"));
const shells = join(built, "shells");
const env = { ...process.env, CHROME: chrome, STUDIO_DIST: join(built, "dist"), STUDIO_SHELLS: shells };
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
    const builds = await Promise.all([
        node(["node_modules/vite/bin/vite.js", "build", "--logLevel", "warn"]),
        ...(waiting.some(name => onShells.includes(name)) ? [node(["scripts/offline.mjs", shells])] : []),
    ]);
    for (const build of builds) if (!build.ok) throw new Error("The build failed\n" + build.output);
    console.log(`built in ${seconds(began)}`);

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

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CHATGPT_SIGN_IN, createRegistry, openaiKey } from "./providers/registry.mjs";
import { chatgptCommand, openChatGPT } from "./providers/chatgpt.mjs";
import { ScriptedProvider } from "agex-ts";
import { isDomain } from "../src/lib/site-grants.js";
import { HUB_NAME_LIMIT } from "../src/lib/hub/identity.js";
import { createChromiumRunner } from "./chromium/index.js";
import { compactHub } from "./compact.mjs";
import { createManagedBrowser } from "./browser/index.js";
import { adRules } from "./browser/ad-rules.js";
import { hasScreen } from "./browser/own-browser.js";
import { ghToken } from "./github.mjs";
import { startPairing } from "./pairing/listener.mjs";
import { historyDays } from "./expiry.mjs";
import { listenHub } from "./transport/server.mjs";
import { MemoryLog, readMemoryLog, summary, watchMemory } from "./memory.mjs";
import { Python } from "./python/program.mjs";
import { findPython, installPython } from "./python/setup.mjs";
import { openRuntime } from "./runtime.mjs";
import { openHubStore, privateDirectory, readConfig } from "./store.mjs";

const usage = `init NAME [--dir PATH]
chatgpt login|status|logout [--dir PATH]
compact [--dir PATH]
memory [--dir PATH]
python install [--dir PATH]
serve --origin ORIGIN [--dir PATH] [--port PORT] [--site DOMAIN ...] [--share-db SESSION ...] [--no-window] [--no-ad-blocker] [--scripted]`;

/**
 * @typedef {{ command: "init", directory: string, name: string }
 *   | { command: "chatgpt", directory: string, action: string, name?: undefined }
 *   | { command: "memory", directory: string, name?: undefined }
 *   | { command: "compact", directory: string, name?: undefined }
 *   | { command: "python", directory: string, name?: undefined }
 *   | { command: "serve", directory: string, origin: string, port: number, allowedSites: string[], shared: string[], window: boolean, adBlocker: boolean, scripted: boolean, name?: undefined }
 * } Options
 */

/** @param {string[]} argv @returns {Options} */
export function options([command, ...args]) {
    const dir = /** @type {{ type: "string", multiple: false, default: string }} */ ({ type: "string", default: join(homedir(), ".studio-hub") });
    if (command === "init") {
        const { values, positionals } = parseArgs({ args, options: { dir }, allowPositionals: true });
        const name = positionals[0]?.trim();
        if (!values.dir || !name || name.length > HUB_NAME_LIMIT || /[\x00-\x1f\x7f]/.test(name) || positionals.length !== 1) throw new Error(usage);
        return { command, directory: values.dir, name };
    }
    if (command === "chatgpt") {
        const { values, positionals } = parseArgs({ args, options: { dir }, allowPositionals: true });
        const [action] = positionals;
        if (!values.dir || positionals.length !== 1 || !["login", "status", "logout"].includes(action)) throw new Error(usage);
        return { command, directory: values.dir, action };
    }
    if (command === "python") {
        const { values, positionals } = parseArgs({ args, options: { dir }, allowPositionals: true });
        if (!values.dir || positionals.join() !== "install") throw new Error(usage);
        return { command, directory: values.dir };
    }
    if (command === "compact" || command === "memory") {
        const { values } = parseArgs({ args, options: { dir } });
        if (!values.dir) throw new Error(usage);
        return { command, directory: values.dir };
    }
    if (command !== "serve") throw new Error(usage);
    const { values } = parseArgs({ args, options: {
        dir,
        origin: { type: "string" },
        port: { type: "string", default: "0" },
        site: { type: "string", multiple: true, default: [] },
        "share-db": { type: "string", multiple: true, default: [] },
        "no-window": { type: "boolean", default: false },
        "no-ad-blocker": { type: "boolean", default: false },
        scripted: { type: "boolean", default: false },
    }});
    const { origin, port, site, scripted } = values;
    if (!values.dir || !origin || !/^\d+$/.test(port) || Number(port) > 65535 || !site.every(isDomain)) throw new Error(usage);
    const parsed = URL.parse(origin);
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin) {
        throw new Error("Expected an exact HTTP(S) Studio origin");
    }
    return { command, directory: values.dir, origin, port: Number(port), allowedSites: site, shared: values["share-db"], window: !values["no-window"] && hasScreen(), adBlocker: !values["no-ad-blocker"], scripted };
}

/** @param {readonly import("@agex-ts/world/conformance").Sent[]} sent @returns {import("@agex-ts/world/conformance").ModelStep} */
function demo(sent) {
    const [role, input] = sent.at(-1) ?? [];
    /** @type {import("@agex-ts/world/conformance").ModelStep} */
    const step = { kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0 };
    if (role === "user" && input === "schedule demo") {
        const command = `ws-at --late 1m +15s 'ws-wake "Studio reminder"'`;
        return { ...step, tool_calls: [{ name: "terminal", args: { command } }] };
    }
    if (role === "user" && input.includes("Studio reminder")) {
        return { ...step, text: "The Hub delivered your scheduled reminder." };
    }
    if (role === "user" && input === "demo") {
        const code = 'if (!await fs.exists("hello.txt")) await fs.write("hello.txt", "hello from Chromium"); return 42';
        return { ...step, tool_calls: [{ name: "run_ts", args: { code } }] };
    }
    return { ...step, text: role === "tool" ? input : "Hello from the headless Hub." };
}

/** @param {string} directory */
async function compact(directory) {
    const runner = createChromiumRunner({ executablePath: process.env.CHROME });
    const mb = (/** @type {number} */ bytes) => `${Math.round(bytes / 1e6).toLocaleString("en-US")} MB`;
    try {
        console.log("Compacting the Hub’s store. This can take a few minutes.");
        const { sessions, whole, before, after, backup } = await compactHub(directory, runner);
        console.log(`${sessions} ${sessions === 1 ? "session" : "sessions"} compacted: ${mb(before)} is now ${mb(after)}.`);
        if (whole.length) console.log(`Left as they were, with work unfinished: ${whole.join(", ")}`);
        console.log(`The store as it was is in ${backup}. Delete it once you’ve seen the Hub is fine.`);
    } finally {
        await runner.close();
    }
}

/** @param {string[]} argv */
export async function main(argv) {
    const opts = options(argv);
    if (opts.command === "compact") return compact(opts.directory);
    // Beside what a running Hub uses, which it doesn't touch.
    if (opts.command === "python") return installPython(opts.directory);
    // Only reads, so the Hub may be running.
    if (opts.command === "memory") return console.log(summary(await readMemoryLog(opts.directory)));
    // chatgpt.json is replaced atomically. Status reads it without
    // opening the workspace, renewing a token or competing for the lock.
    if (opts.command === "chatgpt" && opts.action === "status") {
        const directory = await privateDirectory(opts.directory);
        const { providers } = await readConfig(directory);
        console.log(providers.CHATGPT_ENABLED === "true" ? "ChatGPT enabled in .env." : "ChatGPT disabled in .env.");
        return chatgptCommand(directory, "status");
    }
    const hub = await openHubStore(opts.directory, { init: opts.command === "init", name: opts.name });
    try {
        if (opts.command === "init") {
            const ws = await hub.store.open("home", { root: "/workspace" });
            await ws.close();
            console.log(JSON.stringify(hub.identity));
            return;
        }

        if (opts.command === "chatgpt") {
            await chatgptCommand(hub.directory, opts.action);
            return;
        }
        if (typeof AsyncDisposableStack === "undefined") throw new Error("Serve requires Node 24 or newer");
        const { providers, phonicKey, nuanceKey, gistToken, historyDays: days, ...config } = await readConfig(hub.directory);
        if (opts.shared.length && !config.signalRepo) throw new Error("--share-db requires HUB_SIGNAL_REPO");
        const executablePath = process.env.CHROME;
        // Serve requires Node 24. Release resources in reverse startup
        // order even if a later step fails, or a client stays connected.
        const resources = new AsyncDisposableStack();
        const stop = Promise.withResolvers();
        process.on("SIGINT", stop.resolve);
        process.on("SIGTERM", stop.resolve);
        try {
            const log = new MemoryLog(hub.directory);
            resources.defer(() => log.close());
            const runner = createChromiumRunner({ executablePath, log });
            resources.defer(() => runner.close());
            /** @type {ScriptedProvider | undefined} */
            let model;
            /** @type {import("./providers/registry.mjs").Registry | undefined} */
            let registry;
            if (opts.scripted) {
                model = new ScriptedProvider(demo);
            } else {
                const enabled = providers.CHATGPT_ENABLED === "true";
                const plan = enabled ? await openChatGPT(hub.directory) : null;
                if (plan) resources.defer(() => plan.close());
                registry = createRegistry(providers, { plan, fitImage: runner.fitImage });
                // The other providers still work, so start without it.
                if (enabled && !plan) console.warn(CHATGPT_SIGN_IN);
            }
            const browser = createManagedBrowser({ executablePath, log, directory: hub.directory, window: opts.window, adRules: opts.adBlocker ? adRules : undefined });
            resources.defer(() => browser.close());
            const installed = await findPython(hub.directory);
            const python = installed && new Python(installed);
            if (python) resources.defer(() => python.close());
            // A port or origin error must not launch unattended work.
            const runtime = await openRuntime({
                ...hub, model, registry, runner, browser, python, phonicKey, nuanceKey, gistToken: async () => gistToken?.trim() || ghToken(),
                historyDays: historyDays(days), openaiKey: opts.scripted ? undefined : openaiKey(providers), allowedSites: opts.allowedSites, scheduling: { deferStart: true },
            });
            resources.defer(() => runtime.close());
            const token = randomBytes(32).toString("base64url");
            const server = await listenHub({
                serve: (port) => runtime.serve(port), origin: opts.origin, token, port: opts.port,
            });
            resources.defer(() => server.close());
            if (config.signalRepo) {
                resources.defer(await startPairing({ hub, config, runtime, sessions: opts.shared, executablePath }));
            }
            runtime.start();
            resources.defer(watchMemory({
                log, names: () => new Map([...runner.pids, ...browser.pids]),
                state: () => ({ busy: runtime.studio.busy() || runtime.clock.busy, sessions: runtime.studio.size() }),
            }));
            console.log(JSON.stringify({ url: server.url, token }));
            await stop.promise;
        } finally {
            process.off("SIGINT", stop.resolve);
            process.off("SIGTERM", stop.resolve);
            await resources.disposeAsync();
        }
    } finally {
        hub.close();
    }
}

if (import.meta.main) {
    main(process.argv.slice(2)).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

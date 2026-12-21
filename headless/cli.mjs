import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { ScriptedProvider } from "agex-ts";
import { isDomain } from "../src/lib/site-grants.js";
import { HUB_NAME_LIMIT } from "../src/lib/hub/identity.js";
import { createChromiumRunner } from "./chromium/index.js";
import { createManagedBrowser } from "./browser/index.js";
import { startPairing } from "./pairing/listener.mjs";
import { listenHub } from "./transport/server.mjs";
import { openRuntime } from "./runtime.mjs";
import { openHubStore, readConfig } from "./store.mjs";

const usage = `init NAME [--dir PATH]
serve --origin ORIGIN [--dir PATH] [--port PORT] [--site DOMAIN ...] [--share-db SESSION ...] [--scripted]`;

export function options([command, ...args]) {
    const dir = { type: "string", default: join(homedir(), ".studio-hub") };
    if (command === "init") {
        const { values, positionals } = parseArgs({ args, options: { dir }, allowPositionals: true });
        const name = positionals[0]?.trim();
        if (!values.dir || !name || name.length > HUB_NAME_LIMIT || /[\x00-\x1f\x7f]/.test(name) || positionals.length !== 1) throw new Error(usage);
        return { command, directory: values.dir, name };
    }
    if (command !== "serve") throw new Error(usage);
    const { values } = parseArgs({ args, options: {
        dir,
        origin: { type: "string" },
        port: { type: "string", default: "0" },
        site: { type: "string", multiple: true, default: [] },
        "share-db": { type: "string", multiple: true, default: [] },
        scripted: { type: "boolean", default: false },
    }});
    const { origin, port, site, scripted } = values;
    if (!values.dir || !origin || !/^\d+$/.test(port) || Number(port) > 65535 || !site.every(isDomain)) throw new Error(usage);
    const parsed = URL.parse(origin);
    if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin) {
        throw new Error("Expected an exact HTTP(S) Studio origin");
    }
    return { command, directory: values.dir, origin, port: Number(port), allowedSites: site, shared: values["share-db"], scripted };
}

function demo(sent) {
    const [role, input] = sent.at(-1) ?? [];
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

export function configuredModel({ model, baseURL, apiKey }) {
    const name = model?.trim();
    if (!name) throw new Error("Set HUB_MODEL in the Hub's .env or use --scripted");
    if (!baseURL && !apiKey) throw new Error("Set OPENAI_API_KEY or a custom OPENAI_BASE_URL");
    const endpoint = URL.parse(baseURL || "https://api.openai.com/v1");
    const local = endpoint && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
    if (!endpoint || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        !(endpoint.protocol === "https:" || (local && endpoint.protocol === "http:"))) {
        throw new Error("Expected an HTTPS or loopback HTTP OPENAI_BASE_URL");
    }
    return createOpenAICompatible({ name: "hub", baseURL: endpoint.href.replace(/\/+$/, ""), apiKey })(name);
}

export async function main(argv) {
    const opts = options(argv);
    const hub = await openHubStore(opts.directory, { init: opts.command === "init", name: opts.name });
    try {
        if (opts.command === "init") {
            const ws = await hub.store.open("home", { root: "/workspace" });
            await ws.close();
            console.log(JSON.stringify(hub.identity));
            return;
        }

        if (typeof AsyncDisposableStack === "undefined") throw new Error("Serve requires Node 24 or newer");
        const config = await readConfig(hub.directory);
        if (opts.shared.length && !config.signalRepo) throw new Error("--share-db requires HUB_SIGNAL_REPO");
        const model = opts.scripted ? new ScriptedProvider(demo) : configuredModel(config);
        const executablePath = process.env.CHROME;
        // Serve requires Node 24. Release resources in reverse startup
        // order even if a later step fails, or a client stays connected.
        const resources = new AsyncDisposableStack();
        const stop = Promise.withResolvers();
        process.on("SIGINT", stop.resolve);
        process.on("SIGTERM", stop.resolve);
        try {
            const runner = createChromiumRunner({ executablePath });
            resources.defer(() => runner.close());
            const browser = createManagedBrowser({ executablePath });
            resources.defer(() => browser.close());
            // A port or origin error must not launch unattended work.
            const runtime = await openRuntime({
                ...hub, model, runner, browser, allowedSites: opts.allowedSites, scheduling: { deferStart: true },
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
            runtime.clock.start();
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

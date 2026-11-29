#!/usr/bin/env node
/**
 * Runs the local helper on Node, answering on loopback only: the
 * minter's Nuance Live tokens and the ChatGPT plan's sign-in and model
 * requests, behind one pairing gate (`helper.js`).
 *
 *   pnpm helper        (or pnpm minter; reads .env beside package.json, when there is one)
 *
 * Environment:
 *   MINTER_PORT         8791 unless set; the ChatGPT sign-in returns to http://127.0.0.1:<port>/auth/callback
 *   MINTER_ORIGINS      the pages it answers, comma-separated, in place of the studio's own
 *   HELPER_HOME         where it keeps the ChatGPT sign-in and the paired browsers' keys, ~/.config/agex-studio unless set
 *   NUANCE_API_KEY      the Nuance account's API key (nk_…); without it, every mint answers 503
 *   NUANCE_API_URL      Nuance's API, https://api.nuancelabs.ai unless set
 *   NUANCE_END_USER_ID  the person's id for Nuance; a hash of this account and machine unless set
 *   PHONIC_API_KEY      the Phonic account's API key (ph_…); without it, every Phonic mint answers 503
 *   CHATGPT_HTTP_ONLY   set: ChatGPT requests over HTTP only, none on a session's WebSocket (no prompt cache)
 *
 * The minter's setups are the JSON files in setups/, each named for its file.
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, hostname, userInfo } from "node:os";
import { basename, join } from "node:path";
import { createChatGPTHandler } from "./chatgpt.js";
import { createSockets } from "./chatgpt-ws.js";
import { createHandler, DEFAULT_API_URL, DEFAULT_ORIGINS } from "./handler.js";
import { createHelper } from "./helper.js";
import { createPairing } from "./pairing.js";
import { createPhonicHandler } from "./phonic.js";

/** The largest request body read: a ChatGPT request carries the
 *  conversation, its images too. */
const MAX_BODY = 48 * 1024 * 1024;
const SETUPS = new URL("./setups/", import.meta.url);

/** @returns {Record<string, import("./handler.js").Setup>} */
function loadSetups() {
    const setups = {};
    for (const file of readdirSync(SETUPS).filter((name) => name.endsWith(".json")).sort()) {
        try {
            setups[basename(file, ".json")] = JSON.parse(readFileSync(new URL(file, SETUPS), "utf8"));
        } catch (error) {
            throw new Error(`setups/${file}: ${error.message}`);
        }
    }
    return setups;
}

/** An id for this account on this machine that names neither. */
function localUserId() {
    const digest = createHash("sha256").update(`${userInfo().username}@${hostname()}`).digest("hex");
    return `local-${digest.slice(0, 24)}`;
}

/**
 * A JSON file in `dir`: read whole, written atomically (a temporary
 * file renamed over it), readable by this account only (0600, in a
 * 0700 directory).
 *
 * @param {string} dir @param {string} name
 */
function jsonFile(dir, name) {
    const file = join(dir, name);
    return {
        async read() {
            try {
                return JSON.parse(await readFile(file, "utf8"));
            } catch (error) {
                if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
                throw error;
            }
        },
        /** @param {any} value */
        async write(value) {
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await chmod(dir, 0o700);
            const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
            await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
            await rename(temp, file);
        },
    };
}

/** Opens `url` in the system browser, its arguments never through a shell. @param {string} url */
function openBrowser(url) {
    const [command, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: "ignore", shell: false });
        child.once("error", reject);
        child.once("exit", (code) => (code === 0 ? resolve(undefined) : reject(new Error(`${command} exited ${code}`))));
    });
}

/** @param {import("node:http").IncomingMessage} req */
async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return null;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

/** @param {string} line */
function log(line) {
    console.log(`${new Date().toISOString()} ${line}`);
}

const port = Number(process.env.MINTER_PORT ?? 8791);
const origins = process.env.MINTER_ORIGINS
    ? process.env.MINTER_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean)
    : DEFAULT_ORIGINS;
const home = process.env.HELPER_HOME || join(homedir(), ".config", "agex-studio");
const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
const setups = loadSetups();

let listening = false;
/** @param {string} code */
function showCode(code) {
    // the code at start goes in the banner; a new one, when it changes
    if (listening) console.log(`  pairing code: ${code}`);
}
const pairing = createPairing({ store: jsonFile(home, "paired.json"), show: showCode, log });

const handle = createHelper({
    minter: createHandler({
        apiKey: process.env.NUANCE_API_KEY || undefined,
        apiUrl: process.env.NUANCE_API_URL || DEFAULT_API_URL,
        setups,
        endUserId: process.env.NUANCE_END_USER_ID || localUserId(),
        hosts,
        origins,
        log,
    }),
    chatgpt: createChatGPTHandler({
        store: jsonFile(home, "chatgpt.json"),
        callbackHost: `127.0.0.1:${port}`,
        hosts,
        origins,
        openBrowser,
        log,
        // a session's requests share a connection, and with it the plan's prompt cache
        sockets: process.env.CHATGPT_HTTP_ONLY ? undefined : createSockets({ url: "wss://api.openai.com/v1/responses", log }),
    }),
    phonic: createPhonicHandler({ apiKey: process.env.PHONIC_API_KEY || undefined, log }),
    pairing,
    hosts,
    origins,
    log,
});

const server = createServer(async (req, res) => {
    // when the page goes, its request upstream goes too
    const gone = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished) gone.abort();
    });
    try {
        const body = req.method === "POST" ? await readBody(req) : undefined;
        if (body === null) {
            res.writeHead(413, { "content-type": "application/json" }).end('{"error":"too_large"}');
            return;
        }
        // the handler reads the host from the URL: the Host header, as sent
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "no-host"}`);
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
            if (name === "host" || value === undefined) continue;
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const response = await handle(new Request(url, { method: req.method, headers, body, signal: gone.signal }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body === null) {
            res.end();
            return;
        }
        // a stream goes on as it comes: each event as it arrives
        for await (const chunk of response.body) res.write(chunk);
        res.end();
    } catch (error) {
        if (gone.signal.aborted) return;
        log(`error: ${error}`);
        if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" }).end('{"error":"bad_request"}');
        else res.destroy();
    }
});
// a long reply streams for minutes; only the request's own arrival is timed
server.requestTimeout = 0;
server.headersTimeout = 30_000;

server.listen(port, "127.0.0.1", () => {
    listening = true;
    console.log(`agex studio helper: http://127.0.0.1:${port}`);
    console.log(`  pairing code: ${pairing.code}  (Settings → Model or Settings → Calls, in the studio)`);
    console.log(`  origins:      ${origins.join(", ")}`);
    console.log(`  calls:        ${process.env.NUANCE_API_KEY ? "NUANCE_API_KEY is set" : "NUANCE_API_KEY isn't set: Nuance mints answer 503"}; setups ${Object.keys(setups).join(", ") || "(none)"}`);
    console.log(`  phonic:       ${process.env.PHONIC_API_KEY ? "PHONIC_API_KEY is set" : "PHONIC_API_KEY isn't set: Phonic mints answer 503"}`);
    console.log(`  ChatGPT:      sign-in returns to http://127.0.0.1:${port}/auth/callback; kept in ${join(home, "chatgpt.json")}`);
});

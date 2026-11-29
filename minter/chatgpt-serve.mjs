#!/usr/bin/env node
/**
 * Runs the ChatGPT helper on Node, answering on loopback only.
 *
 *   pnpm chatgpt
 *
 * Environment:
 *   CHATGPT_PORT     8792 unless set; the sign-in callback is http://127.0.0.1:<port>/auth/callback
 *   CHATGPT_HOME     where the credentials live, ~/.config/agex-studio unless set
 *   MINTER_ORIGINS   the pages it answers, comma-separated, in place of the studio's own
 *   CHATGPT_HTTP_ONLY  set: every request over HTTP, none on a session's WebSocket (no prompt cache)
 *
 * The credentials are one file, chatgpt.json, readable by this account
 * only (0600, in a 0700 directory), written whole each time.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { createChatGPTHandler } from "./chatgpt.js";
import { createSockets } from "./chatgpt-ws.js";
import { DEFAULT_ORIGINS } from "./handler.js";

/** The largest request body read: a Responses request carries the
 *  conversation, its images too. */
const MAX_BODY = 48 * 1024 * 1024;

/**
 * The credentials file: read as JSON, written atomically (a temporary
 * file renamed over it) with owner-only permissions.
 *
 * @param {string} dir
 * @returns {import("./chatgpt.js").Store}
 */
function fileStore(dir) {
    const file = join(dir, "chatgpt.json");
    return {
        async read() {
            try {
                return JSON.parse(await readFile(file, "utf8"));
            } catch (error) {
                if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
                throw error;
            }
        },
        async write(saved) {
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await chmod(dir, 0o700);
            const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
            await writeFile(temp, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600, flag: "wx" });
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

const port = Number(process.env.CHATGPT_PORT ?? 8792);
const home = process.env.CHATGPT_HOME || join(homedir(), ".config", "agex-studio");
const origins = process.env.MINTER_ORIGINS
    ? process.env.MINTER_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean)
    : DEFAULT_ORIGINS;
const handle = createChatGPTHandler({
    store: fileStore(home),
    callbackHost: `127.0.0.1:${port}`,
    hosts: [`127.0.0.1:${port}`, `localhost:${port}`],
    origins,
    openBrowser,
    log,
    // a session's requests share a connection, and with it a prompt cache
    sockets: process.env.CHATGPT_HTTP_ONLY ? undefined : createSockets({ url: "wss://api.openai.com/v1/responses", log }),
});

const server = createServer(async (req, res) => {
    // when the page goes, its request to OpenAI goes too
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
        // a stream goes on as it comes: each event as OpenAI sends it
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
    console.log(`chatgpt helper: http://127.0.0.1:${port}`);
    console.log(`  callback:    http://127.0.0.1:${port}/auth/callback`);
    console.log(`  credentials: ${join(home, "chatgpt.json")}`);
    console.log(`  origins:     ${origins.join(", ")}`);
});

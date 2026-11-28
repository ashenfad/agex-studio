#!/usr/bin/env node
/**
 * Runs the minter on Node, answering on loopback only.
 *
 *   pnpm minter        (reads .env beside package.json, when there is one)
 *
 * Environment:
 *   NUANCE_API_KEY      the account's API key (nk_…); without it, every mint answers 503
 *   NUANCE_API_URL      Nuance's API, https://api.nuancelabs.ai unless set
 *   MINTER_PORT         8791 unless set
 *   MINTER_ORIGINS      the pages it answers, comma-separated, in place of the studio's own
 *   NUANCE_END_USER_ID  the person's id for Nuance; a hash of this account and machine unless set
 *
 * The setups are the JSON files in setups/, each named for its file.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname, userInfo } from "node:os";
import { basename } from "node:path";
import { createHandler, DEFAULT_API_URL, DEFAULT_ORIGINS } from "./handler.js";

/** The largest request body read: a token request is a few dozen bytes. */
const MAX_BODY = 16 * 1024;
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
const setups = loadSetups();
const handle = createHandler({
    apiKey: process.env.NUANCE_API_KEY || undefined,
    apiUrl: process.env.NUANCE_API_URL || DEFAULT_API_URL,
    setups,
    endUserId: process.env.NUANCE_END_USER_ID || localUserId(),
    hosts: [`127.0.0.1:${port}`, `localhost:${port}`],
    origins,
    log,
});

const server = createServer(async (req, res) => {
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
        const response = await handle(new Request(url, { method: req.method, headers, body }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
        log(`error: ${error}`);
        if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" });
        res.end('{"error":"bad_request"}');
    }
});

server.listen(port, "127.0.0.1", () => {
    console.log(`minter: http://127.0.0.1:${port}`);
    console.log(`  setups:  ${Object.keys(setups).join(", ") || "(none in setups/)"}`);
    console.log(`  origins: ${origins.join(", ")}`);
    console.log(process.env.NUANCE_API_KEY
        ? "  key:     NUANCE_API_KEY is set"
        : "  key:     NUANCE_API_KEY isn't set: every mint answers 503");
});

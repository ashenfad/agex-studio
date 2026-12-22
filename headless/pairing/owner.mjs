import { generateKeyPairSync } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

/** @typedef {import("../../src/lib/hub/pairing/auth.js").Request} Request */
/** @typedef {{ privateKey: CryptoKey, publicKey: string }} Identity */
/** @typedef {Awaited<ReturnType<typeof openPairing>>} Owner */

/** @param {DatabaseSync} db */
function initialize(db) {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    db.exec(`
        BEGIN;
        CREATE TABLE identity (key TEXT NOT NULL) STRICT;
        CREATE TABLE devices (
            id INTEGER PRIMARY KEY,
            key TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            revoked INTEGER NOT NULL DEFAULT 0
        ) STRICT;
    `);
    db.prepare("INSERT INTO identity VALUES (?)").run(JSON.stringify(privateKey.export({ format: "jwk" })));
    db.exec("COMMIT");
}

/** @param {DatabaseSync} db @returns {Promise<Identity>} */
async function readIdentity(db) {
    const key = JSON.parse(/** @type {string} */ (db.prepare("SELECT key FROM identity").get().key));
    const params = { name: "ECDSA", namedCurve: "P-256" };
    const privateKey = await crypto.subtle.importKey("jwk", key, params, false, ["sign"]);
    const { kty, crv, x, y } = key;
    const pub = await crypto.subtle.importKey("jwk", { kty, crv, x, y }, params, true, ["verify"]);
    const raw = await crypto.subtle.exportKey("raw", pub);
    return Object.freeze({ privateKey, publicKey: Buffer.from(raw).toString("base64url") });
}

/**
 * Use the private directory under openHubStore's exclusive writer lock.
 * Keep the signing key, previously approved labels and revocations outside
 * the workspace. Never replace a damaged database with a new identity.
 * @param {string} directory
 */
export async function openPairing(directory) {
    const file = join(directory, "pairing.sqlite");
    let fresh = false;
    try {
        closeSync(openSync(file, "wx", 0o600));
        fresh = true;
    } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const stat = lstatSync(file);
        if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
            throw new Error("Expected a private pairing database owned by this user");
        }
    }
    const db = new DatabaseSync(file);
    try {
        if (fresh) initialize(db);
        return owner(db, await readIdentity(db));
    } catch (error) {
        db.close();
        throw error;
    }
}

// Names are supplied by the peer. Quote them on one line, never use
// them as identifiers and never update an approved label on reconnect.
/** @param {string} name */
function label(name) {
    return JSON.stringify(name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?"));
}

/** @param {DatabaseSync} db @param {Identity} identity */
function owner(db, identity) {
    const device = db.prepare("SELECT id, revoked FROM devices WHERE key = ?");
    /** @type {Map<string, Request & { expires: number, finish: (allowed: boolean) => void }>} */
    const pending = new Map();
    /** @type {Set<{ publicKey: string, disconnect: () => void }>} */
    const active = new Set();
    let next = 0;
    let closed = false;
    /** @type {import("node:readline").Interface | undefined} */
    let lines;
    /** @type {((text: string) => void) | undefined} */
    let write;

    // Called only after the peer proves possession of this canonical key.
    /** @param {Request} request @param {AbortSignal} signal @returns {Promise<boolean>} */
    async function approve({ publicKey, name, code }, signal) {
        if (closed || signal.aborted) return false;
        const known = device.get(publicKey);
        if (known) return known.revoked === 0;
        if (!write || pending.size >= 16 || !/^\d{8}$/.test(code) ||
            typeof name !== "string" || !name.trim() || name.length > 64 ||
            [...pending.values()].some((p) => p.publicKey === publicKey || p.code === code)) return false;

        const id = String(++next);
        return new Promise((resolve) => {
            /** @param {boolean} allowed */
            function finish(allowed) {
                pending.delete(id);
                clearTimeout(timer);
                signal.removeEventListener("abort", cancel);
                resolve(allowed);
            }
            const cancel = () => finish(false);
            const expires = Date.now() + 120_000;
            const timer = setTimeout(cancel, 120_000);
            pending.set(id, { publicKey, name, code, expires, finish });
            signal.addEventListener("abort", cancel, { once: true });
            write(`Pair request ${id} for ${label(name)}. Compare code ${code} with the Spoke.\n` +
                `If they match, enter approve ${id} ${code} or deny ${id}.`);
        });
    }

    // Recheck synchronously just before serving. Approval may have been
    // revoked while the authenticated acknowledgement was in flight.
    /** @param {string} publicKey @param {() => void} disconnect */
    function track(publicKey, disconnect) {
        if (closed || device.get(publicKey)?.revoked !== 0) throw new Error("Untrusted device");
        const entry = { publicKey, disconnect };
        active.add(entry);
        return () => active.delete(entry);
    }

    /** @param {string} [publicKey] */
    function disconnectLinks(publicKey) {
        for (const entry of active) {
            if (publicKey !== undefined && publicKey !== entry.publicKey) continue;
            active.delete(entry);
            try { entry.disconnect(); } catch { /* Continue closing the other links. */ }
        }
    }

    /** @param {string} publicKey */
    function revoke(publicKey) {
        if (closed || device.get(publicKey)?.revoked !== 0) return false;
        db.prepare("UPDATE devices SET revoked = 1 WHERE key = ?").run(publicKey);
        disconnectLinks(publicKey);
        return true;
    }

    /** @param {string} line */
    function command(line) {
        const input = line.trim();
        if (input === "devices") {
            const rows = /** @type {{ id: number, name: string, key: string }[]} */ (
                db.prepare("SELECT id, name, key FROM devices WHERE revoked = 0 ORDER BY id").all());
            if (!rows.length) write("No approved devices.");
            for (const { id, name, key } of rows) write(`Device ${id} ${label(name)} (${key.slice(0, 12)}…)`);
            return;
        }
        const drop = /^revoke ([1-9]\d{0,9})$/.exec(input);
        if (drop) {
            const row = /** @type {{ key: string } | undefined} */ (db.prepare("SELECT key FROM devices WHERE id = ?").get(Number(drop[1])));
            if (row && revoke(row.key)) return write(`Revoked device ${drop[1]}.`);
            return write("No matching approved device.");
        }
        const answer = /^(approve|deny) (\d+)(?: (\d{8}))?$/.exec(input);
        if (!answer) return write("Use devices, revoke ID, approve REQUEST CODE or deny REQUEST.");
        const [, action, id, code] = answer;
        const request = pending.get(id);
        if (!request) return write("No matching pending request.");
        if (action === "deny" || code !== request.code || Date.now() >= request.expires) {
            request.finish(false);
            return write(`Denied request ${id}.`);
        }
        // A single committed insert precedes any live grant. In particular
        // an old decision can never replace a row marked revoked.
        const result = db.prepare("INSERT INTO devices(key, name) VALUES (?, ?)").run(request.publicKey, request.name);
        request.finish(true);
        write(`Approved device ${result.lastInsertRowid}.`);
    }

    /** @param {NodeJS.ReadableStream} input @param {NodeJS.WritableStream} output */
    function terminal(input, output) {
        if (closed || lines) throw new Error("Pairing terminal unavailable");
        write = (text) => output.write(text + "\n");
        // Leave signals to the CLI. EOF disables new approvals, while
        // already approved Spokes can still use an unattended Hub.
        lines = createInterface({ input, terminal: false });
        lines.once("error", () => lines.close());
        lines.on("line", (line) => {
            if (!write) return;
            try { command(line); } catch {
                write("Pairing storage error. Stopping pairing. Check the database before restarting.");
                close();
            }
        });
        lines.once("close", () => {
            write = undefined;
            for (const request of pending.values()) request.finish(false);
        });
        write("Pairing ready. Use devices to list approved devices or revoke ID to disconnect one.");
    }

    function close() {
        if (closed) return;
        closed = true;
        lines?.close();
        disconnectLinks();
        db.close();
    }

    return { identity, approve, track, revoke, terminal, close };
}

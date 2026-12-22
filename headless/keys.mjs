import { randomUUID } from "node:crypto";
import { VaultError, checkFields, covers } from "../src/lib/key-fields.js";
import { openPrivateDb } from "./private-db.mjs";

const topOf = name => name.split(".")[0];
const list = text => JSON.parse(text);

/**
 * The owner's keys for services, as a device's vault keeps them
 * (`src/lib/vault.svelte.js`), and which session's agent or app was given
 * each. An agent's and its app's are apart: giving one a key gives the
 * other nothing. A grant is for the origins the owner was asked about.
 *
 * Kept in a private file of the Hub's, so not in any session, replica,
 * request ledger or log. A value leaves here only for the request it goes
 * in. Nothing shown to a device or an error has one.
 */
export class HubKeys {
    #db;

    constructor(directory) {
        this.#db = openPrivateDb(directory, "keys.sqlite", "key", `
            CREATE TABLE keys (
                id TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                value TEXT NOT NULL,
                origins TEXT NOT NULL
            ) STRICT;
            CREATE TABLE grants (
                session TEXT NOT NULL,
                who TEXT NOT NULL CHECK (who IN ('agent', 'app')),
                name TEXT NOT NULL,
                key TEXT NOT NULL,
                origins TEXT NOT NULL,
                PRIMARY KEY (session, who, name)
            ) STRICT;
        `);
        // What's deleted is overwritten in the file.
        this.#db.exec("PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;");
    }

    /** The keys as a device may see them. */
    entries() {
        return this.#db.prepare("SELECT id, label, origins FROM keys ORDER BY rowid").all()
            .map(({ id, label, origins }) => ({ id, label, origins: list(origins) }));
    }

    /** Each key, with what may use it. */
    overview() {
        const grants = this.#db.prepare("SELECT session, who, name, key, origins FROM grants ORDER BY session, who, name").all();
        return this.entries().map(entry => ({
            ...entry,
            grants: grants.filter(({ key }) => key === entry.id)
                .map(({ session, who, name, origins }) => ({ session, who, name, origins: list(origins) })),
        }));
    }

    /**
     * Settle what session `session`'s agent or app may use: for each need,
     * a key saved, a new one, or null for none. All of it, or on a refusal
     * nothing.
     *
     * @param {string} session @param {"agent" | "app"} who
     * @param {[want: { name: string, origins: string[] }, pick: import("../src/lib/key-fields.js").KeyPick | null][]} picks
     */
    give(session, who, picks) {
        const top = topOf(session);
        this.#db.exec("BEGIN IMMEDIATE");
        try {
            for (const [want, pick] of picks) {
                if (pick === null) {
                    this.revoke(top, who, want.name);
                    continue;
                }
                const key = this.#picked(pick);
                if (!covers(key.origins, want.origins)) {
                    throw new VaultError([`"${key.label}" may go to ${key.origins.join(", ")}, not to all of ${want.origins.join(", ")}`]);
                }
                this.#db.prepare("INSERT OR REPLACE INTO grants VALUES (?, ?, ?, ?, ?)").run(top, who, want.name, key.id, JSON.stringify(want.origins));
            }
            this.#db.exec("COMMIT");
        } catch (error) {
            this.#db.exec("ROLLBACK");
            throw error;
        }
    }

    #picked(pick) {
        const entries = this.entries();
        if (Object.hasOwn(pick, "entry")) {
            const entry = entries.find(({ id }) => id === pick.entry);
            if (!entry) throw new VaultError(["That key is no longer on the Hub. Choose another."]);
            return entry;
        }
        const { errors, label, value, origins } = checkFields({ label: pick.label, value: pick.value ?? "", origins: pick.origins }, { taken: entries.map(e => e.label) });
        if (errors.length) throw new VaultError(errors);
        const id = "k-" + randomUUID();
        this.#db.prepare("INSERT INTO keys VALUES (?, ?, ?, ?)").run(id, label, value, JSON.stringify(origins));
        return { id, label, origins };
    }

    #granted(session, who) {
        return this.#db.prepare(`
            SELECT grants.name, grants.origins, keys.id, keys.value, keys.origins AS allowed
            FROM grants JOIN keys ON keys.id = grants.key WHERE session = ? AND who = ?
        `).all(topOf(session), who).map(row => ({ ...row, origins: list(row.origins), allowed: list(row.allowed) }));
    }

    /** What session `session`'s agent, and its delegates, have now, as a
     *  world's profile takes them. */
    agentSecrets(session) {
        return Object.fromEntries(this.#granted(session, "agent").map(({ name, value, origins }) => [name, { value, origins }]));
    }

    /** The key session `session`'s app has for `need`, or null. The app's
     *  own file says where it goes, so only origins the owner was asked
     *  about count. */
    appKey(session, need) {
        const row = this.#granted(session, "app").find(({ name }) => name === need.name);
        return row && covers(row.origins, need.origins) ? { id: row.id, value: row.value } : null;
    }

    /** Take back what one has under `name`. */
    revoke(session, who, name) {
        this.#db.prepare("DELETE FROM grants WHERE session = ? AND who = ? AND name = ?").run(session, who, name);
    }

    /** Delete a key, and every use of it. */
    remove(id) {
        this.#db.prepare("DELETE FROM grants WHERE key = ?").run(id);
        this.#db.prepare("DELETE FROM keys WHERE id = ?").run(id);
    }

    /** A fork has its parent's. */
    copy(from, to) {
        this.#db.prepare("INSERT OR IGNORE INTO grants SELECT ?, who, name, key, origins FROM grants WHERE session = ?").run(to, from);
    }

    /** Session `session` is gone for good. */
    forget(session) {
        this.#db.prepare("DELETE FROM grants WHERE session = ?").run(session);
    }

    close() { this.#db.close(); }
}

import { Policy } from "agex-ts";
import { folding, isFoldBudget } from "../../src/lib/folding.js";
import { createHash, randomUUID } from "node:crypto";
import { openPrivateDb } from "../private-db.mjs";

/** @typedef {import("./registry.mjs").Registry} Registry */
/** @typedef {import("../../src/lib/hub/remote.js").ModelOptions} ModelOptions */
/** @typedef {ReturnType<typeof choices>} Choices */

/** Silently recreating a damaged file could route future turns to the
 *  wrong provider.
 *  @param {string} directory @param {Pick<Registry, "defaultModel" | "providers" | "supports" | "model" | "canWake"> & Partial<Pick<Registry, "compaction" | "contextOf" | "prepareWindow">>} registry */
export function openChoices(directory, registry) {
    const db = openPrivateDb(directory, "models.sqlite", "model", `
        CREATE TABLE choices (
            session TEXT PRIMARY KEY,
            model TEXT NOT NULL,
            revision TEXT NOT NULL
        ) STRICT;
    `);
    try {
        return choices(db, registry);
    } catch (error) {
        db.close();
        throw error;
    }
}

/** @param {import("node:sqlite").DatabaseSync} db @param {Parameters<typeof openChoices>[1]} registry */
function choices(db, registry) {
    const { defaultModel } = registry;
    const read = /** @type {{ get(name: string): { model: string, revision: string } | undefined }} */ (/** @type {unknown} */ (
        db.prepare("SELECT model, revision FROM choices WHERE session = ?")));
    const write = db.prepare("INSERT OR REPLACE INTO choices VALUES (?, ?, ?)");

    // Additive migration. Earlier Hubs can still write the original
    // three-column choices table without clearing an independent fold pin.
    db.exec("CREATE TABLE IF NOT EXISTS folding (session TEXT PRIMARY KEY, budget INTEGER, revision TEXT NOT NULL) STRICT");
    const readFold = /** @type {{ get(name: string): { budget: number | null, revision: string } | undefined }} */ (/** @type {unknown} */ (
        db.prepare("SELECT budget, revision FROM folding WHERE session = ?")));
    const writeFold = db.prepare("INSERT OR REPLACE INTO folding VALUES (?, ?, ?)");
    const defaultBudget = registry.compaction?.budget ?? 0;
    if (readFold.get("")?.budget !== defaultBudget) writeFold.run("", defaultBudget, randomUUID());
    const foldRevision = readFold.get("").revision;

    // Reserve the empty key for the configured default. Rotate its revision
    // even if the owner changes away and then back across two restarts.
    if (read.get("")?.model !== defaultModel) write.run("", defaultModel, randomUUID());
    const defaultRevision = read.get("").revision;

    /** @param {string} name */
    function selection(name) {
        if (typeof name !== "string" || !name || name.includes(".")) throw new Error("Expected a top-level session");
        const row = read.get(name);
        // An empty model records a reset. Keep its revision so a stale
        // pre-pin request cannot succeed after a pin and reset.
        const inherited = !row || row.model === "";
        const current = inherited ? defaultModel : row.model;
        const pin = readFold.get(name);
        const revision = createHash("sha256")
            .update(JSON.stringify([name, defaultRevision, row?.revision, foldRevision, pin?.revision]))
            .digest("base64url");
        return { current, inherited, revision, available: registry.supports(current),
            folding: folding(defaultBudget, pin?.budget ?? null, registry.contextOf?.(current) ?? null) };
    }

    /** @param {string} name @returns {ModelOptions} */
    function modelOptions(name) {
        const providers = registry.providers.map(({ id, label, models }) => ({ id, label, models: [...models] }));
        return { providers, defaultModel, ...selection(name) };
    }

    // The runtime checks chat admission first. Keep the revision check and
    // write synchronous under the same Hub lock, even for an explicit pin
    // to today's default.
    /** @param {string} name @param {string | null} spec @param {string} revision */
    function chooseModel(name, spec, revision) {
        if (selection(name).revision !== revision) throw new Error("The model choice changed. Refresh and try again.");
        if (spec !== null && (typeof spec !== "string" || !registry.supports(spec))) throw new Error("Model unavailable on this Hub.");
        write.run(name, spec ?? "", randomUUID());
        return modelOptions(name);
    }

    /** @param {string} name @param {number | null} budget @param {string} revision */
    function chooseFold(name, budget, revision) {
        if (selection(name).revision !== revision) throw new Error("The model choice changed. Refresh and try again.");
        if (budget !== null && !isFoldBudget(budget)) throw new Error("Invalid auto-fold threshold");
        writeFold.run(name, budget, randomUUID());
        return modelOptions(name);
    }

    /** @param {string} name */
    function compactionFor(name) {
        const { effective } = selection(name).folding;
        return effective ? new Policy(effective) : null;
    }

    /** @param {string} name */
    async function prepareWindow(name) {
        const { current, folding } = selection(name);
        if (folding.effective) await registry.prepareWindow?.(current);
    }

    /** @param {string} name @param {string} [actualSession] */
    function modelFor(name, actualSession = name) {
        const { current, available } = selection(name);
        if (!available) throw new Error("Selected model unavailable. Choose another model on the Hub.");
        return registry.model(current, actualSession);
    }

    /** A fork runs on its parent's model. @param {string} from @param {string} to */
    function copyChoice(from, to) {
        const row = read.get(from);
        if (row?.model) write.run(to, row.model, randomUUID());
        const pin = readFold.get(from);
        if (pin?.budget != null) writeFold.run(to, pin.budget, randomUUID());
    }

    /** The empty key is the default's. @param {string} name */
    function forgetChoice(name) {
        if (name) db.prepare("DELETE FROM folding WHERE session = ?").run(name);
        if (name) db.prepare("DELETE FROM choices WHERE session = ?").run(name);
    }

    const modelReady = (/** @type {string} */ name) => {
        const { available, current } = selection(name);
        return available && registry.canWake(current);
    };

    return { modelOptions, chooseModel, chooseFold, compactionFor, prepareWindow, modelFor, modelReady, copyChoice, forgetChoice, close: () => db.close() };
}

import { createHash, randomUUID } from "node:crypto";
import { openPrivateDb } from "../private-db.mjs";

/** Silently recreating a damaged file could route future turns to the
 *  wrong provider. */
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

function choices(db, registry) {
    const { defaultModel } = registry;
    const read = db.prepare("SELECT model, revision FROM choices WHERE session = ?");
    const write = db.prepare("INSERT OR REPLACE INTO choices VALUES (?, ?, ?)");

    // Reserve the empty key for the configured default. Rotate its revision
    // even if the owner changes away and then back across two restarts.
    if (read.get("")?.model !== defaultModel) write.run("", defaultModel, randomUUID());
    const defaultRevision = read.get("").revision;

    function selection(name) {
        if (typeof name !== "string" || !name || name.includes(".")) throw new Error("Expected a top-level session");
        const row = read.get(name);
        const current = row?.model ?? defaultModel;
        const revision = createHash("sha256")
            .update(JSON.stringify([name, defaultRevision, row?.revision]))
            .digest("base64url");
        return { current, revision, available: registry.supports(current) };
    }

    function modelOptions(name) {
        const providers = registry.providers.map(({ id, label, models }) => ({ id, label, models: [...models] }));
        return { providers, defaultModel, ...selection(name) };
    }

    // The runtime checks chat admission first. Keep the revision check and
    // write synchronous under the same Hub lock, even for an explicit pin
    // to today's default.
    function chooseModel(name, spec, revision) {
        if (selection(name).revision !== revision) throw new Error("The model choice changed. Refresh and try again.");
        if (typeof spec !== "string" || !registry.supports(spec)) throw new Error("Model unavailable on this Hub.");
        write.run(name, spec, randomUUID());
        return modelOptions(name);
    }

    function modelFor(name, actualSession = name) {
        const { current, available } = selection(name);
        if (!available) throw new Error("Selected model unavailable. Choose another model on the Hub.");
        return registry.model(current, actualSession);
    }

    /** A fork runs on its parent's model. */
    function copyChoice(from, to) {
        const row = read.get(from);
        if (row) write.run(to, row.model, randomUUID());
    }

    /** The empty key is the default's. */
    function forgetChoice(name) {
        if (name) db.prepare("DELETE FROM choices WHERE session = ?").run(name);
    }

    const modelReady = name => selection(name).available;

    return { modelOptions, chooseModel, modelFor, modelReady, copyChoice, forgetChoice, close: () => db.close() };
}

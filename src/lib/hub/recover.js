import { Repo, applyWire, walkDelta } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";

/**
 * Export a checkpoint as standalone SQLite. Copy its history under the
 * device lock, then release the live database before replaying the copy.
 * @param {{
 *   repo: Repo<unknown>,
 *   db: Pick<import("@agex-ts/kvsql/client").DatabaseClient, "checkpoints">,
 *   exclusive<T>(fn: () => Promise<T>): Promise<T>
 * }} handle
 * @param {string} checkpointId
 * @returns {Promise<Uint8Array>}
 */
export async function exportCheckpoint(handle, checkpointId) {
    const repo = await Repo.open(new Memory(), { codec: "bytes" });
    const branch = "recovery";
    const checkpoint = await handle.exclusive(async () => {
        // Resolve only a checkpoint listed by this database. Never use
        // caller input as a tag, branch, or commit in the shared store.
        const found = (await handle.db.checkpoints()).find((c) => c.id === checkpointId);
        if (!found) throw new Error("Unknown database checkpoint");
        const history = walkDelta(handle.repo.store, { want: found.commit });
        await applyWire(repo.store, history, { createBranch: branch });
        return found;
    });

    const { MemoryDirectory, openLog } = await import("@agex-ts/kvsql");
    const copy = await openLog({ repo, branch, name: "recovery.db", dir: new MemoryDirectory(), epochs: false });
    try {
        if (copy.base !== checkpoint.commit || copy.seq !== checkpoint.seq || copy.schemaVersion !== checkpoint.schema) {
            throw new Error("Could not reconstruct the database checkpoint");
        }
        return await copy.export();
    } finally {
        await copy.close();
    }
}

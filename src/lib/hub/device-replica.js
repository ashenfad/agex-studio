import { jsonCodec } from "@agex-ts/kvgit";
import { openDeviceDb } from "./device-db.js";
import { exchangeRemote } from "./exchange.js";
import { exportCheckpoint } from "./recover.js";
import { syncReplica } from "./replica.js";

/** `warning`: why sync stopped, until the person syncs again.
 *  @typedef {{ head?: string, time?: number, warning?: string }} Receipt */

const receiptKey = "studio/receipt";

/**
 * This device's copy of a Hub's database, and what its last sync came to.
 * An installed app and the preview of the session it came from share one.
 * It opens without a Hub. Network connections are disposable.
 * @param {{ hubId: string, databaseId: string }} identity
 */
export async function openReplica({ hubId, databaseId }) {
    const handle = await openDeviceDb({ hubId, databaseId });
    const { repo, db, exclusive } = handle;
    const store = repo.store;
    /** @type {ReturnType<typeof exchangeRemote> | undefined} */
    let remote;
    let closed = false;

    /** @returns {Promise<Receipt>} */
    async function receipt() {
        const bytes = await store.get(receiptKey);
        return bytes ? jsonCodec.decode(bytes) : {};
    }

    return {
        ...handle,
        receipt,

        /** Attach a host-granted port. Compare heads on every reconnect.
         * @param {MessagePort} port */
        connect(port) {
            if (closed) throw new Error("Database closed");
            remote?.close();
            const link = exchangeRemote(port, { hubId, dbId: databaseId });
            remote = link;
            return () => {
                if (remote === link) remote = undefined;
                link.close();
            };
        },

        /** Sync with the Hub. Run it inside `exclusive`, which every view
         *  and sync attempt on this device shares. */
        async reconcile() {
            if (!remote) throw new Error("Hub unavailable");
            const result = await syncReplica({ ...handle, remote });
            const prior = await receipt();
            if (result.state === "synced") {
                await store.set(receiptKey, jsonCodec.encode({ head: result.head, time: Date.now() }));
            } else if (result.state === "blocked" || result.state === "rejected") {
                await store.set(receiptKey, jsonCodec.encode({ ...prior, warning: result.detail }));
            }
            return result;
        },

        /** Inside `exclusive`. `confirmed`: the Hub has everything here. */
        async state() {
            const last = await receipt();
            const info = await db.info();
            return {
                schemaVersion: info.schemaVersion,
                confirmed: !!last.head && last.head === info.base && !info.pendingCount && !last.warning,
                lastSync: last.time ?? null,
                warning: last.warning ?? "",
                recoveries: (await db.checkpoints()).filter((c) => c.label.startsWith("Rejected local edits")),
            };
        },

        /** The database as SQLite, now or at a checkpoint.
         * @param {string} [checkpointId] */
        exportDatabase(checkpointId) {
            return checkpointId === undefined ? exclusive(() => db.export()) : exportCheckpoint(handle, checkpointId);
        },

        async close() {
            closed = true;
            remote?.close();
            remote = undefined;
            await handle.close();
        },
    };
}

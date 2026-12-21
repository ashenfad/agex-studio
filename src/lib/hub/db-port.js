import { Memory } from "@agex-ts/kvgit/backends/memory";
import { announceDbChange, watchDbChanges } from "./db-notices.js";
import { serveExchange } from "./exchange.js";
import { DatabaseExchange } from "./replica.js";

/** @typedef {Pick<ConstructorParameters<typeof DatabaseExchange>[0], "db" | "repo">} WorkerDb */

/**
 * Isolate each Spoke's proposal. Both endpoints share this protocol.
 * The host supplies the lock used for its local writes.
 * @param {MessagePort} port
 * @param {WorkerDb & {hubId: string, databaseId: string, key: string,
 *   exclusive: typeof import("./device-db.js").withDbLock, onClose?: () => void}} options
 */
export function serveGrantedDatabase(port, { hubId, databaseId, db, repo, key, exclusive, onClose }) {
    const kv = new Memory();
    const exchange = new DatabaseExchange({ kv, db, repo, id: databaseId });
    /** @type {string | undefined} */
    let prepared;
    const close = serveExchange(port, {
        kv, hubId, dbId: databaseId,
        prepare: async () => {
            const tip = await exclusive(key, exchange.prepare);
            prepared = tip.head;
            return tip;
        },
        accept: async (tip) => {
            const accepted = await exclusive(key, () => exchange.accept(tip));
            if (accepted && tip.head !== prepared) announceDbChange(key, channel);
            return accepted;
        },
        onClose() {
            try { channel?.close(); } catch { /* best effort */ }
            channel = undefined;
            onClose?.();
        },
    });
    let channel = watchDbChanges(key, port);
    return close;
}

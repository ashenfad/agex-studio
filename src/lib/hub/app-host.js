import { Memory } from "@agex-ts/kvgit/backends/memory";
import { appDbs, hostDbClient, hostDbKey } from "../app-db-clients.js";
import { openStore } from "../store.js";
import { announceDbChange, watchDbChanges } from "./db-notices.js";
import { withDbLock } from "./device-db.js";
import { serveExchange } from "./exchange.js";
import { hubIdentity } from "./identity.js";
import { identifier } from "./protocol.js";
import { DatabaseExchange } from "./replica.js";

/** @typedef {{hubId: string, databaseId: string}} Grant */
/** @typedef {Pick<ConstructorParameters<typeof DatabaseExchange>[0], "db" | "repo">} WorkerDb */

/**
 * One trusted port, one grant, one private staging area. Pass the raw
 * worker client. Each step takes the same lock as Studio's client calls,
 * releasing it while the Spoke fetches, rebases and uploads its edits.
 * @param {MessagePort} port
 * @param {Grant & WorkerDb & {onClose?: () => void}} options
 */
export function serveAppDatabase(port, { hubId, databaseId, db, repo, onClose }) {
    const kv = new Memory();
    const exchange = new DatabaseExchange({ kv, db, repo, id: databaseId });
    const key = hostDbKey(databaseId);
    /** @type {string | undefined} */
    let prepared;
    const close = serveExchange(port, {
        kv, hubId, dbId: databaseId,
        prepare: async () => {
            const tip = await withDbLock(key, exchange.prepare);
            prepared = tip.head;
            return tip;
        },
        accept: async (tip) => {
            const accepted = await withDbLock(key, () => exchange.accept(tip));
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

/**
 * Bind an explicit, host-selected Studio session to an existing install.
 * Never take a session name or a worker client from a port message.
 * This connection borrows its own reference to the worker so closing
 * the preview and disconnecting a device are independent.
 * @param {MessagePort} port
 * @param {Grant & {session: string}} options
 */
export async function hostSessionDatabase(port, { session, hubId, databaseId }) {
    const user = "host:" + crypto.randomUUID();
    const release = () => { void appDbs.release(user); };
    // A peer can go away before the worker or registry has opened.
    let lost = false;
    const disconnect = () => { lost = true; };
    port.addEventListener("close", disconnect, { once: true });
    try {
        const { repo } = await openStore();
        if (hubId !== (await hubIdentity()).id || !identifier(session) || /[.@/]/.test(session)
            || !identifier(databaseId) || !await repo.branches.has(session) || await appDbs.idOf(session) !== databaseId) {
            throw new Error("Invalid Studio database grant");
        }
        const db = hostDbClient(await appDbs.dbFor(session, user), databaseId);
        if (lost) throw new Error("Database port disconnected");
        return serveAppDatabase(port, { hubId, databaseId, db, repo, onClose: release });
    } catch (error) {
        port.close();
        await appDbs.release(user);
        throw error;
    } finally {
        port.removeEventListener("close", disconnect);
    }
}

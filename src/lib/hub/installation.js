import { jsonCodec } from "@agex-ts/kvgit";
import { installedApps, validateAppPackage } from "../app-catalog.js";
import { openDeviceDb } from "./device-db.js";
import { exchangeRemote } from "./exchange.js";
import { playInstalled } from "./installed-frame.js";
import { exportCheckpoint } from "./recover.js";
import { syncReplica } from "./replica.js";

/** @typedef {import("../app-catalog.js").AppPackage} AppPackage */
/** @typedef {Pick<AppPackage, "hubId" | "appId" | "databaseId">} Identity */
/** @typedef {{ head?: string, time?: number, warning?: string }} Receipt */

/**
 * A device can open the replica without a live Hub. Network connections
 * are disposable. A sync always compares heads, including on reconnect.
 * The catalog is the only authority for the active revision.
 * @param {Identity} identity
 */
export async function installation({ hubId, appId, databaseId }) {
    const handle = await openDeviceDb({ hubId, databaseId });
    const { repo, db, exclusive } = handle;
    const store = repo.store;
    const receiptKey = "studio/receipt";
    /** @type {ReturnType<typeof exchangeRemote> | undefined} */
    let remote;
    let closed = false;

    /** @returns {Promise<Receipt>} */
    async function receipt() {
        const bytes = await store.get(receiptKey);
        return bytes ? jsonCodec.decode(bytes) : {};
    }

    async function pin() {
        const row = (await installedApps.list()).find((p) => p.hubId === hubId && p.appId === appId);
        if (row && row.databaseId !== databaseId) throw new Error("Installed database changed");
        return row;
    }

    // Run within the device lock, shared by all views and sync attempts.
    async function reconcile() {
        if (!remote) throw new Error("Hub unavailable");
        const result = await syncReplica({ ...handle, remote });
        const prior = await receipt();
        if (result.state === "synced") {
            await store.set(receiptKey, jsonCodec.encode({ head: result.head, time: Date.now() }));
        } else if (result.state === "blocked" || result.state === "rejected") {
            await store.set(receiptKey, jsonCodec.encode({ ...prior, warning: result.detail }));
        }
        return result;
    }

    return {
        /** Attach a host-granted port. Call sync on every reconnect.
         * @param {MessagePort} port */
        connect(port) {
            if (closed) throw new Error("Installation closed");
            remote?.close();
            const link = exchangeRemote(port, { hubId, dbId: databaseId });
            remote = link;
            return () => {
                if (remote === link) remote = undefined;
                link.close();
            };
        },

        /** The caller confirms an install or chooses an upgrade explicitly.
         * @param {AppPackage} pkg
         * @param {{expectedRevision?: string, seed?: Record<string,string>}} [options] */
        install(pkg, options = {}) {
            return exclusive(async () => {
                if (pkg.hubId !== hubId || pkg.appId !== appId || pkg.databaseId !== databaseId) {
                    throw new Error("Package does not match the installation");
                }
                const { row } = validateAppPackage(pkg);
                if (row.schemaVersion === undefined) throw new Error("Offer is missing its database schema version");
                const current = await pin();
                if (current?.revision !== options.expectedRevision || current?.revision === pkg.revision) {
                    throw new Error("Check the installed revision before updating");
                }
                const result = await reconcile();
                if (result.state !== "synced") throw new Error(result.detail);
                if (row.schemaVersion !== (await db.info()).schemaVersion) {
                    throw new Error("The Hub schema changed. Request an updated app.");
                }
                return installedApps.install(pkg, options);
            });
        },

        sync() {
            return exclusive(async () => {
                if (!await pin()) throw new Error("App is not installed");
                return reconcile();
            });
        },

        status() {
            return exclusive(async () => {
                const row = await pin();
                const last = await receipt();
                const info = await db.info();
                return {
                    installed: row,
                    upgradeRequired: !!row && row.schemaVersion !== info.schemaVersion,
                    confirmed: !!last.head && last.head === info.base && !info.pendingCount && !last.warning,
                    lastSync: last.time ?? null,
                    warning: last.warning ?? "",
                    recoveries: (await db.checkpoints()).filter((c) => c.label.startsWith("Rejected local edits")),
                };
            });
        },

        /** Check the revision again inside the lock on each call. An old
         * tab cannot write through a schema change or explicit upgrade.
         * @param {HTMLIFrameElement} frame
         * @param {Parameters<typeof playInstalled>[3]} [options] */
        async play(frame, options) {
            const row = await pin();
            if (!row) throw new Error("App is not installed");
            /** @template T @param {() => Promise<T>} action */
            const checked = (action) => exclusive(async () => {
                if ((await pin())?.revision !== row.revision || row.schemaVersion !== (await db.info()).schemaVersion) {
                    throw new Error("Update or reopen the installed app to use this database.");
                }
                return action();
            });
            return checked(() => playInstalled(frame, row, { ...handle, exclusive: checked }, options));
        },

        /** @param {string} [checkpointId] */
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

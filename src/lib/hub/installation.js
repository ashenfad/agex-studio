import { installedApps, validateAppPackage } from "../app-catalog.js";
import { openReplica } from "./device-replica.js";
import { playInstalled } from "./installed-frame.js";

/** @typedef {import("../app-catalog.js").AppPackage} AppPackage */
/** @typedef {Pick<AppPackage, "hubId" | "appId" | "databaseId">} Identity */

/**
 * A device can open the replica without a live Hub. Network connections
 * are disposable. A sync always compares heads, including on reconnect.
 * The catalog is the only authority for the active revision.
 * @param {Identity} identity
 */
export async function installation({ hubId, appId, databaseId }) {
    const replica = await openReplica({ hubId, databaseId });
    const { db, exclusive, connect, reconcile, exportDatabase, close } = replica;

    async function pin() {
        const row = (await installedApps.list()).find((p) => p.hubId === hubId && p.appId === appId);
        if (row && row.databaseId !== databaseId) throw new Error("Installed database changed");
        return row;
    }

    return {
        connect,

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
                const { schemaVersion, ...state } = await replica.state();
                return { installed: row, upgradeRequired: !!row && row.schemaVersion !== schemaVersion, ...state };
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
            return checked(() => playInstalled(frame, row, { ...replica, exclusive: checked }, options));
        },

        exportDatabase,
        close,
    };
}

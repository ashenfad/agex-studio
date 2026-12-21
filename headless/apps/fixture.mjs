import { openHubStore } from "../store.mjs";
import { HubDatabases } from "./databases.mjs";

// Discard every in-memory reference and reopen the same installation.
export async function openHub(directory, init = false) {
    const host = await openHubStore(directory, { init });
    const apps = new HubDatabases(host);
    return {
        apps, store: host.store, hubId: host.identity.id,
        async close() {
            try { await apps.close(); }
            finally { host.close(); }
        },
    };
}

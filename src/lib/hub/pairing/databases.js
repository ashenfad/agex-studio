import { installedApps } from "../../app-catalog.js";
import { errorText } from "../../errors.js";
import { followDatabase } from "../follow.js";
import { installation } from "../installation.js";

/** Only bridge existing installations with a matching local catalog
 * entry. A disconnect never uninstalls an app or resets its edits.
 * @param {string} hubId @param {Map<string, MessagePort>} ports
 * @param {AbortSignal} signal @param {(message: string) => void} warn */
export async function followInstalled(hubId, ports, signal, warn) {
    if (!ports.size || signal.aborted) return;
    const rows = await installedApps.list();
    for (const [databaseId, port] of ports) {
        if (signal.aborted) return;
        const row = rows.find(item => item.hubId === hubId && item.databaseId === databaseId);
        if (!row) {
            port.postMessage({ closed: true });
            port.close();
            continue;
        }
        /** @param {unknown} error */
        function failed(error) {
            if (!signal.aborted) warn("App sync failed. " + errorText(error));
        }
        try {
            const app = await installation(row);
            if (signal.aborted) {
                await app.close();
                return;
            }
            const leave = followDatabase(app, port, result => {
                if (result.state !== "synced") warn(result.detail);
            }, failed);
            // A write in another tab may not have a live Hub connection.
            let checking = false;
            const poll = setInterval(async () => {
                if (checking || document.hidden) return;
                checking = true;
                try {
                    const state = await app.status();
                    if (state.warning) warn(state.warning);
                    else if (!state.confirmed && !signal.aborted) {
                        const result = await app.sync();
                        if (result.state !== "synced") warn(result.detail);
                    }
                } catch (error) { failed(error); }
                finally { checking = false; }
            }, 10000);
            signal.addEventListener("abort", () => {
                clearInterval(poll);
                leave();
                void app.close().catch(failed);
            }, { once: true });
        } catch (error) {
            port.close();
            failed(error);
        }
    }
}

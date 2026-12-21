import { join } from "node:path";
import { PortHost } from "../src/lib/hub/port-host.js";
import { DurableRequestLedger } from "./ledger.mjs";
import { SiteApprovals } from "./approvals.mjs";
import { openSessions } from "./sessions.mjs";

// Own the live sessions and ledger for one already locked store. The
// caller owns the browser processes and closes the store last.
export async function openRuntime(options) {
    // Initialization can run on the published browser packages. Only
    // serving requires the Node kvsql backend from the matching build.
    const { HubDatabases } = await import("./apps/databases.mjs");
    const ledger = new DurableRequestLedger(join(options.directory, "admissions.sqlite"));
    const approvals = new SiteApprovals();
    const apps = new HubDatabases(options);
    let studio;
    try {
        studio = await openSessions({ ...options, ledger, apps, approvals });
    } catch (error) {
        approvals.close();
        try { await apps.close(); }
        finally { ledger.close(); }
        throw error;
    }
    const controls = options.browser ? approvals.controls : {};
    const host = new PortHost(studio, { ledger, controls });
    const { hub } = studio;
    const command = (method, execute) => (name, arg, requestId) =>
        ledger.run(requestId, { name, method, args: [arg] }, () => execute(name, arg, requestId));
    return {
        studio, apps,
        send: command("send", hub.sendTracked),
        resume: command("resume", hub.resume),
        abandon: command("abandon", hub.abandon),
        serve: port => host.serve(port, ["sessions", "turns", "files", "recovery", "approvals"]),
        async close() {
            host.close();
            approvals.close();
            try { await studio.close(); }
            finally {
                try { await apps.close(); }
                finally { ledger.close(); }
            }
        },
    };
}

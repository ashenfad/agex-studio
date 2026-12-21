import { join } from "node:path";
import { PortHost } from "../src/lib/hub/port-host.js";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

// Own the live sessions and ledger for one already locked store. The
// caller owns the browser processes and closes the store last.
export async function openRuntime(options) {
    const ledger = new DurableRequestLedger(join(options.directory, "admissions.sqlite"));
    let studio;
    try {
        studio = await openSessions({ ...options, ledger });
    } catch (error) {
        ledger.close();
        throw error;
    }
    const host = new PortHost(studio, { ledger });
    const { hub } = studio;
    const command = (method, execute) => (name, arg, requestId) =>
        ledger.run(requestId, { name, method, args: [arg] }, () => execute(name, arg, requestId));
    return {
        studio,
        send: command("send", hub.sendTracked),
        resume: command("resume", hub.resume),
        abandon: command("abandon", hub.abandon),
        serve: port => host.serve(port, ["sessions", "turns", "files", "recovery"]),
        async close() {
            host.close();
            try { await studio.close(); }
            finally { ledger.close(); }
        },
    };
}

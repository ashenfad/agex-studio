import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFile } from "node:fs/promises";
import { mock } from "node:test";
import { HubClock } from "../clock.mjs";
import { openHubStore } from "../store.mjs";

const [, , directory, receipt, when] = process.argv;
mock.method(Date, "now", () => Date.parse(when));
const { store } = await openHubStore(directory, { init: true });

// Act like an external service. Signal the parent once the write is
// durable outside the workspace, before the command can report success.
async function report({ args }) {
    await appendFile(receipt, args[0] + "\n");
    process.send(args[0]);
    await once(process, "message");
    throw new Error("Unexpected release of the scheduled command");
}

const ws = await store.open("home", { profile: { commands: { report } } });
await ws.files.write("cron/send.cron",
    `# home=home since=2025-12-31T00:00Z late=1h\n@at ${when} report "$CRON_FIRE"\n`);
const clock = new HubClock({ workspaces: () => [ws], hold: () => null, interval: 0 });
const [fire] = await clock.tick();
assert.equal(fire?.name, "send");
throw new Error("Command finished before the crash: " + JSON.stringify(await fire.result));

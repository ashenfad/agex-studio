import { once } from "node:events";
import { ScriptedProvider } from "agex-ts";
import { openHubStore } from "../store.mjs";
import { name, prompt, reply, requestId, start } from "./fixture.mjs";

const [, , path, phase] = process.argv;
const handle = await openHubStore(path, { init: true, name: "Home" });
const workspace = await handle.store.open(name);
await workspace.close();

// No sleeps. Signal the parent at the precise interruption point.
// Deliberately bypass normal shutdown.
const blocked = Promise.withResolvers();
async function hold() {
    blocked.resolve();
    await once(process, "message");
    throw new Error("Unexpected release of the process-kill fixture");
}

const kv = handle.store.repo.store;
const checkpoint = "studio/checkpoints/" + name;
if (phase === "unbound") {
    // The checkpoint is durable, but the request has no run ID or
    // admission reply in its separate ledger yet.
    const set = kv.set.bind(kv);
    kv.set = async (key, value) => {
        await set(key, value);
        if (key === checkpoint) {
            const { snapshot } = JSON.parse(new TextDecoder().decode(value));
            process.send({ type: "started", runId: snapshot.runId });
            await hold();
        }
    };
} else if (phase === "committed") {
    // Pause between the terminal turn commit and checkpoint cleanup.
    // The stale checkpoint must not overwrite the final answer.
    const remove = kv.remove.bind(kv);
    kv.remove = key => key === checkpoint ? hold() : remove(key);
}

let requests = 0;
const model = new ScriptedProvider(async () => {
    ++requests;
    if (phase === "committed") return reply({ text: "Already finished" });
    if (phase === "generation" || (phase === "round" && requests === 2)) await hold();
    if (requests > 1) throw new Error("Missed the intended interruption point");
    const call = phase === "round"
        ? { name: "terminal", args: { command: "echo once >> /workspace/report" } }
        : { name: "send_report", args: {} };
    return reply({ tool_calls: [call] });
});
const runtime = await start(handle, model, hold);
if (phase === "generation") {
    const chat = runtime.studio.opened(name);
    await chat.session.inbox.putSchedule("Opening alert", { origin: "report", fire: "before-crash", final: true });
}
const admission = await runtime.send(name, prompt, requestId);
await blocked.promise;
process.send(admission);

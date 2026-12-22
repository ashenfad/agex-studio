import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Policy, ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished } from "vitest";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

const step = text => ({ kind: "model", text, thinking: "", fail: "", tool_calls: [], input_tokens: 900 });
const runner = { worker: { target: "browser", factory() { throw new Error("Unexpected worker"); } } };
const file = name => ({ name, bytes: new TextEncoder().encode(name) });

async function open(steps, options) {
    const root = mkdtempSync(join(tmpdir(), "hub-files-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    const store = await Store.open(new Memory());
    await (await store.open("home")).close();
    const model = new ScriptedProvider(steps);
    const studio = await openSessions({ store, model, runner, ledger, keys: { agentSecrets: () => ({}) }, ...options });
    onTestFinished(async () => {
        await studio.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    });
    await studio.hub.openSession("home");
    const chat = studio.opened("home");
    async function send(text, id = crypto.randomUUID()) {
        const ended = Promise.withResolvers();
        const leave = chat.watch(update => update.type === "ended" && (leave(), ended.resolve()));
        const result = await ledger.run(id, { method: "send", name: "home", args: [text] }, () => studio.hub.sendTracked("home", text, id));
        return { result, ended: ended.promise };
    }
    return { studio, chat, model, send, files: () => chat.ws.files.list("/workspace", { recursive: true }) };
}

it("changes files between turns, never beside one", async () => {
    const gate = Promise.withResolvers();
    const f = await open([async () => { await gate.promise; return step("Done"); }]);
    const paths = await f.chat.importFiles([file("a.csv"), file("b.csv")]);
    expect(paths).toEqual(["/workspace/uploads/a.csv", "/workspace/uploads/b.csv"]);
    expect(f.chat.ws.uncommitted).toBe(false);
    const { ended } = await f.send(`[attached: ${JSON.stringify(paths)}]\nChart these`);
    await expect(f.chat.importFiles([file("late")])).rejects.toThrow("A turn is running");
    await expect(f.chat.removeFile("uploads/a.csv")).rejects.toThrow("A turn is running");
    gate.resolve();
    await ended;
    expect(JSON.stringify(f.model.seen[0])).toContain("uploads/a.csv");
    // Named for the words, not the files.
    expect((await f.studio.hub.listSessions())[0].title).toBe("Chart these");
    await f.chat.removeFile("uploads/a.csv");
    expect(await f.files()).toEqual(expect.not.arrayContaining(["uploads/a.csv", "uploads/late"]));
    expect(await f.files()).toContain("uploads/b.csv");
});

it("names the files of messages that waited before all their words", async () => {
    const f = await open([step("Done")]);
    await f.chat.session.inbox.put("First");
    const { ended } = await f.send('[attached: ["/workspace/uploads/a.csv"]]\nSecond');
    await ended;
    const [run] = await f.chat.session.runs();
    expect(run.messages[0].parts[0].text).toBe('[attached: ["/workspace/uploads/a.csv"]]\nFirst\n\nSecond');
});

it("measures the next request once a turn has run, and says when it folds", async () => {
    const f = await open([step("Done")], { compaction: new Policy(20_000) });
    expect(await f.studio.hub.context("home")).toEqual({ tokens: null, budget: 20_000, folds: 0 });
    await (await f.send("Hello")).ended;
    const { tokens } = await f.studio.hub.context("home");
    expect(tokens).toBeGreaterThan(0);

    const unknown = await open([step("Done")]);
    expect(await unknown.studio.hub.context("home")).toMatchObject({ budget: 0 });
});

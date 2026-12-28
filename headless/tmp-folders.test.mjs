import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { noWorker, step as reply, use } from "./check/scripted.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

it("keeps what an agent writes in a tmp folder out of the session's history", async () => {
    const root = mkdtempSync(join(tmpdir(), "hub-tmp-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    const store = await Store.open(new Memory());
    await (await store.open("home")).close();
    const background = { paused: () => false, allowance: () => ({ status: () => ({ left: 1 }), take: () => true, heard() {} }) };
    const model = new ScriptedProvider([
        use("terminal", { command: "mkdir -p app/tmp && echo one > app/tmp/out.js && echo two > app/tmp/out.js" }),
        use("terminal", { command: "cat app/tmp/out.js > app/kept.js" }),
        reply({ text: "Done.", input_tokens: 900 }),
    ]);
    const studio = await openSessions({ store, model, runner: noWorker, ledger, background });
    onTestFinished(async () => {
        await studio.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    });
    await studio.hub.openSession("home");
    const read = async path => new TextDecoder().decode(await (await store.resolve("home")).files.fs.read(path));
    await ledger.run("one", { method: "send", name: "home", args: ["Build it"] }, () => studio.hub.sendTracked("home", "Build it", "one"));
    await vi.waitFor(async () => expect(await read("/workspace/app/kept.js")).toBe("two\n"));

    const saved = new Set();
    for await (const { hash } of store.repo.log({ branch: "home" })) for (const key of await (await store.repo.snapshot({ commit: hash })).keys()) saved.add(key);
    expect([...saved].filter((key) => key.includes("/tmp/"))).toEqual([]);
});

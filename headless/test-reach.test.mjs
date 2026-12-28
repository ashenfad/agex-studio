import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { SiteApprovals } from "./approvals.mjs";
import { HubDatabases } from "./apps/databases.mjs";
import { noWorker, step as reply, use } from "./check/scripted.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

it("tells a test when the agent is at work, and when its app or data has changed", async () => {
    const root = mkdtempSync(join(tmpdir(), "hub-reach-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    const store = await Store.open(new Memory());
    await (await store.open("home")).close();
    const apps = new HubDatabases({ directory: root, store, identity: { id: "hub" } });
    const background = { paused: () => false, allowance: () => ({ status: () => ({ left: 1 }), take: () => true, heard() {} }) };
    const seen = [];
    /** What `test_app` is given for the session. */
    let given;
    const look = async () => ({ head: given.ws.head, data: await given.reach.data(), running: given.reach.running() });
    const browser = {
        tools(options) {
            if (options.ws.session === "home") given ??= options;
            return [{
                name: "test_app", description: "Test", parameters: { type: "object", properties: {} },
                async call({ write } = {}) {
                    if (write) await (await apps.database("home")).query(write);
                    seen.push(await look());
                    return { text: "ok", images: [] };
                },
            }];
        },
    };
    const model = new ScriptedProvider([
        use("test_app", {}), use("test_app", {}),
        use("terminal", { command: "mkdir -p app && echo hi > app/index.html" }), use("test_app", {}),
        use("test_app", { write: "CREATE TABLE t (id INTEGER PRIMARY KEY NOT NULL)" }), use("test_app", { write: "INSERT INTO t VALUES (1)" }), use("test_app", {}),
        reply({ text: "Done.", input_tokens: 900 }),
    ]);
    const studio = await openSessions({ store, model, runner: noWorker, ledger, background, browser, apps, approvals: new SiteApprovals() });
    onTestFinished(async () => {
        await studio.close();
        await apps.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    });
    await studio.hub.openSession("home");
    await ledger.run("one", { method: "send", name: "home", args: ["Build it"] }, () => studio.hub.sendTracked("home", "Build it", "one"));
    await vi.waitFor(() => expect(seen).toHaveLength(6), { timeout: 8000 });
    await vi.waitFor(() => expect(given.reach.running()).toBe(false), { timeout: 8000 });
    const [first, same, edited, made, wrote, after] = seen;
    expect(seen.every(({ running }) => running)).toBe(true);
    expect([first.data, same.data, edited.data]).toEqual(["", "", ""]);
    expect(same.head).toBe(first.head);
    expect(edited.head).not.toBe(same.head);
    expect(made.data).not.toBe("");
    expect(wrote.data).not.toBe(made.data);
    expect(after.data).toBe(wrote.data);
}, 20_000);

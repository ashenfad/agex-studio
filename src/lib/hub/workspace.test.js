import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, scheduleStatuses } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { SessionBusy, TURN_LOCK } from "../gate.js";
import { Studio } from "../studio.svelte.js";
import { workspaceActions } from "./workspace.js";

let store, studio, actions, chat, uninstall;
vi.mock("../store.js", async (original) => ({ ...await original(), openStore: async () => store }));
vi.mock("../settings.js", async (original) => {
    const real = await original();
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("../scripted.js", async (original) => ({
    ...await original(),
    scriptedNow: () => new ScriptedProvider(() => ({
        kind: "model", text: "Done.", thinking: "", tool_calls: [], fail: "", input_tokens: 0, output_tokens: 0,
    })),
}));

beforeEach(async () => {
    uninstall = installLocks(new FakeLocks());
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    store = await Store.open(new Memory());
    const ws = await store.open("one");
    await ws.files.write("nested/data", new Uint8Array([255, 0]));
    await ws.close();
    studio = new Studio();
    actions = workspaceActions(studio);
    await studio.hub.openSession("one");
    chat = studio.opened("one");
});

afterEach(async () => {
    await studio.hub.shutdown();
    for (const session of studio.openSessions()) await studio.retire(session);
    vi.unstubAllGlobals();
    uninstall();
});

it("reads detached bytes under the open chat's workspace only", async () => {
    expect(await actions.files("one")).toContain("nested/data");
    const bytes = await actions.readFile("one", "nested/data");
    bytes.fill(1);
    expect(await actions.readFile("one", "nested/data")).toEqual(new Uint8Array([255, 0]));
    for (const path of [null, "", "/workspace/nested/data", "../etc", "nested/../../etc", "a\\b", "a//b"]) {
        await expect(actions.readFile("one", path)).rejects.toThrow(/workspace-relative/);
    }
    await (await store.open("one.delegate")).close();
    await studio.ensureOpen("one.delegate");
    for (const name of ["one.delegate", "missing", "one@" + chat.ws.head]) {
        await expect(actions.files(name)).rejects.toThrow(/not open/);
    }
    expect(await store.exists("missing")).toBe(false);
});

it("forks history and files without selecting or starting the child", async () => {
    await chat.say("hello");
    await chat.ws.terminal("ws-at --name check +1h 'echo hello'");
    expect((await scheduleStatuses(chat.ws)).schedules.get("check").state).toBe("active");
    const head = await actions.head("one");
    const child = await actions.fork("one", "Child", head);
    expect(studio.opened(child)).toBeUndefined();
    expect(studio.current).toBeNull();
    expect(studio.sessions).toContainEqual(expect.objectContaining({ name: child, title: "Child" }));
    expect(await studio.hub.getRuns(child)).toHaveLength(1);
    expect(await actions.head("one")).toBe(head);
    await expect(actions.files(child)).rejects.toThrow(/not open/);
    await studio.hub.openSession(child);
    expect(await actions.files(child)).toContain("nested/data");
    const copied = await scheduleStatuses(studio.opened(child).ws);
    expect(copied.schedules.get("check").state).toBe("not enabled here");
});

it("undo returns the new head and keeps the host's redo", async () => {
    await chat.say("hello");
    const head = await actions.head("one");
    await expect(actions.undo("one", "missing", head)).rejects.toThrow(/Unknown run/);
    const undone = await actions.undo("one", chat.runs[0].runId, head);
    expect(undone).not.toBe(head);
    expect(await actions.head("one")).toBe(undone);
    expect(await studio.hub.getRuns("one")).toEqual([]);
    await chat.redo();
    expect(await studio.hub.getRuns("one")).toHaveLength(1);
});

it("rejects both a stale request and a stale local worktree after another tab commits", async () => {
    await chat.say("hello");
    const old = await actions.head("one");
    const mutate = (head) => Promise.all([
        expect(actions.undo("one", chat.runs[0].runId, head)).rejects.toThrow(/Stale/),
        expect(actions.fork("one", "Child", head)).rejects.toThrow(/Stale/),
    ]);
    let pending;
    const tip = await chat.edit(async () => {
        // The request is fresh on arrival. Only a check inside the gate
        // will see the second writer's advance.
        pending = mutate(old);
        const other = await store.open("one");
        await other.files.write("new", "another tab");
        const head = other.head;
        await other.close();
        return head;
    });
    await pending;
    expect(chat.ws.head).toBe(old);
    await mutate(tip);
    expect(await actions.head("one")).toBe(tip);
    expect(await store.sessions()).toEqual(["one"]);
});

it("refuses mutations while another tab holds the turn lock", async () => {
    const head = await actions.head("one");
    await navigator.locks.request(TURN_LOCK + "one", async () => {
        await expect(actions.undo("one", "run", head)).rejects.toBeInstanceOf(SessionBusy);
        await expect(actions.fork("one", "Child", head)).rejects.toBeInstanceOf(SessionBusy);
    });
});

it("adds files under uploads by local Studio's rules, all of them or none, and deletes one", async () => {
    const file = (name, text = name) => ({ name, bytes: new TextEncoder().encode(text) });
    expect(await actions.importFiles("one", [file("a.txt"), file("../b/c.txt"), file("..")])).toEqual([
        "/workspace/uploads/a.txt", "/workspace/uploads/.._b_c.txt", "/workspace/uploads/..file",
    ]);
    // One of the same name is replaced.
    await actions.importFiles("one", [file("a.txt", "newer")]);
    expect(new TextDecoder().decode(await actions.readFile("one", "uploads/a.txt"))).toBe("newer");
    // A folder in the way of the second: the first isn't left behind.
    await chat.ws.files.write("uploads/taken/x", "1");
    const head = await actions.head("one");
    await expect(actions.importFiles("one", [file("first"), file("taken")])).rejects.toThrow();
    expect(chat.ws.uncommitted).toBe(false);
    expect(await actions.head("one")).toBe(head);
    expect(await actions.files("one")).not.toContain("uploads/first");

    await actions.removeFile("one", "uploads/a.txt");
    expect(await actions.files("one")).not.toContain("uploads/a.txt");
    await expect(actions.removeFile("one", "uploads")).rejects.toThrow();
    await expect(actions.removeFile("one", "../etc")).rejects.toThrow(/workspace-relative/);
});

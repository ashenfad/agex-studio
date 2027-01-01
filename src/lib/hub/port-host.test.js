import { execFileSync } from "node:child_process";
import { expect, it, onTestFinished, vi } from "vitest";
import { RequestLedger } from "./admission.js";
import { News } from "./news.js";
import { PortHost } from "./port-host.js";
import { RemoteHub } from "./remote.js";

it("loads the port host in plain Node without a browser or Svelte compiler", () => {
    execFileSync(process.execPath, ["--input-type=module", "-e", "import './src/lib/hub/port-host.js'"]);
});

async function open(hub, options, capabilities, chat = { ws: {} }) {
    const host = new PortHost({
        hub: {
            openSession: async (name) => ({ name }),
            watch: () => () => {},
            ...hub,
        },
        opened: () => chat,
        beingDeleted: () => false,
    }, options);
    const { port1, port2 } = new MessageChannel();
    host.serve(port1, capabilities);
    onTestFinished(() => host.close());
    const remote = new RemoteHub();
    await remote.connect(port2);
    await remote.openSession("chat");
    return remote;
}

it("binds each request to a method and run across hosts sharing an injected ledger", async () => {
    const started = { type: "started", runId: "r1" };
    const hub = {
        sendTracked: vi.fn(async () => started),
        resume: vi.fn(async () => started),
        abandon: vi.fn(),
    };
    const ledger = new RequestLedger();
    const first = await open(hub, { ledger });
    expect(first.capabilities).toContain("recovery");
    expect(first.capabilities).not.toContain("approvals");
    expect(first.capabilities).not.toContain("schedules");
    await first.send("chat", "hello", "one");
    expect(hub.sendTracked).toHaveBeenCalledExactlyOnceWith("chat", "hello", "one");
    await expect(first.resume("chat", "r1", "two")).resolves.toEqual(started);
    first.disconnect();

    const second = await open(hub, { ledger });
    expect(second.hubId).not.toBe(first.hubId);
    await expect(second.resume("chat", "r1", "two")).resolves.toEqual(started);
    await expect(second.resume("chat", "r2", "two")).rejects.toThrow("different payload");
    await expect(second.abandon("chat", "r1", "two")).rejects.toThrow("different payload");
    expect(hub.resume).toHaveBeenCalledExactlyOnceWith("chat", "r1", "two");
    await second.abandon("chat", "r1", "three");
    expect(hub.abandon).toHaveBeenCalledExactlyOnceWith("chat", "r1", "three");
});

it("requires both recovery handlers, a grant and a valid expected run ID", async () => {
    const hub = { resume: vi.fn(), abandon: vi.fn() };
    const partial = await open({ resume: hub.resume });
    const restricted = await open(hub, {}, ["sessions", "turns"]);
    for (const remote of [partial, restricted]) {
        expect(remote.capabilities).not.toContain("recovery");
        await expect(remote.resume("chat", "r")).rejects.toThrow("capability");
        await expect(remote.abandon("chat", "r")).rejects.toThrow("capability");
    }
    const remote = await open(hub);
    await expect(remote.resume("chat", "  ")).rejects.toThrow("run ID");
    await expect(remote.abandon("chat", "")).rejects.toThrow("run ID");
    expect(hub.resume).not.toHaveBeenCalled();
    expect(hub.abandon).not.toHaveBeenCalled();
});

const options = {
    providers: [{ id: "openrouter", label: "OpenRouter", models: ["org/model:free"] }],
    defaultModel: "openrouter:org/model:free",
    current: "meridian:previous",
    available: false,
    revision: "r1",
};

it("requires both model handlers and a grant without preventing old Hubs from connecting", async () => {
    const models = { modelOptions: vi.fn(), chooseModel: vi.fn() };
    const older = await open({});
    const partial = await open({}, { models: { modelOptions: models.modelOptions } });
    const restricted = await open({}, { models }, ["sessions", "turns"]);
    for (const remote of [older, partial, restricted]) {
        expect(remote.capabilities).not.toContain("models");
        await expect(remote.modelOptions("chat")).rejects.toThrow("capability");
        await expect(remote.chooseModel("chat", options.defaultModel, "r1")).rejects.toThrow("capability");
    }
    expect(models.modelOptions).not.toHaveBeenCalled();
    expect(models.chooseModel).not.toHaveBeenCalled();
});

it("returns public fields for opened sessions and deduplicates model changes across ports", async () => {
    const ledger = new RequestLedger();
    const privateOptions = {
        ...options,
        providers: [{ ...options.providers[0], apiKey: "secret", url: "private" }],
        token: "secret",
    };
    const changed = { ...options, revision: "r2", available: true, current: options.defaultModel };
    const models = {
        modelOptions: vi.fn(() => privateOptions),
        chooseModel: vi.fn(async () => ({ ...changed, token: "secret", providers: privateOptions.providers })),
    };
    const remote = await open({}, { models, ledger });
    expect(remote.capabilities).toContain("models");
    await expect(remote.modelOptions("other")).rejects.toThrow("open the session");
    await expect(remote.chooseModel("other", options.defaultModel, "r1")).rejects.toThrow("open the session");
    await expect(remote.modelOptions("chat")).resolves.toStrictEqual(options);
    expect(models.modelOptions).toHaveBeenCalledExactlyOnceWith("chat");
    await expect(remote.chooseModel("chat", options.defaultModel, "r1", "pick")).resolves.toStrictEqual(changed);

    const second = await open({}, { models, ledger });
    await expect(second.chooseModel("chat", options.defaultModel, "r1", "pick")).resolves.toStrictEqual(changed);
    await expect(second.chooseModel("chat", "openrouter:custom", "r1", "pick")).rejects.toThrow("different payload");
    await expect(second.chooseModel("chat", options.defaultModel, "r2", "pick")).rejects.toThrow("different payload");
    expect(models.chooseModel).toHaveBeenCalledExactlyOnceWith("chat", options.defaultModel, "r1");
});

it("lists a provider's models without what else came with them", async () => {
    const models = { modelOptions: vi.fn(), chooseModel: vi.fn() };
    expect((await open({}, { models })).capabilities).not.toContain("catalog");
    const row = { id: "org/a:free", name: "A", context: 1000, input: 0, output: null, images: true, tools: true };
    const modelList = vi.fn(async () => [{ ...row, apiKey: "secret" }, { ...row, id: "https://bad" }, { id: "b", name: "b", context: "x" }])
        .mockRejectedValueOnce(new Error("HTTP 401")).mockRejectedValueOnce(new Error("token=secret"));
    const remote = await open({}, { models: { ...models, modelList } });
    await expect(remote.modelList("openrouter")).rejects.toThrow(/^HTTP 401$/);
    await expect(remote.modelList("openrouter")).rejects.toThrow(/^Model list unavailable$/);
    await expect(remote.modelList("openrouter")).resolves.toStrictEqual([
        row, { id: "b", name: "b", context: null, input: null, output: null, images: null, tools: null },
    ]);
    expect(modelList).toHaveBeenLastCalledWith("openrouter");
    await expect(remote.modelList("")).rejects.toThrow("invalid provider");
});

it("exposes safe refusals while hiding provider errors and malformed choices", async () => {
    const models = {
        modelOptions: () => ({ ...options, providers: [{ ...options.providers[0], models: [{ apiKey: "secret" }] }] }),
        chooseModel: vi.fn().mockRejectedValueOnce(new Error("Session busy"))
            .mockRejectedValueOnce(new Error("The model choice changed. Refresh and try again."))
            .mockRejectedValue(new Error("token=secret")),
    };
    const remote = await open({}, { models });
    await expect(remote.modelOptions("chat")).rejects.toThrow("Hub model options unavailable");
    await expect(remote.chooseModel("chat", options.defaultModel, "r1")).rejects.toThrow("Session busy");
    await expect(remote.chooseModel("chat", options.defaultModel, "r1")).rejects.toThrow("The model choice changed");
    await expect(remote.chooseModel("chat", options.defaultModel, "r1")).rejects.toThrow("Hub model options unavailable");
});

it("serves what goes on beside a turn, and only a session's own delegates", async () => {
    const report = { delegates: [], background: [], queued: [{ id: "q.1", text: "Also this" }] };
    const run = { runId: "d1" };
    let tell;
    const left = vi.fn();
    const activity = {
        activity: vi.fn(async () => report),
        withdraw: vi.fn(async () => true),
        stopCall: vi.fn(async () => {}),
        delegateRuns: vi.fn(async () => [run]),
        delegateFile: vi.fn(async () => new Uint8Array([1])),
        watchDelegate: vi.fn((name, child, listener) => {
            tell = listener;
            listener({ type: "snapshot", live: { prompt: "Count", events: [] } });
            return left;
        }),
    };
    const old = await open({});
    expect(old.capabilities).not.toContain("activity");
    const remote = await open({}, { activity });
    await expect(remote.activity("chat")).resolves.toEqual(report);
    await expect(remote.withdraw("chat", "q.1", "w")).resolves.toBe(true);
    await expect(remote.withdraw("chat", "q.1", "w")).resolves.toBe(true);
    expect(activity.withdraw).toHaveBeenCalledExactlyOnceWith("chat", "q.1");

    const delegates = remote.delegatesOf("chat");
    await expect(delegates.getRuns("chat.scout")).resolves.toEqual([run]);
    for (const name of ["chat", "other.scout", "chat.scout.notes", "chat.", "chat.a/b", "chat.scout@1"]) {
        await expect(delegates.getRuns(name)).rejects.toThrow("invalid delegate");
    }
    expect(activity.delegateRuns).toHaveBeenCalledOnce();

    const seen = [];
    const leave = delegates.watch("chat.scout", (update) => seen.push(update));
    await vi.waitFor(() => expect(seen).toEqual([{ type: "snapshot", live: { prompt: "Count", events: [] } }]));
    tell({ type: "ended", status: "completed", reply: "Three", error: null });
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ type: "ended", reply: "Three" }));
    leave();
    await vi.waitFor(() => expect(left).toHaveBeenCalledOnce());
});

it("adds files sent in parts only once all of them are there", async () => {
    const chat = { ws: {}, importFiles: vi.fn(async (files) => files.map(({ name }) => "/workspace/uploads/" + name)) };
    const ledger = new RequestLedger();
    const remote = await open({}, { ledger }, undefined, chat);
    const big = Uint8Array.from({ length: 2.5 * 1024 * 1024 }, (_, i) => i % 251);
    const files = [{ name: "big.bin", bytes: big }, { name: "empty", bytes: new Uint8Array(0) }, { name: "a.txt", bytes: new Uint8Array([1, 2]) }];
    await expect(remote.importFiles("chat", files, "u1")).resolves.toEqual(["/workspace/uploads/big.bin", "/workspace/uploads/empty", "/workspace/uploads/a.txt"]);
    const [got] = chat.importFiles.mock.calls[0];
    expect(got.map(({ name, bytes }) => [name, bytes.length])).toEqual([["big.bin", big.length], ["empty", 0], ["a.txt", 2]]);
    expect(Buffer.compare(got[0].bytes, big)).toBe(0);
    expect([...got[2].bytes]).toEqual([1, 2]);
    // Asked again after a lost reply, it isn't added again.
    await remote.importFiles("chat", files, "u1");
    expect(chat.importFiles).toHaveBeenCalledOnce();
    await expect(remote.importFiles("other", files)).rejects.toThrow("open the session");
});

it("drops an upload cut off with its connection", async () => {
    const chat = { ws: {}, importFiles: vi.fn(async () => []) };
    const host = new PortHost({ hub: { openSession: async (name) => ({ name }), watch: () => () => {} }, opened: () => chat, beingDeleted: () => false });
    onTestFinished(() => host.close());
    /** A peer that says what it likes. */
    const connect = async () => {
        const { port1, port2 } = new MessageChannel();
        host.serve(port1);
        const ask = (message) => new Promise((resolve) => {
            port2.onmessage = ({ data }) => resolve(data);
            port2.postMessage(message);
        });
        await ask({ type: "hello", version: 1, requires: ["sessions", "turns"], supports: ["edits"] });
        const call = (method, args, requestId) => ask({ type: "call", id: crypto.randomUUID(), hubId: host.hubId, method, name: "chat", args, requestId });
        await call("openSession", []);
        return { call, port: port2 };
    };
    const first = await connect();
    expect(await first.call("uploadPart", ["u1", new Uint8Array(4)])).toMatchObject({ type: "reply" });
    first.port.postMessage({ type: "disconnect" });
    const second = await connect();
    expect(await second.call("importFiles", ["u1", [{ name: "a", size: 4 }]], "r1")).toMatchObject({ type: "failure", message: expect.stringContaining("incomplete") });
    // Or one that says less than it sent.
    await second.call("uploadPart", ["u2", new Uint8Array(4)]);
    expect(await second.call("importFiles", ["u2", [{ name: "a", size: 3 }]], "r2")).toMatchObject({ type: "failure" });
    expect(chat.importFiles).not.toHaveBeenCalled();
});

it("deletes only a file of the workspace's own", async () => {
    const chat = { ws: {}, removeFile: vi.fn(async () => {}) };
    const remote = await open({}, {}, undefined, chat);
    for (const path of ["", "/etc/passwd", "../x", "uploads/../../x", "a//b", "a\\b", "a\0b", "./a"]) {
        await expect(remote.removeFile("chat", path)).rejects.toThrow("workspace-relative");
    }
    for (const path of ["skills", "skills/scheduling/SKILL.md"]) await expect(remote.removeFile("chat", path)).rejects.toThrow("Skills");
    expect(chat.removeFile).not.toHaveBeenCalled();
    await remote.removeFile("chat", "uploads/a.txt", "r1");
    await remote.removeFile("chat", "uploads/a.txt", "r1");
    expect(chat.removeFile).toHaveBeenCalledExactlyOnceWith("uploads/a.txt");
});

it("says how full the context is only on a Hub that measures it", async () => {
    const report = { tokens: 1200, budget: 150000, folds: 0 };
    const old = await open({});
    expect(old.capabilities).not.toContain("context");
    await expect(old.context("chat")).rejects.toThrow("capability");
    const remote = await open({ context: vi.fn(async () => report) });
    await expect(remote.context("chat")).resolves.toEqual(report);
});

it("tells every device listening of a session made or renamed on one, until it leaves", async () => {
    const news = new News(0);
    const manage = { createSession: async () => "new", renameSession: vi.fn(), sessionSize: async () => 1 };
    for (const method of ["forkSession", "trash", "trashSession", "restoreSession", "emptyTrash", "redo"]) manage[method] = async () => {};
    const host = new PortHost({ hub: { openSession: async (name) => ({ name }), watch: () => () => {} }, opened: () => ({ ws: {} }), beingDeleted: () => false },
        { news, manage, replicas: {} });
    onTestFinished(() => host.close());
    const device = async () => {
        const { port1, port2 } = new MessageChannel();
        host.serve(port1);
        const remote = new RemoteHub();
        await remote.connect(port2);
        const heard = vi.fn();
        await remote.listen(heard);
        return { remote, heard };
    };
    const [one, two] = [await device(), await device()];
    await one.remote.sessionSize("chat");
    expect(two.heard).not.toHaveBeenCalled();
    await one.remote.createSession();
    await vi.waitFor(() => expect([one.heard, two.heard].map((heard) => heard.mock.calls.length)).toEqual([1, 1]));
    two.remote.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await one.remote.renameSession("chat", "Next");
    await vi.waitFor(() => expect(one.heard).toHaveBeenCalledTimes(2));
    expect(two.heard).toHaveBeenCalledTimes(1);
});

it("offers news only with a list to read again", async () => {
    const remote = await open({}, { news: new News() });
    expect(remote.capabilities).not.toContain("news");
    await expect(remote.listen(() => {})).rejects.toThrow("capability");
});

it("negotiates ChatGPT status separately and projects only known states and timestamps", async () => {
    const models = { modelOptions: vi.fn(), chooseModel: vi.fn(), modelList: vi.fn() };
    expect((await open({}, { models })).capabilities).not.toContain("chatgpt");
    const chatgptStatus = vi.fn()
        .mockReturnValueOnce({ state: "ready", lastSuccess: 123, token: "secret", email: "private" })
        .mockReturnValueOnce({ state: "sign-in", lastSuccess: "secret" })
        .mockReturnValueOnce({ state: "secret" })
        .mockImplementationOnce(() => { throw new Error("secret"); });
    const remote = await open({}, { models: { ...models, chatgptStatus } });
    expect(remote.capabilities).toContain("chatgpt");
    expect(await remote.chatgptStatus()).toStrictEqual({ state: "ready", lastSuccess: 123 });
    expect(await remote.chatgptStatus()).toStrictEqual({ state: "sign-in", lastSuccess: null });
    for (let i = 0; i < 2; i++) await expect(remote.chatgptStatus()).rejects.toThrow(/^ChatGPT status unavailable$/);
});

it("validates fold overrides and returns only public threshold fields", async () => {
    const policy = { defaultBudget: 100000, override: 50000, window: 32000, effective: 24000 };
    const chooseFold = vi.fn(() => ({ ...options, folding: { ...policy, token: "secret" } }));
    const remote = await open({}, { models: { modelOptions: () => options, chooseModel: () => options, chooseFold } });
    expect(remote.capabilities).toContain("autoFold");
    await expect(remote.chooseFold("chat", 50000, "r1")).resolves.toEqual({ ...options, folding: policy });
    for (const invalid of [1, -1, 9999, 10000.1, "20000"]) {
        await expect(remote.chooseFold("chat", invalid, "r1")).rejects.toThrow(/threshold/);
    }
    expect(chooseFold).toHaveBeenCalledTimes(1);
});

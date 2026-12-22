import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Agent, ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { PortHost } from "../src/lib/hub/port-host.js";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { SiteApprovals } from "./approvals.mjs";
import { checkSite } from "./browser/sites.js";

const request = { domains: ["example.org"], why: "Read the project status" };

it("keeps an agent waiting across disconnects and answers only the named question", async () => {
    const approvals = new SiteApprovals();
    const ws = await (await Store.open(new Memory())).open("chat");
    const model = new ScriptedProvider([
        { kind: "model", tool_calls: [{ name: "request_sites", args: request }] },
        { kind: "model", text: "Approved.", tool_calls: [] },
    ]);
    const session = new Agent({ model }).session(ws, { tools: [approvals.tool("chat")] });
    const chat = { ws };
    const host = new PortHost({
        hub: { openSession: async (name) => ({ name }), watch: () => () => {} },
        opened: () => chat,
        beingDeleted: () => false,
    }, { controls: approvals.controls });
    const remote = new RemoteHub();
    async function connect() {
        const { port1, port2 } = new MessageChannel();
        host.serve(port1);
        await remote.connect(port2, { requires: ["sessions", "approvals"] });
        await remote.openSession("chat");
    }
    onTestFinished(async () => {
        remote.disconnect();
        host.close();
        approvals.close();
        await session.close();
        await ws.close();
    });
    await connect();
    const turn = session.say("read the project status");
    await vi.waitFor(async () => expect(await remote.approvals("chat")).toHaveLength(1));
    const [ask] = await remote.approvals("chat");
    expect(ask).toEqual({ ...request, id: expect.any(String), kind: "sites", hostOnly: false });
    remote.disconnect();
    expect(approvals.sites("chat")).toEqual([]);
    await connect();
    expect(await remote.approvals("chat")).toEqual([ask]);
    await remote.answer("chat", ask.id, true, "yes");
    await expect(turn).resolves.toMatchObject({ status: "completed" });
    await expect(remote.answer("chat", ask.id, true, "yes")).resolves.toBeNull();
    await expect(remote.answer("chat", ask.id, false)).rejects.toThrow("matching");
    checkSite(new URL("https://sub.example.org"), approvals.sites("chat"));
    expect(() => checkSite(new URL("https://sub.example.org"), approvals.sites("other"))).toThrow();
    expect(await remote.approvals("chat")).toEqual([]);
});

it("does not widen grants, reuse old decisions or restore permissions from past runs", async () => {
    const approvals = new SiteApprovals();
    const { controls } = approvals;
    const tool = approvals.tool("chat");
    const first = tool.call(request);
    const [ask] = await controls.approvals("chat");
    await expect(controls.answer("chat", ask.id, "yes")).rejects.toThrow("boolean");
    await expect(controls.answer("different", ask.id, true)).rejects.toThrow("matching");
    await expect(tool.call(request)).resolves.toMatchObject({ isError: true });
    await controls.answer("chat", ask.id, false);
    await expect(first).resolves.toMatchObject({ text: expect.stringContaining("declined") });
    expect(approvals.sites("chat")).toEqual([]);

    const next = tool.call({ ...request, domains: ["WWW.Example.org", "www.example.org"] });
    const [again] = await controls.approvals("chat");
    expect(again.domains).toEqual(["www.example.org"]);
    again.domains.push("example.org");
    await expect(controls.answer("chat", ask.id, true)).rejects.toThrow("matching");
    await controls.answer("chat", again.id, true);
    await next;
    approvals.sites("chat").push("example.org");
    expect(approvals.sites("chat")).toEqual(["www.example.org"]);
    await expect(tool.call({ ...request, domains: ["a.www.example.org"] })).resolves.toMatchObject({ isError: false });
    const waiting = tool.call(request);
    const [stale] = await controls.approvals("chat");
    approvals.close();
    expect((await waiting).isError).toBe(true);
    expect(approvals.sites("chat")).toEqual([]);
    const restarted = new SiteApprovals();
    expect(restarted.sites("chat")).toEqual([]);
    await expect(restarted.controls.answer("chat", stale.id, true)).rejects.toThrow("matching");
});

it("cancels the hold on stop, signal abort or shutdown", async () => {
    const approvals = new SiteApprovals();
    const tool = approvals.tool("chat");
    const stop = new AbortController();
    const call = tool.call(request, { signal: stop.signal });
    const [ask] = await approvals.controls.approvals("chat");
    stop.abort();
    expect((await call).isError).toBe(true);
    await expect(approvals.controls.answer("chat", ask.id, true)).rejects.toThrow("matching");
    const second = tool.call(request);
    const other = approvals.tool("other").call(request);
    approvals.cancel("chat");
    expect((await second).isError).toBe(true);
    expect(await approvals.controls.approvals("other")).toHaveLength(1);
    approvals.close();
    expect((await other).isError).toBe(true);
    expect((await tool.call(request)).isError).toBe(true);
    expect(await approvals.controls.approvals("chat")).toEqual([]);
});

it("asks before a step that commits, one question at a time, granting nothing", async () => {
    const approvals = new SiteApprovals();
    const { controls } = approvals;
    const on = { tab: 1, title: "Book a room", url: "https://example.org/form" };
    const stop = new AbortController();
    const first = approvals.confirm("chat", { step: "Click Reserve", ...on }, stop.signal);
    const second = approvals.confirm("chat", { step: "Click Pay", ...on }, stop.signal);
    expect((await approvals.tool("chat").call(request)).text).toContain("already pending");
    const [ask, ...rest] = await controls.approvals("chat");
    expect(rest).toEqual([]);
    expect(ask).toEqual({ id: expect.any(String), kind: "confirm", hostOnly: false, step: "Click Reserve", ...on });
    await controls.answer("chat", ask.id, true);
    await expect(first).resolves.toBe(true);
    const [next] = await vi.waitFor(async () => {
        const asked = await controls.approvals("chat");
        expect(asked).toHaveLength(1);
        return asked;
    });
    expect(next.step).toBe("Click Pay");
    await expect(controls.answer("chat", ask.id, true)).rejects.toThrow("matching");
    const third = approvals.confirm("chat", { step: "Click Send", ...on }, stop.signal);
    stop.abort();
    await expect(second).rejects.toThrow("cancelled");
    await expect(third).rejects.toThrow("cancelled");
    expect(await controls.approvals("chat")).toEqual([]);
    expect(approvals.sites("chat")).toEqual([]);
});

it("asks for the owner's hands on a tab, and says whether they're done", async () => {
    const approvals = new SiteApprovals();
    const on = { tab: 1, title: "Sign in", url: "https://example.org/login" };
    for (const done of [true, false]) {
        const asked = approvals.handoff("chat", { what: "Sign in", ...on });
        const [question] = await approvals.controls.approvals("chat");
        expect(question).toEqual({ id: expect.any(String), kind: "handoff", hostOnly: false, what: "Sign in", ...on });
        await approvals.controls.answer("chat", question.id, done);
        await expect(asked).resolves.toBe(done);
    }
    const asked = approvals.handoff("chat", { what: "Sign in", ...on });
    approvals.cancel("chat");
    await expect(asked).rejects.toThrow("cancelled");
});

it("refuses invalid or overbroad sites and unrelated permissions before asking", async () => {
    const approvals = new SiteApprovals();
    const tool = approvals.tool("chat");
    for (const domain of ["co.uk", "github.io", "*.com", "localhost", "example.localhost", "127.0.0.1", "https://example.org/", "a@b.com"]) {
        expect((await tool.call({ ...request, domains: [domain] })).isError).toBe(true);
    }
    expect((await tool.call({ ...request, why: "" })).isError).toBe(true);
    expect((await tool.call({ ...request, secret: "api-key" })).isError).toBe(true);
    expect((await approvals.tool("chat.delegate").call(request)).isError).toBe(true);
    expect(await approvals.controls.approvals("chat")).toEqual([]);
});

it("retires the pending question when the agent cancels the turn", async () => {
    const approvals = new SiteApprovals();
    const ws = await (await Store.open(new Memory())).open("chat");
    const model = new ScriptedProvider([{ kind: "model", tool_calls: [{ name: "request_sites", args: request }] }]);
    const session = new Agent({ model }).session(ws, { tools: [approvals.tool("chat")] });
    try {
        const turn = session.say("read the project status");
        await vi.waitFor(async () => expect(await approvals.controls.approvals("chat")).toHaveLength(1));
        session.cancel();
        await expect(turn).resolves.toMatchObject({ status: "cancelled" });
        expect(await approvals.controls.approvals("chat")).toEqual([]);
        expect(approvals.sites("chat")).toEqual([]);
    } finally {
        approvals.close();
        await session.close();
        await ws.close();
    }
});

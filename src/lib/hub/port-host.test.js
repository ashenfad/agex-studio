import { execFileSync } from "node:child_process";
import { expect, it, onTestFinished, vi } from "vitest";
import { RequestLedger } from "./admission.js";
import { PortHost } from "./port-host.js";
import { RemoteHub } from "./remote.js";

it("loads the port host in plain Node without a browser or Svelte compiler", () => {
    execFileSync(process.execPath, ["--input-type=module", "-e", "import './src/lib/hub/port-host.js'"]);
});

async function open(hub, options, capabilities) {
    const chat = { ws: {} };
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

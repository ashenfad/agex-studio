import { it, expect, vi } from "vitest";
import { followDatabase } from "./follow.js";

it("checks heads even on a quiet reconnect and coalesces notices arriving during sync", async () => {
    const port = new EventTarget();
    const leave = vi.fn();
    const first = Promise.withResolvers();
    const last = Promise.withResolvers();
    const app = { status: async () => ({ warning: "" }), connect: () => leave, sync: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise) };
    const updated = vi.fn();
    const stop = followDatabase(app, port, updated, vi.fn());
    const notice = () => port.dispatchEvent(new MessageEvent("message", { data: { type: "changed" } }));
    await Promise.resolve();
    notice();
    notice();
    expect(app.sync).toHaveBeenCalledOnce();
    first.resolve({ state: "synced" });
    await first.promise;
    await Promise.resolve();
    expect(app.sync).toHaveBeenCalledTimes(2);
    stop();
    notice();
    last.resolve({ state: "synced" });
    await last.promise;
    expect(updated).toHaveBeenCalledOnce();
    expect(leave).toHaveBeenCalledOnce();
});

it("does not let queued notices cover up a rejected edit", async () => {
    const port = new EventTarget();
    const app = { status: async () => ({ warning: "" }), connect: () => () => {}, sync: vi.fn(async () => ({ state: "rejected" })) };
    const updated = vi.fn();
    const stop = followDatabase(app, port, updated, vi.fn());
    port.dispatchEvent(new MessageEvent("message", { data: { type: "changed" } }));
    await vi.waitFor(() => expect(updated).toHaveBeenCalledOnce());
    port.dispatchEvent(new MessageEvent("message", { data: { type: "changed" } }));
    await Promise.resolve();
    expect(updated).toHaveBeenCalledWith({ state: "rejected" });
    expect(app.sync).toHaveBeenCalledOnce();
    stop();
});

it("preserves an outstanding recovery warning after reconnect", async () => {
    const port = new EventTarget();
    const app = {
        status: async () => ({ warning: "Recover rejected edits" }),
        connect: () => () => {},
        sync: vi.fn(),
    };
    const stop = followDatabase(app, port, vi.fn(), vi.fn());
    await Promise.resolve();
    port.dispatchEvent(new MessageEvent("message", { data: { type: "changed" } }));
    await Promise.resolve();
    expect(app.sync).not.toHaveBeenCalled();
    stop();
});

it("compares again if another writer notified us before acceptance lost a race", async () => {
    const port = new EventTarget();
    const first = Promise.withResolvers();
    const app = {
        status: async () => ({ warning: "" }),
        connect: () => () => {},
        sync: vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ state: "synced" }),
    };
    const updated = vi.fn();
    const stop = followDatabase(app, port, updated, vi.fn());
    await Promise.resolve();
    expect(app.sync).toHaveBeenCalledOnce();
    port.dispatchEvent(new MessageEvent("message", { data: { type: "changed" } }));
    first.resolve({ state: "waiting" });
    await vi.waitFor(() => expect(updated).toHaveBeenLastCalledWith({ state: "synced" }));
    expect(app.sync).toHaveBeenCalledTimes(2);
    stop();
});

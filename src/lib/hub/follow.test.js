import { it, expect, vi } from "vitest";
import { followDatabase } from "./follow.js";

it("checks heads even on a quiet reconnect and coalesces notices arriving during sync", async () => {
    const port = new EventTarget();
    const leave = vi.fn();
    const first = Promise.withResolvers();
    const last = Promise.withResolvers();
    const app = { connect: () => leave, sync: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise) };
    const updated = vi.fn();
    const stop = followDatabase(app, port, updated, vi.fn());
    const notice = () => port.dispatchEvent(new MessageEvent("message", { data: { type: "changed" } }));
    notice();
    notice();
    expect(app.sync).toHaveBeenCalledOnce();
    first.resolve({ state: "synced" });
    await first.promise;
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
    const app = { connect: () => () => {}, sync: vi.fn(async () => ({ state: "rejected" })) };
    const updated = vi.fn();
    const stop = followDatabase(app, port, updated, vi.fn());
    port.dispatchEvent(new MessageEvent("message", { data: { type: "changed" } }));
    await Promise.resolve();
    expect(updated).toHaveBeenCalledWith({ state: "rejected" });
    expect(app.sync).toHaveBeenCalledOnce();
    stop();
});

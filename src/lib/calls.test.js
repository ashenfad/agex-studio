import { describe, expect, it, vi } from "vitest";
import { deferredChannel } from "./calls.js";

/** A loaded channel that records what it's asked. */
function loadedChannel() {
    /** @type {((event: any) => void)[]} */
    const handlers = [];
    return {
        name: "Sam",
        hasFace: true,
        handlers,
        listen: vi.fn((/** @type {any} */ handler) => {
            handlers.push(handler);
            return () => handlers.splice(handlers.indexOf(handler), 1);
        }),
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {}),
        note: vi.fn(async () => {}),
        respond: vi.fn(async () => {}),
        setMuted: vi.fn(async (/** @type {boolean} */ muted) => muted),
        show: vi.fn(),
        explain: vi.fn(() => "the service's words"),
    };
}

describe("a channel whose service loads as it connects", () => {
    it("knows its name and face at once, and loads nothing until it connects", () => {
        const load = vi.fn(async () => /** @type {any} */ (loadedChannel()));
        const channel = deferredChannel(load, { name: "Sam", hasFace: true });
        expect([channel.name, channel.hasFace]).toEqual(["Sam", true]);
        channel.listen(() => {});
        expect(load).not.toHaveBeenCalled();
    });

    it("passes on what was listened to and shown before it loaded", async () => {
        const inner = loadedChannel();
        const channel = deferredChannel(async () => /** @type {any} */ (inner), { name: "Sam", hasFace: true });
        /** @type {any[]} */
        const heard = [];
        const stop = channel.listen((event) => heard.push(event));
        const media = { video: null, audio: null };
        channel.show(media);
        await channel.connect();
        expect(inner.connect).toHaveBeenCalledOnce();
        expect(inner.show).toHaveBeenCalledWith(media);
        inner.handlers[0]({ type: "connected" });
        expect(heard).toEqual([{ type: "connected" }]);
        stop();
        expect(inner.handlers).toEqual([]);
        await channel.note("context", "hi");
        expect(inner.note).toHaveBeenCalledWith("context", "hi", null);
        expect(channel.explain(new Error("x"))).toBe("the service's words");
    });

    it("never starts a call hung up while it loads", async () => {
        const inner = loadedChannel();
        /** @type {(channel: any) => void} */
        let finish = () => {};
        const channel = deferredChannel(() => new Promise((resolve) => (finish = resolve)), { name: "Sam", hasFace: true });
        const connecting = channel.connect();
        await channel.disconnect();
        finish(inner);
        await expect(connecting).rejects.toThrow(/hung up/);
        expect(inner.connect).not.toHaveBeenCalled();
    });

    it("says to reload a page whose files a newer studio replaced", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const gone = new TypeError("Failed to fetch dynamically imported module: https://agex.studio/assets/phonic-channel-old.js");
        const channel = deferredChannel(async () => Promise.reject(gone), { name: "Sam", hasFace: true });
        const failed = await channel.connect().catch((error) => error);
        expect(channel.explain(failed)).toMatch(/Reload the page and call again/);
    });

    it("explains a failure to load in its own words", async () => {
        const channel = deferredChannel(async () => Promise.reject(new Error("The service's code couldn't load.")), { name: "Sam", hasFace: true });
        await expect(channel.connect()).rejects.toThrow();
        expect(channel.explain(new Error("The service's code couldn't load."))).toBe("The service's code couldn't load.");
    });
});

import { describe, expect, it, vi } from "vitest";
import { RequestLedger } from "./admission.js";

describe("RequestLedger", () => {
    it("shares pending work, binding the ID to the operation, target and arguments", async () => {
        const ledger = new RequestLedger();
        const pending = Promise.withResolvers();
        const execute = vi.fn(() => pending.promise);
        const request = { method: "send", name: "one", prompt: "wait" };
        const first = ledger.run("a", request, execute);
        const second = ledger.run("a", { prompt: "wait", name: "one", method: "send" }, execute);
        for (const change of [{ method: "stop" }, { name: "two" }, { prompt: "go" }]) {
            await expect(ledger.run("a", { ...request, ...change }, execute)).rejects.toThrow("different payload");
        }
        expect(execute).toHaveBeenCalledTimes(1);
        pending.resolve({ bytes: new Uint8Array([1]) });
        const result = await first;
        result.bytes[0] = 2;
        expect((await second).bytes[0]).toBe(1);
        expect((await ledger.run("a", request, execute)).bytes[0]).toBe(1);
        expect(execute).toHaveBeenCalledTimes(1);
        await new RequestLedger().run("a", request, execute);
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it("never replays a mutation after an exception or an uncloneable response", async () => {
        const ledger = new RequestLedger();
        const error = new Error("failed");
        const fail = vi.fn(() => { throw error; });
        await expect(ledger.run("a", {}, fail)).rejects.toThrow("failed");
        error.message = "changed";
        await expect(ledger.run("a", {}, fail)).rejects.toThrow("failed");
        expect(fail).toHaveBeenCalledTimes(1);

        const uncloneable = vi.fn(() => () => {});
        await expect(ledger.run("b", {}, uncloneable)).rejects.toThrow();
        await expect(ledger.run("b", {}, uncloneable)).rejects.toThrow();
        expect(uncloneable).toHaveBeenCalledTimes(1);
    });

    it("refuses missing IDs and lossy JSON payloads before dispatch", async () => {
        const ledger = new RequestLedger();
        const execute = vi.fn();
        for (const id of ["", " ", 1, null]) await expect(ledger.run(id, {}, execute)).rejects.toThrow("request ID");
        const cycle = {};
        cycle.self = cycle;
        for (const value of [NaN, undefined, new Uint8Array(), new Date(), cycle]) {
            await expect(ledger.run("a", { value }, execute)).rejects.toThrow("JSON");
        }
        expect(execute).not.toHaveBeenCalled();
    });
});

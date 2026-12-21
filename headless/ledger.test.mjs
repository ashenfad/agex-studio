import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DurableRequestLedger } from "./ledger.mjs";

const send = { method: "send", name: "chat", args: ["hi"] };

describe("DurableRequestLedger", () => {
    let dir, filename, ledger;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "admission-"));
        filename = join(dir, "ledger.sqlite");
        ledger = new DurableRequestLedger(filename);
    });
    afterEach(() => {
        ledger.close();
        rmSync(dir, { recursive: true, force: true });
    });
    function restart() {
        ledger.close();
        ledger = new DurableRequestLedger(filename);
    }

    it("shares active work and returns independent typed replies across restarts", async () => {
        const gate = Promise.withResolvers();
        const execute = vi.fn(() => {
            ledger.bindRun("a", "r1");
            return gate.promise;
        });
        const first = ledger.run("a", send, execute);
        const second = ledger.run("a", { args: ["hi"], name: "chat", method: "send" }, execute);
        await Promise.resolve();
        expect(ledger.pending()).toEqual([]);
        expect(() => ledger.bindRun("a", "r2")).toThrow("different run");
        expect(() => ledger.recover("a", { value: 1 })).toThrow("active");
        expect(() => ledger.close()).toThrow("active");
        expect(() => new DurableRequestLedger(filename)).toThrow(/locked/);
        gate.resolve({ bytes: new Uint8Array([1]) });
        const result = await first;
        result.bytes[0] = 2;
        expect((await second).bytes[0]).toBe(1);
        restart();
        expect((await ledger.run("a", send, execute)).bytes[0]).toBe(1);
        await expect(ledger.run("a", { ...send, name: "other" }, execute)).rejects.toThrow("different payload");
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it("persists void responses, failures and uncloneable results without replay", async () => {
        const stop = vi.fn();
        const fail = vi.fn(() => { throw new Error("failed after side effect"); });
        const bad = vi.fn(() => () => {});
        for (let i = 0; i < 2; i++) {
            await expect(ledger.run("x", {}, stop)).resolves.toBeUndefined();
            await expect(ledger.run("x\0", {}, fail)).rejects.toThrow("failed after side effect");
            await expect(ledger.run("y", {}, bad)).rejects.toThrow();
            restart();
        }
        for (const fn of [stop, fail, bad]) expect(fn).toHaveBeenCalledTimes(1);
        expect(ledger.pending()).toEqual([]);
    });

    it("refuses invalid inputs without reserving the ID", async () => {
        const execute = vi.fn();
        await expect(ledger.run("", {}, execute)).rejects.toThrow("request ID");
        await expect(ledger.run("a", { key: undefined }, execute)).rejects.toThrow("JSON");
        expect(execute).not.toHaveBeenCalled();
        await ledger.run("a", send, execute);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it("loses a process before and after run assignment, then reconciles each admission exactly once", async () => {
        ledger.close();
        // Exit inside dispatch without unwinding either request or closing SQLite.
        const module = pathToFileURL(join(process.cwd(), "headless/ledger.mjs"));
        const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
            import { DurableRequestLedger } from "${module}";
            const ledger = new DurableRequestLedger(process.argv[1]);
            const send = ${JSON.stringify(send)};
            await ledger.run("before", send, () => ledger.run("after", send, () => {
                ledger.bindRun("after", "r1");
                process.exit(42);
            }));
        `, filename], { encoding: "utf8", timeout: 10000 });
        ledger = new DurableRequestLedger(filename);
        expect(child.status, child.stderr).toBe(42);
        const entries = [
            { requestId: "before", payload: send, runId: null },
            { requestId: "after", payload: send, runId: "r1" },
        ];
        expect(ledger.pending()).toEqual(expect.arrayContaining(entries));
        const execute = vi.fn();
        await expect(ledger.run("before", send, execute)).rejects.toThrow("uncertain");
        await expect(ledger.run("after", send, execute)).rejects.toThrow("uncertain");
        expect(() => ledger.recover("before", {})).toThrow("expected");
        ledger.recover("before", { error: "interrupted" });
        const started = { type: "started", runId: "r1" };
        ledger.recover("after", { value: started });
        restart();
        expect(ledger.pending()).toEqual([]);
        expect(() => ledger.recover("after", { error: "oops" })).toThrow("no pending");
        await expect(ledger.run("before", send, execute)).rejects.toThrow("interrupted");
        await expect(ledger.run("after", send, execute)).resolves.toEqual(started);
        expect(execute).not.toHaveBeenCalled();
    });
});

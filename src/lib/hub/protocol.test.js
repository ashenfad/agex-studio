import { describe, expect, it } from "vitest";
import { CAPABILITIES, VERSION, checkCall, negotiate } from "./protocol.js";

const hello = { version: VERSION, requires: ["sessions", "turns"] };
const peer = negotiate("home", CAPABILITIES, hello);
const send = { type: "call", id: "1", hubId: "home", name: "chat", method: "send", args: ["hello"], requestId: "a" };

describe("negotiating a Hub connection", () => {
    it("checks version, identity and required capabilities before use", () => {
        expect(peer.hubId).toBe("home");
        expect(() => negotiate("home", CAPABILITIES, { ...hello, version: 0 })).toThrow("version");
        expect(() => negotiate("other", CAPABILITIES, { ...hello, hubId: "home" })).toThrow("wrong Hub");
        expect(() => negotiate("home", ["sessions"], hello)).toThrow("capability");
        const limited = negotiate("home", ["sessions"], { ...hello, requires: ["sessions"] });
        expect(() => checkCall(limited, send)).toThrow("capability");
    });

    it("scopes calls and cursors to one Hub and top-level session", () => {
        expect(checkCall(peer, send)).toEqual({ mutation: true });
        for (const patch of [{ hubId: "away" }, { name: "chat.worker" }, { name: "chat@HEAD" }, { name: "" }]) {
            expect(() => checkCall(peer, { ...send, ...patch })).toThrow();
        }
        const watch = { ...send, method: "watch", requestId: undefined };
        const cursor = { hubId: "home", name: "chat", runId: "run", sequence: 1 };
        expect(checkCall(peer, { ...watch, args: [cursor] })).toEqual({ mutation: false });
        for (const patch of [{ hubId: "away" }, { name: "other" }, { sequence: -1 }, { sequence: 1.5 }]) {
            expect(() => checkCall(peer, { ...watch, args: [{ ...cursor, ...patch }] })).toThrow("cursor");
        }
    });

    it("offers models only to clients that understand the extension", () => {
        const offered = ["sessions", "turns", "models"];
        const modern = { ...hello, supports: ["models"] };
        expect(negotiate("home", offered, hello).capabilities).toEqual(hello.requires);
        expect(negotiate("home", offered, modern).capabilities).toEqual(offered);
        expect(negotiate("home", offered, { ...hello, requires: offered }).capabilities).toEqual(offered);
        expect(negotiate("home", hello.requires, modern).capabilities).toEqual(hello.requires);
        expect(() => negotiate("home", hello.requires, { ...hello, requires: offered })).toThrow("capability");
    });

    it("guards model reads and requires a plain model spec, revision and mutation ID for changes", () => {
        const modern = negotiate("home", CAPABILITIES, { ...hello, supports: ["models"] });
        const read = { ...send, method: "modelOptions", args: [], requestId: undefined };
        expect(() => checkCall(peer, read)).toThrow("capability");
        expect(checkCall(modern, read)).toEqual({ mutation: false });
        const choose = { ...send, method: "chooseModel", args: ["openrouter:org/model:free", "r1"] };
        expect(checkCall(modern, choose)).toEqual({ mutation: true });
        for (const spec of ["missing", ":a", "p:", "p:/a", "p:a/", "p:a/../b", "p:http://host", "p:a?b", "p:a\n", "p:" + "x".repeat(255), {}]) {
            expect(() => checkCall(modern, { ...choose, args: [spec, "r1"] })).toThrow("model");
        }
        for (const patch of [{ name: "chat.worker" }, { requestId: undefined }, { args: ["p:a"] },
            { args: ["p:a", ""] }, { args: ["p:a", {}] }, { args: ["p:a", "r1", "extra"] }]) {
            expect(() => checkCall(modern, { ...choose, ...patch })).toThrow();
        }
    });

    it("keeps host lifecycle private and requires a stable mutation ID and plain inputs", () => {
        for (const method of ["constructor", "__proto__", "shutdown", "closeSession"]) {
            expect(() => checkCall(peer, { ...send, method })).toThrow("operation");
        }
        for (const requestId of [null, undefined, "", " "]) {
            expect(() => checkCall(peer, { ...send, requestId })).toThrow("ID");
        }
        for (const args of [[], ["prompt", "extra"], [{}], [false]]) {
            expect(() => checkCall(peer, { ...send, args })).toThrow("arguments");
        }
    });
});

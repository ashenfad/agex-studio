import { once } from "node:events";
import { expect, test } from "vitest";
import { hostPorts, spokePorts } from "./ports.js";

const id = "db-0123456789abcdef";

test("Studio and two granted databases share a connection but close independently", async () => {
    const { port1, port2 } = new MessageChannel();
    const host = hostPorts(port1, [id, "db-fedcba9876543210"]);
    const peer = await spokePorts(port2);
    const other = [...peer.apps.values()][1];
    try {
        peer.apps.get(id).postMessage({ method: "prepare" });
        peer.studio.postMessage({ type: "hello" });
        expect(await once(host.studio, "message")).toEqual([{ type: "hello" }]);
        expect(await once(host.apps.get(id), "message")).toEqual([{ method: "prepare" }]);
        host.apps.get(id).postMessage({ closed: true });
        expect(await once(peer.apps.get(id), "message")).toEqual([{ closed: true }]);
        host.studio.postMessage({ type: "welcome" });
        expect(await once(peer.studio, "message")).toEqual([{ type: "welcome" }]);
        host.close();
        expect(await once(other, "message")).toEqual([{ closed: true }]);
        expect(await once(peer.studio, "message")).toEqual([{ type: "disconnect" }]);
    } finally {
        host.close();
        peer.close();
    }
});

test("only known labels reach a granted exchange", async () => {
    const { port1, port2 } = new MessageChannel();
    const host = hostPorts(port1, [id]);
    try {
        port2.postMessage({ id: "calendar", body: { method: "prepare" } });
        port2.postMessage({ id, body: { method: "list" } });
        expect(await once(host.apps.get(id), "message")).toEqual([{ method: "list" }]);
    } finally {
        host.close();
        port2.close();
    }
});

test("reject duplicate or unbounded channel lists before opening any port", async () => {
    const { port1, port2 } = new MessageChannel();
    expect(() => hostPorts(port1, [id, id])).toThrow(/database/);
    port1.postMessage({ databases: Array(33).fill(id) });
    await expect(spokePorts(port2)).rejects.toThrow(/paired/);
    port1.close();
});

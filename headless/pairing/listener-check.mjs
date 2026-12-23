import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { authenticateSpoke } from "../../src/lib/hub/pairing/auth.js";
import { bridgePeer } from "../../src/lib/hub/pairing/bridge.js";
import { spokePorts } from "../../src/lib/hub/pairing/ports.js";
import { openPairing } from "./owner.mjs";
import { listenOffers } from "./listener.mjs";

// This transport has no network dependencies. The owner terminal, key
// checks, admission and disposal are the same as in the desktop process.
function pair(signal, quiet) {
    const streams = [new TransformStream(), new TransformStream()];
    const ended = Promise.withResolvers();
    const peers = streams.map((s, i) => {
        const reader = s.readable.getReader();
        const writer = streams[1 - i].writable.getWriter();
        function close() {
            ended.resolve();
            void reader.cancel().catch(() => {});
        }
        signal.addEventListener("abort", close);
        return {
            send: bytes => writer.write(bytes),
            receive: async () => {
                const { done, value } = await reader.read();
                if (done) throw new Error("Peer closed");
                return value;
            },
            closed: ended.promise, close, quiet,
        };
    });
    return peers;
}

test("the terminal admits a Studio port only after approval and revoke closes it", { timeout: 10000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), "pair-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const owner = await openPairing(dir);
    t.after(() => owner.close());
    const input = new PassThrough();
    const output = new PassThrough();
    owner.terminal(input, output);
    let terminal = "";
    output.on("data", bytes => { terminal += bytes; });
    const identity = { id: crypto.randomUUID(), name: "Home" };
    const offer = { hubId: identity.id, id: crypto.randomUUID(), sdp: "offer", expires: Date.now() + 10000 };
    const remotes = [Promise.withResolvers(), Promise.withResolvers()];
    const waiting = [offer];
    let count = 0, serving = false, asleep = false;
    const close = listenOffers({
        owner, identity, grants: new Map(), interval: 10, report() {},
        mailbox: {
            async publish() {},
            async offers() {
                if (!waiting.length) throw new Error("GitHub offline");
                return [...waiting];
            },
            async answer() { waiting.length = 0; },
        },
        responder: {
            async answerPeer(sdp, { signal }) {
                const first = sdp === "offer";
                const [hub, spoke] = pair(signal, () => first && asleep);
                remotes[first ? 0 : 1].resolve(spoke);
                return { answer: "answer", close: hub.close, connect: async () => hub };
            },
        },
        runtime: {
            serve(port) {
                count++;
                serving = true;
                port.onmessage = ({ data }) => port.postMessage(data);
                return () => { serving = false; port.close(); };
            },
        },
    });
    try {
        const link = await remotes[0].promise;
        const other = await mkdtemp(join(tmpdir(), "phone-"));
        const device = await openPairing(other);
        t.after(() => { device.close(); return rm(other, { recursive: true, force: true }); });
        const phone = device.identity;
        const code = Promise.withResolvers();
        const accept = Promise.withResolvers();
        const auth = authenticateSpoke(link, {
            name: "Phone", pinned: null, identity: phone, hubId: identity.id,
            offer: "offer", answer: "answer",
            onCode(value) { code.resolve(value); return accept.promise; },
        });
        const value = await code.promise;
        while (!terminal.includes("approve ")) await once(output, "data");
        assert.ok(terminal.includes(value));
        assert.equal(count, 0);
        input.write("approve 1 " + value + "\n");
        assert.equal(count, 0);
        accept.resolve(true);
        assert.equal(await auth, owner.identity.publicKey);
        const { port1, port2 } = new MessageChannel();
        bridgePeer(link, port1);
        const ports = await spokePorts(port2);
        assert.equal(count, 1);
        ports.studio.postMessage({ type: "hello" });
        assert.deepEqual(await once(ports.studio, "message"), [{ type: "hello" }]);
        // Back on another connection, it needs no approval, and the one it
        // left asleep goes.
        asleep = true;
        waiting.push({ ...offer, id: crypto.randomUUID(), sdp: "again" });
        const next = await remotes[1].promise;
        await authenticateSpoke(next, {
            name: "Phone", pinned: owner.identity.publicKey, identity: phone, hubId: identity.id,
            offer: "again", answer: "answer", onCode: async () => false,
        });
        await link.closed;
        while (count < 2) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(serving, true);
        input.write("revoke 1\n");
        assert.equal(serving, false);
        await next.closed;
        assert.equal(await owner.approve({ publicKey: phone.publicKey, name: "Phone", code: value },
            new AbortController().signal), false);
        ports.close();
    } finally {
        await close();
    }
});

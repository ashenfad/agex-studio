import { expect, it, vi } from "vitest";
import { authenticateHub, authenticateSpoke } from "./auth.js";

async function identity() {
    const { publicKey, privateKey } = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"],
    );
    return { privateKey, publicKey: Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64url") };
}

const hub = await identity();
const spoke = await identity();
const transport = { offer: "offer\r\n", answer: "answer\r\n", hubId: crypto.randomUUID() };

function pair({ approve = vi.fn(async () => true), onCode = vi.fn(async () => true),
    atHub, atSpoke, intercept = () => {} } = {}) {
    const closed = Promise.withResolvers();
    const queues = [[], []];
    const packets = {};
    const links = queues.map((queue, i) => {
        let waiting;
        queue.put = value => {
            if (waiting) {
                waiting.resolve(value);
                waiting = undefined;
            } else {
                queue.push(value);
            }
        };
        return {
            closed: closed.promise,
            close: closed.resolve,
            async send(bytes) {
                const packet = JSON.parse(new TextDecoder().decode(bytes));
                packets[packet[0]] = packet;
                queues[1 - i].put(intercept(packet, packets) ?? bytes);
            },
            async receive() {
                if (queue.length) return queue.shift();
                waiting = Promise.withResolvers();
                return Promise.race([waiting.promise, closed.promise.then(() => { throw new Error("closed"); })]);
            },
        };
    });
    const result = Promise.allSettled([
        authenticateHub(links[0], { ...transport, identity: hub, approve, ...atHub }),
        authenticateSpoke(links[1], { ...transport, identity: spoke, name: "Phone", pinned: null, onCode, ...atSpoke }),
    ]);
    return { result, approve, onCode, packets, links };
}

const passed = [{ status: "fulfilled", value: spoke.publicKey }, { status: "fulfilled", value: hub.publicKey }];
const failed = [{ status: "rejected" }, { status: "rejected" }];
const encode = packet => new TextEncoder().encode(JSON.stringify(packet));

it("shows both codes before either decision, authenticates both keys and hands over a clean channel", async () => {
    const grant = Promise.withResolvers();
    const match = Promise.withResolvers();
    const request = Promise.withResolvers();
    const display = Promise.withResolvers();
    const { result, packets, links } = pair({
        approve(value) { request.resolve(value); return grant.promise; },
        onCode(value) { display.resolve(value); return match.promise; },
    });
    const code = await display.promise;
    expect(code).toMatch(/^\d{8}$/);
    expect(await request.promise).toEqual({ publicKey: spoke.publicKey, name: "Phone", code });
    expect(packets.approved).toBeUndefined();
    grant.resolve(true);
    await vi.waitFor(() => expect(packets.approved).toBeDefined());
    expect(packets.accepted).toBeUndefined();
    match.resolve(true);
    expect(await result).toEqual(passed);
    await links[0].send(encode(["Studio"]));
    expect(await links[1].receive()).toEqual(encode(["Studio"]));
});

it("reconnects without prompting on the Spoke but checks the Hub's trust decision every time", async () => {
    const atSpoke = { pinned: hub.publicKey };
    const first = pair({ atSpoke });
    expect(await first.result).toEqual(passed);
    expect(first.onCode).not.toHaveBeenCalled();
    const revoked = pair({ atSpoke, approve: vi.fn(async () => false) });
    expect(await revoked.result).toMatchObject(failed);
    expect(revoked.onCode).not.toHaveBeenCalled();
    expect(revoked.approve).toHaveBeenCalledOnce();
    expect(revoked.packets.approved).toBeUndefined();
});

it("refuses a replacement Hub even if it would approve the Spoke", async () => {
    const { result, onCode, approve } = pair({ atHub: { identity: await identity() }, atSpoke: { pinned: hub.publicKey } });
    expect(await result).toMatchObject(failed);
    expect((await result)[1].reason.message).toMatch(/Hub key changed/);
    expect(onCode).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
});

it("requires first-use confirmation on the Spoke even if the other end reports approval", async () => {
    const { result, packets } = pair({ onCode: async () => false });
    expect(await result).toMatchObject(failed);
    expect(packets.accepted).toBeUndefined();
});

it("cancels both decisions on disconnect", async () => {
    const shown = Promise.withResolvers();
    const { result, links } = pair({
        approve() { shown.resolve(); return new Promise(() => {}); },
        onCode() { return new Promise(() => {}); },
    });
    await shown.promise;
    links[1].close();
    expect(await result).toMatchObject(failed);
});

it.each(["offer", "answer", "hubId"])("requires the same %s at both ends", async field => {
    const { result, approve, onCode } = pair({ atHub: { [field]: transport[field].trim() + " " } });
    expect(await result).toMatchObject(failed);
    expect(approve).not.toHaveBeenCalled();
    expect(onCode).not.toHaveBeenCalled();
});

it.each(["hub", "spoke"])("requires possession of the %s private key", async side => {
    const owner = side === "hub" ? hub : spoke;
    const { result, approve } = pair({
        [side === "hub" ? "atHub" : "atSpoke"]: { identity: { ...owner, privateKey: (await identity()).privateKey } },
    });
    expect(await result).toMatchObject(failed);
    expect(approve).not.toHaveBeenCalled();
});

it.each(["commit", "challenge", "open", "approved"])("rejects stale %s packets on a new connection", async phase => {
    const prior = pair();
    expect(await prior.result).toEqual(passed);
    const { result, approve } = pair({ intercept([type]) {
        if (type === phase) return encode(prior.packets[type]);
    } });
    expect(await result).toMatchObject(failed);
    if (phase !== "approved") expect(approve).not.toHaveBeenCalled();
});

it.each([
    () => new Uint8Array(1025),
    () => encode({ type: "Studio" }),
    () => encode(["commit"]),
    packet => encode([...packet, "extra"]),
    packet => encode(["commit", packet[1], "Phone\nAllow", packet[3]]),
    packet => encode(["commit", packet[1], "x".repeat(65), packet[3]]),
    packet => encode(["commit", packet[1] + "=", packet[2], packet[3]]),
    packet => encode(["commit", packet[1], "Different", packet[3]]),
])("rejects malformed or substituted first messages before approval %#", async change => {
    const { result, approve } = pair({ intercept(packet) {
        if (packet[0] === "commit") return change(packet);
    } });
    expect(await result).toMatchObject(failed);
    expect(approve).not.toHaveBeenCalled();
});

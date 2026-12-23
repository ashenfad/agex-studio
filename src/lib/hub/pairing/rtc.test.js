import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offerPeer } from "./rtc.js";

// The two-browser test covers interoperability. Drive failure paths
// deterministically without sending packets to an external ICE server.
const sdp = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:host\r\n";
let pc, channel, controller, options;

beforeEach(() => {
    vi.useFakeTimers();
    controller = new AbortController();
    options = { signal: controller.signal, stun: [] };
    channel = {
        send: vi.fn(), readyState: "connecting", bufferedAmount: 0,
        close() { this.readyState = "closed"; },
    };
    pc = {
        createDataChannel: () => channel,
        localDescription: { sdp },
        setLocalDescription() {
            this.iceGatheringState = "complete";
            this.onicegatheringstatechange();
        },
        setRemoteDescription() {
            channel.readyState = "open";
            channel.onopen();
        },
        close: vi.fn(),
    };
    vi.stubGlobal("RTCPeerConnection", function () { return pc; });
});

afterEach(() => {
    controller.abort();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it("requires a data-only description and refuses TURN", async () => {
    await expect(offerPeer({ ...options, stun: ["turn:example.org"] })).rejects.toThrow(/STUN/);
    const offer = await offerPeer(options);
    await expect(offer.connect(sdp + "m=audio 1 RTP/AVP 0\r\n")).rejects.toThrow(/data channel/);
    expect(pc.close).toHaveBeenCalledOnce();
});

it("fails early if the browser cannot provide candidates", async () => {
    pc.localDescription.sdp = "";
    await expect(offerPeer(options)).rejects.toThrow(/candidates/);
    expect(pc.close).toHaveBeenCalledOnce();
});

it("times out a peer that never opens a channel", async () => {
    pc.setRemoteDescription = () => {};
    const offer = await offerPeer(options);
    const pending = expect(offer.connect(sdp)).rejects.toThrow(/direct WebRTC/);
    await vi.advanceTimersByTimeAsync(25000);
    await pending;
    expect(pc.close).toHaveBeenCalledOnce();
});

it("closes on an oversized incoming packet and rejects pending reads", async () => {
    const link = await (await offerPeer(options)).connect(sdp);
    const waiting = expect(link.receive()).rejects.toThrow(/disconnected/);
    channel.onmessage({ data: new ArrayBuffer(16385) });
    await Promise.all([link.closed, waiting]);
    await expect(link.send(new Uint8Array())).rejects.toThrow(/disconnected/);
});

it("bounds a full receive queue, even for empty messages", async () => {
    const link = await (await offerPeer(options)).connect(sdp);
    for (let i = 0; i < 32; i++) channel.onmessage({ data: new ArrayBuffer(0) });
    expect(pc.close).not.toHaveBeenCalled();
    channel.onmessage({ data: new ArrayBuffer(0) });
    await link.closed;
});

it("returns credit on consumption and bounds blocked writes", async () => {
    const link = await (await offerPeer(options)).connect(sdp);
    channel.onmessage({ data: new Uint8Array([1, 2]).buffer });
    expect(channel.send).not.toHaveBeenCalled();
    expect(await link.receive()).toEqual(new Uint8Array([1, 2]));
    expect(channel.send).toHaveBeenCalledWith("ack");
    for (let i = 0; i < 32; i++) await link.send(new Uint8Array(16384));
    const next = link.send(new Uint8Array([42]));
    expect(channel.send).toHaveBeenCalledTimes(33);
    channel.onmessage({ data: "ack" });
    await next;
    expect(channel.send).toHaveBeenCalledTimes(34);
    const blocked = expect(link.send(new Uint8Array())).rejects.toThrow(/disconnected/);
    await vi.advanceTimersByTimeAsync(25000);
    await Promise.all([blocked, link.closed]);
});

it("sends the routes it knows once one is from outside, and never waits long", async () => {
    const pending = () => {
        let done = false;
        const offer = offerPeer(options).then(() => { done = true; });
        return { offer, done: () => done };
    };
    // One of the device's networks never answers.
    pc.setLocalDescription = () => {};
    const found = pending();
    await vi.advanceTimersByTimeAsync(100);
    pc.onicecandidate({ candidate: { type: "host" } });
    pc.onicecandidate({ candidate: { type: "srflx" } });
    await vi.advanceTimersByTimeAsync(499);
    expect(found.done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await found.offer;

    const inside = pending();
    await vi.advanceTimersByTimeAsync(2999);
    expect(inside.done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await inside.offer;
});

it("keeps an open link through a silence, and gives up on a long one", async () => {
    const link = await (await offerPeer(options)).connect(sdp);
    const state = to => { pc.connectionState = to; pc.onconnectionstatechange(); };
    const turned = link.turned(false);
    state("disconnected");
    expect(await turned).toBe(true);
    state("failed");
    await vi.advanceTimersByTimeAsync(299_000);
    state("connected");
    expect(await link.turned(true)).toBe(false);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(pc.close).not.toHaveBeenCalled();
    state("disconnected");
    await vi.advanceTimersByTimeAsync(300_000);
    await link.closed;
});

it("doesn't hold a silence against a peer that owes credit", async () => {
    const link = await (await offerPeer(options)).connect(sdp);
    for (let i = 0; i < 32; i++) await link.send(new Uint8Array());
    const next = link.send(new Uint8Array());
    pc.connectionState = "disconnected";
    pc.onconnectionstatechange();
    await vi.advanceTimersByTimeAsync(120_000);
    const heard = link.heard();
    pc.connectionState = "connected";
    pc.onconnectionstatechange();
    channel.onmessage({ data: "ack" });
    await Promise.all([next, heard]);
    expect(pc.close).not.toHaveBeenCalled();
});

it("closes at once when it fails before opening", async () => {
    pc.setRemoteDescription = () => {
        pc.connectionState = "failed";
        pc.onconnectionstatechange();
    };
    await expect((await offerPeer(options)).connect(sdp)).rejects.toThrow(/disconnected/);
});

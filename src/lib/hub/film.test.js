import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Film } from "./film.js";
import { HubBrowser } from "./hub-browser.svelte.js";

/** The decoders made, which decode when told to. */
let made = [];
class Decoder extends EventTarget {
    static isConfigSupported = async ({ codec }) => ({ supported: codec === "vp8" });
    state = "unconfigured";
    pieces = [];
    constructor(does) { super(); this.does = does; made.push(this); }
    get decodeQueueSize() { return this.pieces.length; }
    configure() { this.state = "configured"; }
    decode(piece) { this.pieces.push(piece); }
    close() { this.state = "closed"; }
    next() {
        const { timestamp } = this.pieces.shift();
        this.does.output({ timestamp, displayWidth: 2, displayHeight: 2, close() {} });
        this.dispatchEvent(new Event("dequeue"));
    }
    fail() { this.state = "closed"; this.does.error(new Error("can't")); }
}
beforeEach(() => {
    made = [];
    vi.stubGlobal("VideoDecoder", Decoder);
    vi.stubGlobal("EncodedVideoChunk", class { constructor(init) { Object.assign(this, init); } });
});
afterEach(() => vi.unstubAllGlobals());

const piece = (stamp, key = false) => ({ stamp, key, data: new Uint8Array(1) });

it("shows what's tagged, from a whole piece on, and says when there's room", async () => {
    const shown = [];
    const film = new Film((_, tag) => shown.push(tag), () => {});
    await film.push(piece(1), "early");
    expect(made).toHaveLength(0);
    await film.push(piece(2, true));
    await film.push(piece(3), "a");
    await film.push(piece(4), "b");
    const room = vi.fn();
    const full = film.push(piece(5), "c").then(room);
    await Promise.resolve();
    expect(room).not.toHaveBeenCalled();
    made[0].next();
    await full;
    for (let i = 0; i < 3; i++) made[0].next();
    expect(shown).toEqual(["a", "b", "c"]);
});

it("asks for pictures once this browser can't play the video, and holds none of it up", async () => {
    const { port1, port2 } = new MessageChannel();
    const said = [];
    port2.onmessage = ({ data }) => said.push(data);
    const remote = { capabilities: ["browser"], browserPort: async () => port1 };
    const view = new HubBrowser(/** @type {any} */ ({ sync: { remote }, sessions: [], opened: () => null }));
    const leave = view.connect();
    view.resize({ width: 390, height: 700, scale: 2, touch: true });
    view.look(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    port2.postMessage({ type: "ready" });
    await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ type: "show", tab: 1, size: { video: true } }));
    for (let i = 1; i <= 4; i++) port2.postMessage({ type: "video", tab: 1, width: 390, height: 700, ...piece(i, i === 1) });
    const taken = () => said.filter(({ type }) => type === "taken").length;
    await vi.waitFor(() => expect(taken()).toBe(3));
    made[0].fail();
    await vi.waitFor(() => expect(taken()).toBe(4));
    expect(said.findLast(({ type }) => type === "show")).toMatchObject({ tab: 1, size: { video: false } });
    leave();
    port2.close();
});

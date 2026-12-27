import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { workspaceActions } from "../src/lib/hub/workspace.js";
import { noWorker, step as reply, use } from "./check/scripted.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

const step = text => reply({ text, input_tokens: 900 });
const look = path => use("view_image", { path });
const background = { paused: () => false, allowance: () => ({ status: () => ({ left: 1 }), take: () => true, heard() {} }) };
const SMALL = { data: "c21hbGw=", mediaType: "image/webp" };
const full = byte => Buffer.from(new Uint8Array(300).fill(byte)).toString("base64");

/** A session with two pictures to look at, `a.png` and `b.png`. The
 *  thumbnails wait for what `gate` gives. */
async function open(steps, { gate, ...options } = {}) {
    const root = mkdtempSync(join(tmpdir(), "hub-thumbnails-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    const store = await Store.open(new Memory());
    const home = await store.open("home");
    await home.files.write("a.png", new Uint8Array(300).fill(1));
    await home.files.write("b.png", new Uint8Array(300).fill(2));
    await home.commit({ tool: "test" });
    await home.close();
    const made = [];
    const runner = {
        ...noWorker, compactImage: async image => image,
        async shrinking(run) {
            await gate?.();
            return run({ thumbnail: async image => {
                if (image.data === SMALL.data) return image;
                made.push(image.data);
                return SMALL;
            } });
        },
    };
    const model = new ScriptedProvider(steps);
    const studio = await openSessions({ store, model, runner, ledger, background, ...options });
    onTestFinished(async () => {
        await studio.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    });
    await studio.hub.openSession("home");
    const chat = studio.opened("home");
    async function send(text) {
        const ended = Promise.withResolvers();
        const leave = chat.watch(update => update.type === "ended" && (leave(), ended.resolve()));
        const id = crypto.randomUUID();
        const result = await ledger.run(id, { method: "send", name: "home", args: [text] }, () => studio.hub.sendTracked("home", text, id));
        await ended.promise;
        return result;
    }
    const images = async () => (await chat.session.runs()).flatMap(run => run.messages).flatMap(message => message.parts)
        .flatMap(part => part.images ?? []).map(image => image.data);
    return { studio, chat, model, made, send, images, store };
}

it("makes thumbnails of a fold's pictures, and gives them back in full with an undo", async () => {
    const f = await open([look("a.png"), step("Seen"), step("They saw a."), look("b.png"), step("Seen too"), step("Hi")]);
    const { hub } = f.studio;
    await f.send("Look at a");
    // Nothing is folded yet.
    expect(await f.images()).toEqual([full(1)]);
    const before = f.chat.ws.head;
    await hub.foldNow("home");
    await vi.waitFor(async () => expect(await f.images()).toEqual([SMALL.data]));
    const small = f.chat.ws.head;
    expect(await f.store.repo.branches.get("home")).toBe(small);
    expect((await f.chat.ws.log({ limit: 1 }))[0].info.tool).toBe("studio.thumbnails");
    // Its files stay as they were.
    expect(await f.chat.ws.files.read("a.png")).toEqual(new Uint8Array(300).fill(1));

    // The model still sees what came after the fold.
    await f.send("Look at b");
    expect(await f.images()).toEqual([SMALL.data, full(2)]);
    expect(JSON.stringify(f.model.seen.at(-1))).toContain(full(2));
    expect(f.made).toEqual([full(1)]);

    const [first, second] = await f.chat.session.runs();
    await f.chat.undo(second.runId, async () => {});
    expect(await f.images()).toEqual([SMALL.data]);
    await f.chat.redo(f.chat.ws.head);
    expect(await f.images()).toEqual([SMALL.data, full(2)]);
    await f.chat.ws.checkout(before);
    expect(await f.images()).toEqual([full(1)]);
    expect(first.runId).toBe((await f.chat.session.runs())[0].runId);
});

it("does so for a session folded earlier, at its next turn's end", async () => {
    const gate = Promise.withResolvers();
    const f = await open([look("a.png"), step("Seen"), step("They saw a."), step("Hi")], { gate: () => gate.promise });
    await f.send("Look at a");
    await f.studio.hub.foldNow("home");
    expect(await f.images()).toEqual([full(1)]);
    // A turn goes on meanwhile, and what it did stays.
    await f.send("Hello");
    gate.resolve();
    await vi.waitFor(async () => expect(await f.images()).toEqual([SMALL.data]));
    expect(await f.chat.session.runs()).toHaveLength(2);
    expect(f.chat.busy).toBe(false);
});

it("leaves an undo its redo", async () => {
    const gate = Promise.withResolvers();
    const f = await open([look("a.png"), step("Seen"), step("They saw a."), step("Hi"), step("Hello again")], { gate: () => gate.promise });
    await f.send("Look at a");
    await f.studio.hub.foldNow("home");
    await f.send("Hello");
    const [, last] = await f.chat.session.runs();
    const head = await f.chat.undo(last.runId, async () => {});
    gate.resolve();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(f.chat.ws.head).toBe(head);
    expect(await f.images()).toEqual([full(1)]);
    await f.chat.redo(head);
    expect(await f.chat.session.runs()).toHaveLength(2);
    // The next turn's end makes them.
    await f.send("Hello?");
    await vi.waitFor(async () => expect(await f.images()).toEqual([SMALL.data]));
});

it("starts a message sent as the thumbnails go in, and a rename waits", async () => {
    const f = await open([look("a.png"), step("Seen"), step("They saw a."), step("Hi")]);
    await f.send("Look at a");
    const { ws } = f.chat;
    const { promise: refreshing, resolve: reached } = Promise.withResolvers();
    const go = Promise.withResolvers();
    const refresh = ws.refresh.bind(ws);
    vi.spyOn(ws, "refresh").mockImplementationOnce(async () => { reached(); await go.promise; return refresh(); });
    await f.studio.hub.foldNow("home");
    await refreshing;
    const sent = f.send("Hello");
    const renamed = f.chat.rename("Pictures");
    go.resolve();
    expect(await sent).toMatchObject({ type: "started" });
    await renamed;
    expect(await f.images()).toEqual([SMALL.data]);
    expect(await f.chat.session.runs()).toHaveLength(2);
    expect((await f.studio.hub.listSessions())[0].title).toBe("Pictures");
});

it("leaves the pictures as they are when no thumbnail can be made", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = await open([look("a.png"), step("Seen"), step("They saw a."), step("Hi")], { gate: () => { throw new Error("No browser"); } });
    await f.send("Look at a");
    await f.studio.hub.foldNow("home");
    await vi.waitFor(() => expect(warned).toHaveBeenCalledWith("Making thumbnails failed", "home", expect.any(Error)));
    await f.send("Hello");
    expect(await f.images()).toEqual([full(1)]);
    warned.mockRestore();
});

it("lets a page that hasn't heard of the thumbnails undo, and no other that is behind", async () => {
    const f = await open([look("a.png"), step("Seen"), step("They saw a."), step("Hi")]);
    const actions = workspaceActions({ opened: f.studio.opened, beingDeleted: () => false });
    await f.send("Look at a");
    const early = f.chat.ws.head;
    await f.studio.hub.foldNow("home");
    const folded = f.chat.ws.head;
    await vi.waitFor(() => expect(f.chat.ws.head).not.toBe(folded));
    const [run] = await f.chat.session.runs();
    await expect(actions.undo("home", run.runId, early)).rejects.toThrow("Stale workspace head");
    await expect(actions.undo("home", run.runId, "0".repeat(40))).rejects.toThrow("Stale workspace head");
    await actions.undo("home", run.runId, folded);
    expect(await f.chat.session.runs()).toEqual([]);
});

it("puts back nothing an undo took away meanwhile", async () => {
    const gate = Promise.withResolvers();
    const f = await open([look("a.png"), step("Seen"), step("They saw a."), step("Something else")], { gate: () => gate.promise });
    await f.send("Look at a");
    await f.studio.hub.foldNow("home");
    const [gone] = await f.chat.session.runs();
    await f.chat.undo(gone.runId, async () => {});
    await f.send("Something else");
    const { head } = f.chat.ws;
    gate.resolve();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(f.chat.ws.head).toBe(head);
    expect([...await (await f.store.repo.snapshot({ commit: head })).keys()].filter(key => key.includes(gone.runId))).toEqual([]);
});

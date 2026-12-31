import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, commandFactory } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { noWorker, step } from "./check/scripted.mjs";
import { expect, it, onTestFinished, vi } from "vitest";
import { codeTasks } from "./delegation.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { manageSessions } from "./manage.mjs";
import { openSessions } from "./sessions.mjs";

const shell = command => step({ tool_calls: [{ name: "terminal", args: { command } }] });

const isDelegate = sent => sent.some(([role, text]) => role === "user" && text.includes("you are a delegate of"));
/** What it was told, without its instructions. */
const textOf = sent => sent.filter(([role]) => role !== "system").map(([, text]) => text).join("\n");
const last = sent => sent.at(-1)[1];

/** `respond` answers the session's requests and its delegates' alike. */
async function fixture(respond, { store, left = 1, browser, news, mailWait, modelReady } = {}) {
    const root = mkdtempSync(join(tmpdir(), "hub-delegates-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    if (!store) {
        store = await Store.open(new Memory());
        await (await store.open("home")).close();
    }
    let paused = false;
    let ahead = 0;
    const model = new ScriptedProvider(sent => respond(sent, studio.opened("home")));
    const background = {
        paused: () => paused, now: () => Date.now() + ahead, mailWait: () => mailWait ?? null,
        allowance: () => ({ status: () => ({ left }), take: () => left > 0 && !!left--, heard() {} }),
    };
    const approvals = { sites: () => [], begin() {}, heard() {}, cancel() {}, tool: () => ({ name: "request_sites", description: "", parameters: {}, call: async () => ({ text: "", images: [], isError: false }) }) };
    const studio = await openSessions({ store, model, runner: noWorker, ledger, background, approvals, browser, news, ...(modelReady && { modelReady: () => modelReady() }) });
    await studio.workspaces();
    const chat = studio.opened("home");
    let closed = false;
    async function close() {
        if (closed) return;
        closed = true;
        await studio.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    }
    onTestFinished(close);
    return {
        store, studio, chat, model, close, left: () => left, pause(value) { paused = value; },
        advance(ms) { ahead += ms; }, mailEvery(ms) { mailWait = ms; },
        send: (text, name = "home") => { const id = crypto.randomUUID(); return ledger.run(id, { method: "send", name, args: [text] }, () => studio.hub.sendTracked(name, text, id)); },
        idle: () => vi.waitFor(() => { if (studio.busy()) throw new Error("busy"); }, 5000),
        runs: () => chat.session.runs(),
        list: () => chat.delegates.list(),
    };
}

/** Asks a delegate, ends its turn, and reads the answer that wakes it. The
 *  delegate answers once that turn is over, which would read it otherwise. */
const asks = answer => async (sent, chat) => {
    if (isDelegate(sent)) {
        await vi.waitFor(() => expect(chat.busy).toBe(false), 5000);
        return answer(sent);
    }
    if (last(sent).includes("delegate home.scout")) return step({ text: "The scout found three." });
    if (textOf(sent).includes("home.scout")) return step({ text: "Waiting for the scout." });
    return shell("ws-sessions ask --name scout 'Count them'");
};

it("wakes the session with a delegate's answer, and shows both at work", async () => {
    const blocked = Promise.withResolvers();
    /** Whether a delegate was at work, each time the Hub said something changed. */
    const told = [];
    const f = await fixture(asks(() => blocked.promise), { news: { changed: () => told.push(f.chat.delegates.busy) } });
    const seen = [];
    f.chat.watch(update => seen.push(update));
    await f.send("How many?");
    await vi.waitFor(async () => expect(await f.list()).toMatchObject([{ name: "home.scout", task: "Count them", status: "running", unread: true, doing: "starting", scheduled: false }]));
    await vi.waitFor(() => expect(f.chat.busy).toBe(false));
    expect(f.studio.busy()).toBe(true);
    expect(await f.chat.working()).toBe(true);

    const child = [];
    const leave = f.chat.delegates.watch("home.scout", update => child.push(update));
    expect(child[0].live.prompt).toContain("Count them");
    f.pause(true);
    blocked.resolve(step({ text: "Three." }));
    await vi.waitFor(async () => expect(await f.runs()).toHaveLength(2), 5000);
    await f.idle();
    leave();
    expect(child.at(-1)).toMatchObject({ type: "ended", status: "completed", reply: "Three." });
    expect(told.filter((busy, i) => busy !== told[i - 1])).toEqual([false, true, false]);

    // Pausing background work leaves what the owner asked for alone.
    expect(f.left()).toBe(1);
    const woken = (await f.runs())[1];
    expect(woken.messages[0].parts[0].text).toContain("Three.");
    expect(woken.messages.at(-1).parts[0].text).toBe("The scout found three.");
    expect(seen.some(update => update.prompt?.includes("[delegate home.scout"))).toBe(true);
    expect(await f.list()).toMatchObject([{ status: "answered", unread: false, doing: null }]);

    expect(await f.chat.delegates.runs("home.scout")).toHaveLength(1);
    await expect(f.chat.delegates.runs("home")).rejects.toThrow("No such delegate");
    await expect(f.chat.delegates.readFile("home.scout", "../x")).rejects.toThrow("relative");
});

it("names the old versions its delegates have mounted, theirs too, until they end", async () => {
    const release = Promise.withResolvers();
    const commits = {};
    const f = await fixture(async sent => {
        const text = textOf(sent);
        if (!isDelegate(sent)) return text.includes("home.scout") ? step({ text: "Waiting." }) : shell("ws-sessions ask --name scout 'Compare'");
        const [name, next] = text.includes("Look closer") ? ["finch"] : ["scout", "ws-sessions ask --wait --name finch 'Look closer'"];
        const steps = sent.filter(([role]) => role === "tool").length;
        if (steps === 0) return shell(`ws-git worktree add peer other@${commits[name]}`);
        if (steps === 1 && next) return shell(next);
        if (!next) await release.promise;
        return step({ text: "Done." });
    });
    const other = await f.store.open("other");
    for (const name of ["scout", "finch", "now"]) {
        await other.files.write("a.txt", name);
        commits[name] = other.head;
    }
    await other.close();
    await f.send("How do they differ?");
    await vi.waitFor(() => expect(f.studio.pointsAt()).toEqual([commits.scout, commits.finch]), 5000);
    release.resolve();
    await f.idle();
    expect(f.studio.pointsAt()).toEqual([]);
});

it("stops the delegates a turn asked when that turn is stopped", async () => {
    const f = await fixture(sent => isDelegate(sent) ? new Promise(() => {}) : shell("ws-sessions ask --wait --name scout 'Count them'"));
    await f.send("How many?");
    await vi.waitFor(async () => expect((await f.list())[0]?.status).toBe("running"));
    f.studio.hub.stop("home");
    await f.idle();
    expect(await f.list()).toMatchObject([{ status: "killed" }]);
    expect(await f.runs()).toHaveLength(1);
});

it("gives back the answers an undone turn read, and takes them again on redo", async () => {
    const f = await fixture(asks(() => step({ text: "Three." })));
    await f.send("How many?");
    await vi.waitFor(async () => expect(await f.runs()).toHaveLength(2), 5000);
    await f.idle();
    const [first, woken] = await f.runs();
    const inbox = f.chat.session.inbox;
    const head = await f.chat.undo(woken.runId, async () => {});
    expect((await inbox.pending()).map(note => note.label)).toEqual(["delegate home.scout"]);
    // The owner is editing: nothing starts over them.
    await f.chat.checkWake();
    expect(await f.runs()).toHaveLength(1);
    await f.chat.redo(head);
    expect(await inbox.pending()).toEqual([]);
    expect(await f.runs()).toHaveLength(2);
    await f.chat.undo(first.runId, async () => {});
    expect(await f.list()).toEqual([]);
    expect(await inbox.pending()).toEqual([]);
});

it("leaves the delegates a restart lost for the owner", async () => {
    const f = await fixture(asks(() => new Promise(() => {})));
    await f.send("How many?");
    await vi.waitFor(async () => expect((await f.list())[0]?.status).toBe("running"));
    await vi.waitFor(() => expect(f.chat.busy).toBe(false));
    await f.close();
    const next = await fixture(asks(() => step({ text: "unused" })), { store: f.store });
    await next.chat.checkWake();
    expect(await next.runs()).toHaveLength(1);
    expect((await next.list())[0].status).toMatch(/killed|lost/);
});

it("counts what a schedule's own delegates start against the session's allowance", async () => {
    const f = await fixture(asks(() => step({ text: "Three." })), { left: 1 });
    await f.chat.session.inbox.putSchedule("Time to count", { origin: "check", fire: "1", final: true });
    await f.chat.checkWake();
    await vi.waitFor(async () => expect((await f.list())[0]?.status).toBe("answered"), 5000);
    await f.idle();
    await f.chat.checkWake();
    expect(f.left()).toBe(0);
    expect(await f.runs()).toHaveLength(1);
    expect(await f.list()).toMatchObject([{ unread: true }]);
});

it("runs agex.task from code on the model chosen now, but not from a schedule", async () => {
    const TASK = "const f = agex.task({ name: 'say', instructions: 'Say it', params: {}, returns: { type: 'string' } })\nconsole.log(await f({}))";
    const store = await Store.open(new Memory());
    const model = new ScriptedProvider([step({ tool_calls: [{ name: "run_ts", args: { code: "await task.success('hi')" } }] }), step({ text: "done" })]);
    const pick = vi.fn(() => model);
    const agex = codeTasks(pick);
    const profile = { hostObjects: { agex } };
    const ws = await store.open("home", { profile });
    const said = await ws.runCode(TASK);
    expect(said.stdout + (said.error ?? "")).toContain("hi");
    expect(pick).toHaveBeenCalled();
    const fire = await store.open("home.fire-1", { profile: { ...profile, commands: { "ws-wake": commandFactory(() => async () => ({ exitCode: 0, stderr: "" })) } } });
    const calls = pick.mock.calls.length;
    const refused = await fire.runCode(TASK);
    expect(JSON.stringify(refused)).toContain("doesn't run in a schedule's own command");
    expect(pick.mock.calls).toHaveLength(calls);
    await ws.close();
    await fire.close();
});

it("gives a message sent mid-turn to the turn running, and one it missed a turn of its own", async () => {
    const gates = [Promise.withResolvers(), Promise.withResolvers()];
    let n = 0;
    const f = await fixture(async sent => {
        n++;
        if (n === 1) { await gates[0].promise; return shell("echo one"); }
        if (n === 2) { await gates[1].promise; return step({ text: "First done." }); }
        return step({ text: `Heard: ${last(sent)}` });
    });
    await f.send("Start");
    const early = await f.send("Also this");
    expect(early).toEqual({ type: "queued", id: expect.stringMatching(/^q\./) });
    expect((await f.chat.activity()).queued).toEqual([{ id: early.id, text: "Also this" }]);
    const unwanted = await f.send("Never mind");
    expect(await f.chat.withdraw(unwanted.id)).toBe(true);
    expect(await f.chat.withdraw(unwanted.id)).toBe(false);
    gates[0].resolve();
    await vi.waitFor(() => expect(n).toBe(2));
    expect((await f.chat.activity()).queued).toEqual([]);
    expect(textOf(f.model.seen[1].map(m => [m.role, m.parts.map(p => p.text ?? p.content ?? "").join()]))).toContain("Also this");
    await f.send("Too late for that turn");
    gates[1].resolve();
    await vi.waitFor(async () => expect(await f.runs()).toHaveLength(2), 5000);
    await f.idle();
    const [first, second] = await f.runs();
    expect(JSON.stringify(first)).not.toContain("Never mind");
    expect(second.messages[0].parts[0].text).toBe("Too late for that turn");
    expect((await f.chat.activity()).queued).toEqual([]);
});

it("keeps a message for the owner's next one once the turn is stopped", async () => {
    const f = await fixture(sent => last(sent).includes("Go on") ? step({ text: textOf(sent) }) : new Promise(() => {}));
    await f.send("Start");
    await f.send("And this");
    f.studio.hub.stop("home");
    await f.idle();
    await f.chat.checkWake();
    expect(await f.runs()).toHaveLength(1);
    expect((await f.chat.activity()).queued).toMatchObject([{ text: "And this" }]);
    await f.send("Go on");
    await f.idle();
    expect(JSON.stringify((await f.runs())[1].messages[0])).toMatch(/And this.*Go on/);
    expect((await f.chat.activity()).queued).toEqual([]);
});

it("clears a delegate a day idle, but not what the trash holds or an answer nobody read", async () => {
    const f = await fixture(asks(() => step({ text: "Three." })));
    await f.send("How many?");
    await vi.waitFor(async () => expect(await f.runs()).toHaveLength(2), 5000);
    await f.idle();
    let binned = ["home"];
    const trash = { names: () => binned, has: name => binned.includes(name) };
    const day = async () => {
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: Date.now() + 25 * 3_600_000 });
        const { close } = manageSessions({ store: f.store, studio: f.studio, trash, clock: { busy: false } });
        try { vi.advanceTimersByTime(3_600_000); await close(); } finally { vi.useRealTimers(); }
    };
    await day();
    expect(await f.store.exists("home.scout")).toBe(true);
    binned = [];
    await f.chat.undo((await f.runs())[1].runId, async () => {});
    await day();
    expect(await f.store.exists("home.scout")).toBe(true);
    await f.chat.session.inbox.retire((await f.chat.session.inbox.pending()).map(note => note.id));
    await day();
    expect(await f.store.exists("home.scout")).toBe(false);
    expect(await f.store.exists("home")).toBe(true);
    expect(await f.list()).toMatchObject([{ status: "expired" }]);
});

it("lets a schedule run past a message a restart found", async () => {
    const store = await Store.open(new Memory());
    const ws = await store.open("home");
    await ws.inbox().put("Left over");
    await ws.close();
    const f = await fixture(() => step({ text: "Checked." }), { store });
    await f.chat.checkWake();
    expect(await f.runs()).toEqual([]);
    await f.chat.session.inbox.putSchedule("Time to check", { origin: "check", fire: "1", final: true });
    await f.chat.checkWake();
    await f.idle();
    expect(JSON.stringify((await f.runs())[0].messages[0])).toContain("Time to check");
    expect(f.left()).toBe(0);
});

it("moves a long call to the background once the owner writes, and hears how it ended", async () => {
    const slept = Promise.withResolvers();
    const nap = { name: "nap", description: "Sleep", parameters: { type: "object" }, detachable: true, summary: () => "a nap",
        call: async () => { await slept.promise; return { text: "slept", images: [], isError: false }; } };
    const f = await fixture(sent => {
        const said = textOf(sent);
        if (said.includes("slept")) return step({ text: "It slept." });
        if (said.includes("What's taking so long?")) return step({ text: "It's still going." });
        return step({ tool_calls: [{ name: "nap", args: {} }] });
    }, { browser: { tools: () => [nap] } });
    await f.send("Sleep");
    await vi.waitFor(async () => expect((await f.chat.calls.calls()).some(row => row.state === "running")).toBe(true));
    await f.send("What's taking so long?");
    await vi.waitFor(async () => expect((await f.chat.activity()).background).toMatchObject([{ tool: "nap", summary: "a nap" }]), 8000);
    await vi.waitFor(() => expect(f.chat.busy).toBe(false));
    expect(await f.studio.idle()).toBe(false);
    slept.resolve();
    await vi.waitFor(async () => { await f.chat.checkWake(); expect(await f.runs()).toHaveLength(2); }, 8000);
    await f.idle();
    expect((await f.runs())[1].messages.at(-1).parts[0].text).toBe("It slept.");
    expect(await f.studio.idle()).toBe(true);
}, 20000);

it("leaves another session a note that starts nothing with --no-wake, shows it, and opens its next turn with it", async () => {
    const store = await Store.open(new Memory());
    for (const name of ["home", "game"]) await (await store.open(name)).close();
    const seen = [];
    const f = await fixture(sent => {
        seen.push(textOf(sent));
        if (last(sent).includes("tell the game")) return shell("ws-sessions directory && ws-sessions send --no-wake game 'The score skips March'");
        return step({ text: "Done." });
    }, { store });
    await f.send("tell the game");
    await f.idle();
    expect(JSON.stringify(await f.runs())).toContain("Queued for game's current or next turn.");
    const game = f.studio.opened("game");
    await game.checkWake();
    expect(await game.session.runs()).toEqual([]);
    expect((await game.activity()).notes).toMatchObject([{ from: "home", text: "The score skips March" }]);

    const updates = [];
    const leave = game.watch(update => updates.push(update));
    await f.send("anything new?", "game");
    await f.idle();
    leave();
    expect(updates.find(update => update.type === "event" && update.prompt)?.prompt).toMatch(/The score skips March[^]*\nanything new\?$/);
    expect(seen.at(-1)).toContain("The score skips March");
    expect((await game.activity()).notes).toEqual([]);
    const [run] = await game.session.runs();
    await game.undo(run.runId, async () => {});
    expect((await game.activity()).notes).toMatchObject([{ from: "home", text: "The score skips March" }]);
});

/** Two sessions, where `home` sends `game` what `command` says when told to. */
async function pair(command, respond, options) {
    const store = options?.store ?? await Store.open(new Memory());
    if (!options?.store) for (const name of ["home", "game"]) await (await store.open(name)).close();
    const f = await fixture(sent => last(sent).includes("tell the game") ? shell(command) : respond(sent), { store, ...options });
    return { ...f, game: f.studio.opened("game") };
}
const openingOf = run => run.messages[0].parts[0].text;

it("hands a note to a session at work with its next tool result, and gives it back on undo", async () => {
    const napping = Promise.withResolvers();
    const seen = [];
    const f = await pair("ws-sessions send game 'The score skips March'", async sent => {
        seen.push(textOf(sent));
        if (last(sent).includes("build it")) { await napping.promise; return shell("echo built"); }
        return step({ text: "Done." });
    });
    const updates = [];
    const leave = f.game.watch(update => updates.push(update));
    await f.send("build it", "game");
    await f.send("tell the game");
    await vi.waitFor(() => expect(f.chat.busy).toBe(false), 5000);
    napping.resolve();
    await f.idle();
    leave();
    const runs = await f.game.session.runs();
    expect(runs).toHaveLength(1);
    expect(openingOf(runs[0])).toBe("build it");
    expect(seen.at(-1)).toContain("The score skips March");
    // It shows where it was read, not ahead of the owner's message.
    expect(updates.filter(update => update.type === "event" && update.prompt)).toEqual([]);
    expect(updates.find(update => update.event?.kind === "Delivered")?.event.notes).toMatchObject([{ label: "session home" }]);
    expect((await f.game.activity()).notes).toEqual([]);
    await f.game.undo(runs[0].runId, async () => {});
    expect((await f.game.activity()).notes).toMatchObject([{ from: "home", text: "The score skips March" }]);
});

it("starts another session's turn with a note, from its allowance, and says when it can't", async () => {
    const f = await pair("ws-sessions send game 'The app is down'", () => step({ text: "Done." }), { left: 1 });
    await f.send("tell the game");
    await f.idle();
    expect(JSON.stringify(await f.runs())).toContain("Queued for game. A turn is starting there.");
    const [run] = await f.game.session.runs();
    expect(openingOf(run)).toMatch(/session home[^]*The app is down/);
    expect(f.left()).toBe(0);

    await f.send("tell the game");
    await f.idle();
    expect(JSON.stringify((await f.runs())[1])).toContain("can't start one by itself now");
    await f.game.checkWake();
    expect(await f.game.session.runs()).toHaveLength(1);
    expect((await f.game.activity()).notes).toMatchObject([{ from: "home", text: "The app is down" }]);
    // The owner's next message opens with it.
    await f.send("anything new?", "game");
    await f.idle();
    const { messages } = (await f.game.session.runs())[1];
    expect(messages.slice(0, 2).map(message => message.parts[0].text)).toEqual([expect.stringContaining("The app is down"), "anything new?"]);
});

it("wakes no session while background work is paused, or whose turn was cut short", async () => {
    const f = await pair("ws-sessions send game 'The app is down'", sent => last(sent).includes("hang") ? new Promise(() => {}) : step({ text: "Done." }));
    f.pause(true);
    await f.send("tell the game");
    await f.idle();
    expect(await f.game.session.runs()).toEqual([]);
    f.pause(false);
    await f.send("hang", "game");
    f.studio.hub.stop("game");
    await f.idle();
    await f.send("tell the game");
    await f.idle();
    expect(JSON.stringify((await f.runs())[1])).toContain("can't start one by itself now");
    expect(await f.game.session.runs()).toHaveLength(1);
});

it("stops two sessions waking each other once their allowances are spent", async () => {
    const store = await Store.open(new Memory());
    for (const name of ["home", "game"]) await (await store.open(name)).close();
    const f = await fixture(sent => {
        const said = last(sent);
        if (said.includes("start") || said.includes("session game")) return shell("ws-sessions send game ping");
        if (said.includes("session home")) return shell("ws-sessions send home pong");
        return step({ text: "Done." });
    }, { store, left: 4 });
    await f.send("start");
    await vi.waitFor(() => expect(f.left()).toBe(0), 5000);
    await f.idle();
    expect((await f.runs()).length + (await f.studio.opened("game").session.runs()).length).toBeLessThanOrEqual(5);
});

it("leaves a turn the owner stopped to them after a restart, whoever would wake it", async () => {
    const f = await pair("ws-sessions send game 'The app is down'", sent => last(sent).includes("hang") ? new Promise(() => {}) : step({ text: "Done." }));
    await f.send("hang", "game");
    f.studio.hub.stop("game");
    await f.idle();
    await f.close();
    const again = await fixture(sent => last(sent).includes("tell the game") ? shell("ws-sessions send game 'The app is down'") : step({ text: "Done." }), { store: f.store });
    await again.send("tell the game");
    await again.idle();
    expect(await again.studio.opened("game").session.runs()).toHaveLength(1);
});

const HOUR = 3_600_000;
/** `home` leaves `game` a note each time it's told to, and `check` has the Hub look. */
async function mail({ respond = () => step({ text: "Noted." }), ...options } = {}) {
    const f = await pair("ws-sessions send --no-wake game 'The score skips March'", respond, { left: 10, mailWait: 24 * HOUR, ...options });
    return {
        ...f, runs: () => f.game.session.runs(),
        leave: async () => { await f.send("tell the game"); await f.idle(); },
        check: async () => { await f.game.checkWake(); await f.idle(); },
    };
}

it("starts one turn with all the mail once the oldest has waited a day", async () => {
    const f = await mail();
    await f.leave();
    f.advance(20 * HOUR);
    await f.leave();
    await f.check();
    expect(await f.runs()).toEqual([]);
    f.advance(5 * HOUR);
    await f.check();
    const runs = await f.runs();
    expect(runs).toHaveLength(1);
    expect(openingOf(runs[0]).match(/The score skips March/g)).toHaveLength(2);
    expect(openingOf(runs[0])).toMatch(/event from the Hub[^]*none was urgent/);
    expect((await f.game.activity()).notes).toEqual([]);
    expect(f.left()).toBe(9);
    f.advance(48 * HOUR);
    await f.check();
    expect(await f.runs()).toHaveLength(1);
});

it("starts no turn for mail when that's off, paused, out of starts or after a stop", async () => {
    const f = await mail({ mailWait: null, left: 1 });
    await f.leave();
    f.advance(1000 * HOUR);
    await f.check();
    f.mailEvery(HOUR);
    f.pause(true);
    await f.check();
    expect(await f.runs()).toEqual([]);
    expect(await f.game.session.inbox.pending()).toHaveLength(1);
    f.pause(false);
    await f.check();
    expect(await f.runs()).toHaveLength(1);
    expect(f.left()).toBe(0);
    await f.leave();
    f.advance(2 * HOUR);
    await f.check();
    expect(await f.runs()).toHaveLength(1);

    const stopped = await pair("ws-sessions send --no-wake game 'The score skips March'", sent => last(sent).includes("hang") ? new Promise(() => {}) : step({ text: "Done." }), { left: 10, mailWait: HOUR });
    await stopped.send("hang", "game");
    stopped.studio.hub.stop("game");
    await stopped.idle();
    await stopped.send("tell the game");
    await stopped.idle();
    stopped.advance(2 * HOUR);
    await stopped.game.checkWake();
    await stopped.idle();
    expect(await stopped.game.session.runs()).toHaveLength(1);
});

it("lets mail start three turns in a row, across a restart too, until the owner writes", async () => {
    const f = await mail();
    for (let turn = 0; turn < 2; turn++) {
        await f.leave();
        f.advance(25 * HOUR);
        await f.check();
    }
    expect(await f.runs()).toHaveLength(2);
    await f.close();

    const again = await mail({ store: f.store });
    for (let turn = 0; turn < 2; turn++) {
        await again.leave();
        again.advance(25 * HOUR);
        await again.check();
    }
    expect(await again.runs()).toHaveLength(3);
    expect((await again.game.activity()).notes).toHaveLength(1);
    const fork = await again.studio.fork("game", "full", async () => async () => {});
    expect(await again.studio.opened("game").ws.plane("studio").get("mail/turns")).toBe(3);
    const forked = await again.store.resolve(fork);
    expect(await forked.plane("studio").get("mail/turns")).toBeNull();
    await forked.close();

    await again.send("anything new?", "game");
    await again.idle();
    await again.leave();
    again.advance(25 * HOUR);
    await again.check();
    expect(await again.runs()).toHaveLength(5);
});

it("counts mail's turns afresh once the owner writes during one, across a restart too", async () => {
    /** @type {PromiseWithResolvers<void> | null} */
    let hold = null;
    const f = await mail({ respond: async () => { await hold?.promise; return step({ text: "Noted." }); } });
    for (let turn = 0; turn < 3; turn++) {
        await f.leave();
        f.advance(25 * HOUR);
        if (turn < 2) await f.check();
    }
    hold = Promise.withResolvers();
    await f.game.checkWake();
    expect(f.game.busy).toBe(true);
    // As a message read with a tool's result, which starts no turn.
    const { id } = await f.send("anything new?", "game");
    await f.game.withdraw(id);
    hold.resolve();
    await f.idle();
    expect(await f.runs()).toHaveLength(3);
    await f.close();

    const again = await mail({ store: f.store });
    await again.leave();
    again.advance(25 * HOUR);
    await again.check();
    expect(await again.runs()).toHaveLength(4);
});

it("holds mail for the longer wait when that's chosen while the model is away", async () => {
    let ready = false;
    const f = await mail({ mailWait: HOUR, modelReady: () => ready });
    await f.leave();
    f.advance(2 * HOUR);
    await f.check();
    expect(await f.game.session.inbox.pending()).toHaveLength(2);
    f.mailEvery(24 * HOUR);
    ready = true;
    await f.check();
    expect(await f.runs()).toEqual([]);
    f.advance(23 * HOUR);
    await f.check();
    expect(await f.runs()).toHaveLength(1);
});

it("starts a turn for mail past a message or an answer a restart left waiting", async () => {
    for (const left of [["Later, then"], ["The scout found three.", { kind: "event", label: "scout" }]]) {
        const f = await mail();
        await f.leave();
        await f.game.session.inbox.put(...left);
        await f.close();
        const again = await mail({ store: f.store });
        await again.check();
        expect(await again.runs()).toEqual([]);
        again.advance(25 * HOUR);
        await again.check();
        const runs = await again.runs();
        expect(runs).toHaveLength(1);
        expect(openingOf(runs[0])).toContain("The score skips March");
        await again.close();
    }
});

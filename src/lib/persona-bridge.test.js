import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    APPEND_MAX,
    MARKER,
    NO_CALL,
    NO_SESSION,
    PROGRESS_EVERY_MS,
    PersonaBridge,
    SAID,
    REPLY_WAIT,
    SETTLE_MS,
    SPOKEN_MAX,
    doingWords,
    handOffMessage,
    heardByVoice,
    outcome,
    personWords,
    speakable,
    voiceLines,
    withoutFillers,
} from "./persona-bridge.js";
import { appendOf } from "./live-protocol.js";
import { allowedAnswer, allowedNote } from "./call-asks.js";

/** @typedef {import("./calls.js").ChannelEvent} ChannelEvent */

/**
 * A channel that keeps what it was told, as Nuance Live's appends: so
 * these tests read what the persona would be sent.
 *
 * @param {any[]} sent
 */
const recording = (sent) => ({ note: async (/** @type {any} */ kind, /** @type {string} */ text, /** @type {any} */ handOff) => void sent.push(appendOf(kind, text, handOff)) });

/** A stand-in for a ChatSession: what it was told, and its turns played by the test. */
function fakeSession(name = "s1") {
    /** @type {Set<(happening: any) => void>} */
    const watchers = new Set();
    /** @type {string[]} */
    const said = [];
    return {
        name,
        said,
        watchers,
        say: vi.fn(async (/** @type {string} */ text) => {
            said.push(text);
        }),
        watchTurns(/** @type {(happening: any) => void} */ fn) {
            watchers.add(fn);
            return () => watchers.delete(fn);
        },
        /** @param {any} happening */
        tell(happening) {
            for (const fn of watchers) fn(happening);
        },
        /** @param {any} event */
        event(event) {
            this.tell({ type: "event", event });
        },
    };
}

/** A hand-off that goes at once, waiting for no reply of the persona's. */
const NO_WAIT = { startMs: 0, maxMs: 0 };

/**
 * @param {ReturnType<typeof fakeSession> | null} session
 * @param {{ startMs: number, maxMs: number }} [replyWait]
 */
function setup(session = fakeSession(), replyWait = NO_WAIT) {
    /** @type {any[]} */
    const sent = [];
    const bridge = new PersonaBridge({ channel: recording(sent), current: () => session, replyWait });
    return { bridge, sent, session: /** @type {ReturnType<typeof fakeSession>} */ (session) };
}

/** @param {string} id @returns {ChannelEvent} */
const handOff = (id) => ({ type: "hand-off", id });
/** @param {string} text @param {string} [id] @returns {ChannelEvent} */
const heard = (text, id = text) => ({ type: "you-done", text, id });
/** @param {string} delta @returns {ChannelEvent} */
const spoke = (delta) => ({ type: "persona", delta });
/** @type {ChannelEvent} */
const spoken = { type: "persona-done", cut: false };
const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};
/** @param {any[]} sent @param {string} kind */
const appends = (sent, kind) => sent.filter((e) => e.type === `session.${kind}.append`);

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

describe("a hand-off", () => {
    it("sends what was said since the last one, labelled, under the marker", async () => {
        const { bridge, session } = setup();
        bridge.event(spoke("Hi! What shall we build?"));
        bridge.event(spoken);
        bridge.event(heard("A todo list, please."));
        bridge.event(handOff("del_1"));
        await flush();
        expect(session.said).toEqual([`${MARKER}\nVoice: Hi! What shall we build?\nPerson: A todo list, please.`]);
        expect(bridge.open).toEqual(["del_1"]);

        bridge.event(heard("Make it dark."));
        bridge.event(handOff("del_2"));
        await flush();
        expect(session.said[1]).toBe(`${MARKER}\nPerson: Make it dark.`);
    });

    it("goes with the persona's reply to it, under way or just after", async () => {
        const { bridge, session } = setup(fakeSession(), REPLY_WAIT);
        bridge.event(heard("A todo list, please."));
        bridge.event(spoke("Sure,"));
        bridge.event(handOff("del_1"));
        bridge.event(spoke(" passing that on."));
        await flush();
        // the reply still going: the hand-off waits for its end
        expect(session.say).not.toHaveBeenCalled();
        bridge.event(spoken);
        await flush();
        expect(session.said).toEqual([`${MARKER}\nPerson: A todo list, please.\nVoice: Sure, passing that on.`]);

        // a reply that begins just after the hand-off goes with it too
        bridge.event(heard("Make it dark."));
        bridge.event(handOff("del_2"));
        vi.advanceTimersByTime(REPLY_WAIT.startMs - 500);
        bridge.event(spoke("Ooh, dark it is."));
        bridge.event(spoken);
        await flush();
        expect(session.said[1]).toBe(`${MARKER}\nPerson: Make it dark.\nVoice: Ooh, dark it is.`);

        // and isn't sent again with the next
        bridge.event(heard("And a timer."));
        bridge.event(handOff("del_3"));
        vi.advanceTimersByTime(REPLY_WAIT.startMs);
        await flush();
        expect(session.said[2]).toBe(`${MARKER}\nPerson: And a timer.`);
    });

    it("leaves the person's next words, and a reply too long to wait for, to the next", async () => {
        const { bridge, session } = setup(fakeSession(), REPLY_WAIT);
        bridge.event(heard("A todo list."));
        bridge.event(handOff("del_1"));
        bridge.event(spoke("On it."));
        bridge.event(spoken);
        bridge.event(heard("Oh, and dark."));
        await flush();
        expect(session.said).toEqual([`${MARKER}\nPerson: A todo list.\nVoice: On it.`]);

        bridge.event(handOff("del_2"));
        bridge.event(spoke("Dark, got it, and while the builder works on that, here's a long thought"));
        vi.advanceTimersByTime(REPLY_WAIT.maxMs);
        await flush();
        expect(session.said[1]).toBe(`${MARKER}\nPerson: Oh, and dark.`);
        bridge.event(spoken);
        bridge.event(heard("Thanks."));
        bridge.event(handOff("del_3"));
        vi.advanceTimersByTime(REPLY_WAIT.startMs);
        await flush();
        expect(session.said[2]).toBe(`${MARKER}\nVoice: Dark, got it, and while the builder works on that, here's a long thought\nPerson: Thanks.`);
    });

    it("sends nothing once the call is over while it waits for the reply", async () => {
        const { bridge, session } = setup(fakeSession(), REPLY_WAIT);
        bridge.event(heard("A todo list."));
        bridge.event(handOff("del_1"));
        bridge.close();
        await flush();
        vi.advanceTimersByTime(REPLY_WAIT.maxMs);
        await flush();
        expect(session.say).not.toHaveBeenCalled();
    });

    it("waits for the person's words to settle, but not long", async () => {
        const { bridge, session } = setup();
        bridge.event({ type: "you", delta: "a todo" });
        bridge.event(handOff("del_1"));
        await flush();
        expect(session.say).not.toHaveBeenCalled();
        bridge.event(heard("A todo list."));
        await flush();
        expect(session.said).toEqual([`${MARKER}\nPerson: A todo list.`]);

        bridge.event({ type: "you", delta: "and a timer" });
        bridge.event(handOff("del_2"));
        vi.advanceTimersByTime(SETTLE_MS);
        await flush();
        expect(session.said[1]).toBe(`${MARKER}\nPerson: and a timer`);
    });

    it("goes nowhere without a session open, and says so", async () => {
        const { bridge, sent } = setup(null);
        bridge.event(heard("Build me a game."));
        bridge.event(handOff("del_1"));
        await flush();
        expect(sent).toEqual([{ type: "session.commentary.append", delegation_id: "del_1", content: NO_SESSION }]);
        expect(bridge.open).toEqual([]);
    });

    it("says why the session couldn't take it", async () => {
        const { bridge, sent, session } = setup();
        session.say.mockRejectedValueOnce(new Error("the session isn't open"));
        bridge.event(handOff("del_1"));
        await flush();
        expect(appends(sent, "commentary")).toEqual([{ type: "session.commentary.append", delegation_id: "del_1", content: "The request couldn't be passed on: the session isn't open" }]);
        expect(bridge.open).toEqual([]);
    });
});

describe("the turn that takes it", () => {
    it("reports progress quietly, at most so often, and closes quietly when it ends", async () => {
        const { bridge, sent, session } = setup();
        bridge.event(heard("A todo list."));
        bridge.event(handOff("del_1"));
        await flush();
        session.tell({ type: "started", prompt: session.said[0] });

        vi.advanceTimersByTime(PROGRESS_EVERY_MS);
        session.event({ kind: "TextDelta", text: "I'll start with the page. Then the styles." });
        session.event({ kind: "ToolStarted", callId: "c1", name: "file_write", args: { path: "app/index.html" } });
        expect(appends(sent, "thinking")).toEqual([
            { type: "session.thinking.append", delegation_id: "del_1", content: "The builder is writing the page. It said: I'll start with the page." },
        ]);

        // within the interval, held back; the latest is sent when it's up
        session.event({ kind: "ToolStarted", callId: "c2", name: "file_write", args: { path: "app/style.css" } });
        session.event({ kind: "ToolStarted", callId: "c3", name: "test_app", args: {} });
        expect(appends(sent, "thinking")).toHaveLength(1);
        vi.advanceTimersByTime(PROGRESS_EVERY_MS);
        expect(appends(sent, "thinking").at(-1).content).toBe("The builder is trying the app.");
        expect(appends(sent, "thinking")).toHaveLength(2);

        session.tell({ type: "ended", status: "completed", reply: "Your **todo list** is ready: add items with `Enter`.\n\n```js\ncode()\n```", error: null });
        expect(appends(sent, "commentary")).toEqual([]);
        expect(sent.at(-1)).toEqual({ type: "session.thinking.append", delegation_id: "del_1", content: "" });
        expect(bridge.open).toEqual([]);
    });

    it("closes a delivered note without a fallback or delayed progress, even for an empty reply", async () => {
        const { bridge, sent, session } = setup();
        bridge.event(heard("Also add a timer."));
        bridge.event(handOff("del_1"));
        await flush();
        // a turn running already: the message rides a tool result
        session.event({ kind: "ToolStarted", callId: "c1", name: "terminal", args: {} });
        expect(appends(sent, "thinking")).toEqual([]);
        session.event({ kind: "Delivered", notes: [{ id: "n1", kind: "principal", label: "person", text: session.said[0] }] });
        session.event({ kind: "ToolStarted", callId: "c2", name: "terminal", args: {} });
        session.tell({ type: "ended", status: "completed", reply: "", error: null });
        vi.advanceTimersByTime(PROGRESS_EVERY_MS);
        expect(sent).toEqual([{ type: "session.thinking.append", delegation_id: "del_1", content: "" }]);
        expect(bridge.open).toEqual([]);
    });

    it("leaves one the turn missed for the turn after", async () => {
        const { bridge, sent, session } = setup();
        bridge.event(heard("Make it blue."));
        bridge.event(handOff("del_1"));
        await flush();
        session.tell({ type: "ended", status: "completed", reply: "Done with the earlier thing.", error: null });
        expect(appends(sent, "commentary")).toEqual([]);
        expect(bridge.open).toEqual(["del_1"]);
        session.tell({ type: "started", prompt: `typed words\n\n${session.said[0]}` });
        session.tell({ type: "ended", status: "completed", reply: "It's blue now.", error: null });
        expect(sent).toEqual([{ type: "session.thinking.append", delegation_id: "del_1", content: "" }]);
        expect(bridge.open).toEqual([]);
    });

    it.each([null, "Dark mode is ready."])("settles every hand-off once with at most one spoken answer (%s)", async (words) => {
        const { bridge, sent, session } = setup();
        bridge.event(heard("A todo list."));
        bridge.event(handOff("del_1"));
        await flush();
        session.tell({ type: "started", prompt: session.said[0] });
        bridge.event(heard("With dark mode."));
        bridge.event(handOff("del_2"));
        await flush();
        session.event({ kind: "Delivered", notes: [{ id: "n1", kind: "principal", label: "person", text: session.said[1] }] });
        if (words !== null) bridge.speak(session, words);
        session.tell({ type: "ended", status: "completed", reply: "A dark todo list.", error: null });
        expect(sent).toEqual([
            { type: "session.thinking.append", delegation_id: "del_1", content: "" },
            { type: words === null ? "session.thinking.append" : "session.commentary.append", delegation_id: "del_2", content: words ?? "" },
        ]);
        expect(bridge.open).toEqual([]);
    });

    it("ends every hand-off to the session when it doesn't complete", async () => {
        const { bridge, sent, session } = setup();
        bridge.event(heard("A todo list."));
        bridge.event(handOff("del_1"));
        await flush();
        session.tell({ type: "started", prompt: session.said[0] });
        bridge.event(heard("And a timer."));
        bridge.event(handOff("del_2"));
        await flush();
        session.tell({ type: "ended", status: "failed", reply: "", error: "the model refused" });
        expect(sent).toEqual([
            { type: "session.thinking.append", delegation_id: "del_1", content: "" },
            { type: "session.commentary.append", delegation_id: "del_2", content: "The builder stopped before finishing: the model refused" },
        ]);
        expect(bridge.open).toEqual([]);
    });

    it("answers a hand-off of sites allowed out loud itself, without the agent", async () => {
        const { bridge, sent, session } = setup();
        bridge.event({ type: "you", delta: "Allow GitHub." });
        bridge.event(handOff("del_1"));
        bridge.handled("e1", ["github.com"], true);
        bridge.event(heard("Allow GitHub.", "e1"));
        await flush();
        expect(session.said).toEqual([]);
        expect(appends(sent, "commentary").map((e) => [e.delegation_id, e.content])).toEqual([["del_1", allowedAnswer(["github.com"])]]);
        vi.advanceTimersByTime(5000);
        expect(appends(sent, "instructions")).toEqual([]);
    });

    it("passes on a short request that came with sites allowed out loud", async () => {
        const { bridge, session } = setup();
        bridge.handled("e1", ["github.com"], false);
        bridge.event(heard("Allow GitHub and make it blue.", "e1"));
        bridge.event(handOff("del_1"));
        await flush();
        expect(session.said).toEqual([`${MARKER}\nPerson: Allow GitHub and make it blue. (The studio has already allowed github.com.)`]);
    });

    it("tells the agent the sites were allowed when the hand-off asks for more", async () => {
        const { bridge, session } = setup();
        bridge.handled("e1", ["github.com"], false);
        bridge.event(heard("Allow GitHub, and then make the header blue.", "e1"));
        bridge.event(handOff("del_1"));
        await flush();
        expect(session.said).toEqual([`${MARKER}\nPerson: Allow GitHub, and then make the header blue. (The studio has already allowed github.com.)`]);
    });

    it("tells the persona of sites allowed out loud that no hand-off carried, and leaves them out of the next", async () => {
        const { bridge, sent, session } = setup();
        bridge.handled("e1", ["github.com"], true);
        bridge.event(heard("Allow GitHub.", "e1"));
        vi.advanceTimersByTime(2500);
        expect(appends(sent, "instructions").map((e) => e.content)).toEqual([allowedNote(["github.com"])]);
        bridge.event(heard("Make the header blue."));
        bridge.event(handOff("del_1"));
        await flush();
        expect(session.said).toEqual([`${MARKER}\nPerson: Make the header blue.`]);
    });

    it("answers with what the agent says, and not again at the turn's end", async () => {
        const { bridge, sent, session } = setup();
        bridge.event(heard("A clock."));
        bridge.event(handOff("del_1"));
        await flush();
        // before a turn has the message, words are told, not an answer
        expect(bridge.speak(session, "One moment.")).toBe(SAID);
        expect(bridge.open).toEqual(["del_1"]);
        session.tell({ type: "started", prompt: session.said[0] });
        expect(bridge.speak(session, "Your clock is ready.")).toBe(SAID);
        expect(bridge.open).toEqual([]);
        expect(bridge.speak(session, "It ticks, too.")).toBe(SAID);
        session.tell({ type: "ended", status: "completed", reply: "Built a clock in app/.", error: null });
        expect(appends(sent, "commentary").map((e) => [e.delegation_id, e.content])).toEqual([
            [null, "One moment."],
            ["del_1", "Your clock is ready."],
            [null, "It ticks, too."],
        ]);
        bridge.close();
        expect(bridge.speak(session, "Hello?")).toBe(NO_CALL);
    });

    it("tells quiet context about no hand-off", async () => {
        const { bridge, sent } = setup();
        bridge.context("The person stepped away.");
        expect(sent).toEqual([{ type: "session.thinking.append", delegation_id: null, content: "The person stepped away." }]);
        bridge.close();
        bridge.context("Anyone?");
        expect(sent).toHaveLength(1);
    });

    it("reports on nothing once the call is over", async () => {
        const { bridge, sent, session } = setup();
        bridge.event(handOff("del_1"));
        await flush();
        session.tell({ type: "started", prompt: session.said[0] });
        session.event({ kind: "ToolStarted", callId: "c1", name: "terminal", args: {} });
        bridge.close();
        expect(session.watchers.size).toBe(0);
        vi.advanceTimersByTime(PROGRESS_EVERY_MS);
        bridge.event(handOff("del_2"));
        await flush();
        expect(sent).toEqual([]);
        expect(session.say).toHaveBeenCalledOnce();
    });
});

describe("the call's own session", () => {
    /** A bridge whose call is in `session`, following it. */
    function attended() {
        const session = fakeSession("s1");
        /** @type {any[]} */
        const sent = [];
        const bridge = new PersonaBridge({ channel: recording(sent), current: () => session, home: () => "s1", replyWait: NO_WAIT });
        bridge.attend(session);
        return { bridge, sent, session };
    }

    it("passes typed messages as quiet context and keeps replies on screen", () => {
        const { sent, session } = attended();
        session.tell({ type: "started", prompt: '[attached: ["/workspace/uploads/a.png"]]\nMake it **blue**.' });
        session.event({ kind: "Delivered", notes: [{ id: "n1", kind: "principal", label: "person", text: "And bigger." }] });
        session.tell({ type: "ended", status: "completed", reply: "It's blue, and bigger.", error: null });
        expect(sent.map((e) => [e.type, e.delegation_id, e.content])).toEqual([
            ["session.thinking.append", null, 'The person typed to the builder, not aloud: "Make it blue."'],
            ["session.thinking.append", null, 'The person typed to the builder, not aloud: "And bigger."'],
        ]);
    });

    it("stays quiet for a turn already running when the call began and a later wake", () => {
        const { sent, session } = attended();
        session.event({ kind: "ToolStarted", callId: "c1", name: "terminal", args: {} });
        session.tell({ type: "ended", status: "completed", reply: "The timer has sounds now.", error: null });
        session.tell({ type: "started", prompt: "" });
        session.tell({ type: "ended", status: "completed", reply: "", error: null });
        expect(sent).toEqual([]);
    });

    it("still reports a failure without a hand-off", () => {
        const { sent, session } = attended();
        session.tell({ type: "ended", status: "failed", reply: "Incomplete.", error: "limit reached" });
        expect(sent).toEqual([{ type: "session.commentary.append", delegation_id: null, content: "The builder stopped before finishing: limit reached" }]);
    });

    it("only speaks the agent's explicit words, with or without a hand-off", async () => {
        const { bridge, sent, session } = attended();
        bridge.event(heard("A clock."));
        bridge.event(handOff("del_1"));
        await flush();
        session.tell({ type: "started", prompt: session.said[0] });
        bridge.speak(session, "A clock.");
        session.tell({ type: "ended", status: "completed", reply: "The plan.", error: null });
        expect(sent).toEqual([{ type: "session.commentary.append", delegation_id: "del_1", content: "A clock." }]);
        session.tell({ type: "started", prompt: "Typed." });
        bridge.speak(session, "Done, it ticks.");
        session.tell({ type: "ended", status: "completed", reply: "Long reply.", error: null });
        expect(appends(sent, "commentary").map((e) => e.content)).toEqual(["A clock.", "Done, it ticks."]);
        expect(appends(sent, "thinking").map((e) => e.content)).toEqual(['The person typed to the builder, not aloud: "Typed."']);
    });

    it("isn't told of another session's own turns", async () => {
        const { bridge, sent } = attended();
        const other = fakeSession("s2");
        bridge.attend(other);
        other.tell({ type: "started", prompt: "Typed elsewhere." });
        other.tell({ type: "ended", status: "completed", reply: "Done.", error: null });
        expect(sent).toEqual([]);
    });
});

describe("words for the persona", () => {
    it("are speakable", () => {
        expect(speakable("See [the docs](https://x.dev) and `app/main.js`.")).toBe("See the docs and app/main.js.");
        expect(speakable("## Done\n- one\n- two\n\n```\nnpm i\n```\nBye.")).toBe("Done one two Bye.");
        expect(speakable("Call 555-123-4567 or +44 20 7946 0958.")).toBe("Call a number shown on screen or a number shown on screen.");
        expect(speakable("Released 2026-11-28, version 0.40.1, 1,108 tests.")).toBe("Released 2026-11-28, version 0.40.1, 1,108 tests.");
        const long = `${"A sentence that goes on. ".repeat(60)}`;
        expect(speakable(long).length).toBeLessThanOrEqual(SPOKEN_MAX);
        expect(speakable(long).endsWith(".")).toBe(true);
    });

    it("name what a tool is doing, without paths", () => {
        expect(doingWords("file_edit", { path: "app/style.css" })).toBe("editing the styles");
        expect(doingWords("file_write", { path: "app/main.ts" })).toBe("writing the code");
        expect(doingWords("run_ts", {})).toBe("running code");
        expect(doingWords("something_new", {})).toBe("working");
        expect(doingWords("request_sites", { domains: ["google.com"], why: "directions" })).toBe("waiting for permission to reach google.com, asked for on screen");
        expect(doingWords("request_sites", {})).toBe("waiting for permission to reach some websites, asked for on screen");
    });

    it("say how a turn ended", () => {
        expect(outcome("completed", null)).toBeNull();
        expect(outcome("cancelled", null)).toBe("The builder was stopped before it finished.");
        expect(outcome("interrupted", "lost")).toMatch(/resume it on screen/);
        expect(outcome("failed", null)).toBe("The builder stopped before finishing.");
    });

    it("fit an append", async () => {
        const { bridge, sent, session } = setup();
        bridge.event(handOff("del_1"));
        await flush();
        session.tell({ type: "started", prompt: session.said[0] });
        session.tell({ type: "ended", status: "failed", reply: "", error: "x".repeat(5000) });
        expect(appends(sent, "commentary")[0].content.length).toBeLessThanOrEqual(APPEND_MAX);
    });

    it("read back as the person's own", () => {
        const message = handOffMessage([
            { who: "persona", text: "What shall we build?", live: false },
            { who: "you", text: "A clock.", live: false },
        ]);
        expect(personWords(message)).toBe("A clock.");
        expect(personWords("Person: typed, not spoken")).toBe("Person: typed, not spoken");
    });

    it("hand off with something said, always, the voice by its role", () => {
        expect(handOffMessage([])).toBe(`${MARKER}\n(The voice passed this on with nothing new said since the last request.)`);
        expect(handOffMessage([{ who: "persona", text: "Hang on", live: false, cut: true }])).toBe(`${MARKER}\nVoice: Hang on…`);
    });

    it("pass on the person's words without their fillers, and nothing else changed", () => {
        expect(withoutFillers("Uh, no, I'd like to see what the builder can do")).toBe("No, I'd like to see what the builder can do");
        expect(withoutFillers("Hmm. Make it blue, umm, please.")).toBe("Make it blue, please.");
        expect(withoutFillers("The hummingbird and the umbrella, er, the parasol")).toBe("The hummingbird and the umbrella, the parasol");
        expect(withoutFillers("Umm")).toBe("");
        const message = handOffMessage([
            { who: "persona", text: "Uh, anything specific?", live: false },
            { who: "you", text: "Uh, no.", live: false },
            { who: "you", text: "Um.", live: false },
        ]);
        // the voice's words as said; the person's without fillers, a line of nothing else gone
        expect(message).toBe(`${MARKER}\nVoice: Uh, anything specific?\nPerson: No.`);
    });

    it("read back line by line for the chat, a voice an earlier call named too", () => {
        expect(voiceLines(`${MARKER}\nVoice: What shall we build?\nPerson: A clock.\nSam: On it.`)).toEqual([
            { who: "voice", text: "What shall we build?" },
            { who: "person", text: "A clock." },
            { who: "voice", text: "On it." },
        ]);
        expect(voiceLines("Typed: not by voice")).toBeNull();
    });

    it("are found in a session's record, opening a turn or delivered as a note", () => {
        /** @param {any[]} parts */
        const run = (...parts) => /** @type {any} */ ({ messages: [{ role: "user", parts }] });
        expect(heardByVoice([run({ kind: "text", text: "Typed." })])).toBe(false);
        expect(heardByVoice([run({ kind: "text", text: `${MARKER}\nPerson: Hi.` })])).toBe(true);
        expect(heardByVoice([run({ kind: "tool_result", content: `ok\n[message from the person]\n${MARKER}\nPerson: Also blue.` })])).toBe(true);
    });
});

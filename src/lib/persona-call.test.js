import { afterEach, describe, expect, it, vi } from "vitest";
import { liveCall } from "./persona-bridge.js";
import { Asks } from "./asks.svelte.js";
import { askNote, revokedNote } from "./call-asks.js";
import * as spokenSites from "./spoken-sites.js";
import {
    BACK,
    GREETINGS,
    HOLD_CHECK_MS,
    MOVED,
    PersonaCall,
    RECAP_COMING,
    RECAP_FRESH,
    RECAP_MISSING,
    RECAP_READY,
    STEPPED_AWAY,
    UNDO_MS,
} from "./persona-call.svelte.js";

afterEach(() => {
    vi.useRealTimers();
});

/** How long these calls may hold. */
const HOLD_MS = 5 * 60_000;

/**
 * A stand-in for a call's channel (`calls.js`): connect() waits until
 * the test settles it, and the test plays the events.
 */
function fakeChannel() {
    /** @type {((event: import("./calls.js").ChannelEvent) => void)[]} */
    const handlers = [];
    /** @type {{ resolve: () => void, reject: (e: unknown) => void }} */
    let connecting = { resolve: () => {}, reject: () => {} };
    const channel = {
        name: "Meridian",
        hasFace: true,
        listen: (/** @type {any} */ fn) => (handlers.push(fn), () => {}),
        connect: vi.fn(() => new Promise((resolve, reject) => (connecting = { resolve: () => resolve(undefined), reject }))),
        disconnect: vi.fn(async () => {
            for (const fn of handlers) fn({ type: "closed" });
        }),
        note: vi.fn(async (/** @type {any} */ _kind, /** @type {string} */ _text, /** @type {string | null} */ _handOff = null) => {}),
        respond: vi.fn(async (/** @type {string} */ _instructions) => {}),
        setMuted: vi.fn(async (/** @type {boolean} */ muted) => muted),
        show: vi.fn(),
        explain: vi.fn((/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error))),
    };
    return {
        channel,
        /** @param {import("./calls.js").ChannelEvent} event */
        emit(event) {
            for (const fn of handlers) fn(event);
        },
        connected() {
            this.emit({ type: "connected" });
            connecting.resolve();
        },
        live() {
            this.connected();
            this.emit({ type: "ready" });
        },
        /** @param {unknown} error */
        fail(error) {
            connecting.reject(error);
        },
        /** What the persona was told, as [kind, hand-off, text]. */
        notes() {
            return channel.note.mock.calls.map(([kind, text, handOff]) => [kind, handOff ?? null, text]);
        },
        /** The greeting the persona was asked for. */
        greeting() {
            return channel.respond.mock.calls[0]?.[0];
        },
    };
}

/** A session open in the page, as the bridge sees it. @param {string} name @param {string} title */
function fakeSession(name, title) {
    /** @type {Set<(happening: any) => void>} */
    const watchers = new Set();
    return {
        name,
        title,
        watchers,
        say: vi.fn(async (/** @type {string} */ _text) => {}),
        recordCall: vi.fn(async (/** @type {any} */ _record) => {}),
        watchTurns: (/** @type {any} */ fn) => (watchers.add(fn), () => watchers.delete(fn)),
        /** @param {any} happening */
        tell(happening) {
            for (const fn of watchers) fn(happening);
        },
    };
}

/**
 * A call on fakes. Each session's recap waits until the test gives it
 * (`give`), unless `recaps` are given up front.
 *
 * @param {{ recaps?: Record<string, import("./call-recap.js").Recap | null>, approvals?: boolean }} [opts]
 */
function setup({ recaps = {}, approvals = false } = {}) {
    const fake = fakeChannel();
    const asks = new Asks();
    /** The page's requests for sites, on `asks`: answers granted in `granted`, by session. */
    const granted = /** @type {Record<string, string[]>} */ ({});
    const sites = {
        open: (/** @type {string} */ session) => /** @type {any} */ (asks.of(session, "sites")),
        answer: vi.fn((/** @type {string} */ session, /** @type {string[]} */ allowed) => {
            const q = asks.of(session, "sites");
            if (q === undefined) return;
            granted[session] = [...(granted[session] ?? []), ...allowed];
            q.answer(allowed.length > 0);
        }),
        grants: {
            revokeSites: vi.fn((/** @type {string} */ session, /** @type {string} */ domain) => {
                granted[session] = (granted[session] ?? []).filter((d) => d !== domain);
            }),
        },
    };
    const open = vi.fn(() => /** @type {any} */ (fake.channel));
    const sessions = { s1: fakeSession("s1", "Clock app"), s2: fakeSession("s2", "Second") };
    const find = vi.fn(async (/** @type {string} */ name) => /** @type {any} */ (sessions)[name] ?? null);
    /** @type {Record<string, (recap: import("./call-recap.js").Recap | null) => void>} */
    const waiting = {};
    const brief = vi.fn(async (/** @type {string} */ name) => (name in recaps ? recaps[name] : new Promise((resolve) => (waiting[name] = resolve))));
    /** The sessions with work going on (a turn running, a delegate working), by name. */
    const busy = new Set();
    const working = async (/** @type {string} */ name) => busy.has(name);
    // hand-offs go at once: waiting for the persona's reply is the bridge's tests'
    const replyWait = { startMs: 0, maxMs: 0 };
    const call = new PersonaCall({ open, find, brief: /** @type {any} */ (brief), holdFor: () => HOLD_MS, working, asks, sites: async () => sites, spoken: async () => spokenSites, approvals: () => approvals, replyWait });
    // the person looks at the session they call from, as the page tells the call
    call.looking("s1");
    /** @param {string} name @param {import("./call-recap.js").Recap | null} recap */
    const give = async (name, recap) => {
        waiting[name]?.(recap);
        await settle();
    };
    return { call, fake, open, sessions, brief, give, asks, sites, granted, busy };
}

const RECAP = { fresh: false, text: 'About the session "Clock app": A clock, ticking.' };

const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("a call", () => {
    it("starts in its session, on a channel of the service chosen", async () => {
        const { call, fake, open } = setup();
        const started = call.start("s1");
        expect(call.phase).toBe("connecting");
        expect(call.session).toBe("s1");
        expect(liveCall.session).toBe("s1");
        // named after its voice, for this call alone
        expect(call.name).toBe("Meridian");
        expect(liveCall.name).toBe("Meridian");
        expect(open).toHaveBeenCalledOnce();
        expect(fake.channel.connect).toHaveBeenCalledOnce();
        fake.connected();
        await started;
        expect(call.active).toBe(true);
    });

    it("asks the persona to open once it is ready", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.emit({ type: "preparing" });
        expect(call.phase).toBe("preparing");
        fake.connected();
        fake.emit({ type: "ready" });
        expect(call.phase).toBe("live");
        expect(fake.greeting()).toBe(GREETINGS.catchingUp);
    });

    it("shows its channel the face's and the voice's elements, as they come and go", async () => {
        const { call, fake } = setup();
        const video = /** @type {any} */ ({ id: "v" });
        const audio = /** @type {any} */ ({ id: "a" });
        void call.start("s1");
        const offAudio = call.attachAudio(audio);
        expect(fake.channel.show).toHaveBeenLastCalledWith({ video: null, audio });
        const offVideo = call.attachVideo(video);
        expect(fake.channel.show).toHaveBeenLastCalledWith({ video, audio });
        // the face's pane goes (another session looked at); the voice stays
        offVideo();
        expect(fake.channel.show).toHaveBeenLastCalledWith({ video: null, audio });
        offAudio();
        expect(fake.channel.show).toHaveBeenLastCalledWith({ video: null, audio: null });
    });

    it("keeps the transcript", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.emit({ type: "you-done", text: "Hello.", id: "e1" });
        fake.emit({ type: "persona", delta: "Hi there." });
        expect(call.lines.map((line) => line.text)).toEqual(["Hello.", "Hi there."]);
    });

    it("hangs up, closing the call's band at once", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.connected();
        fake.emit({ type: "persona", delta: "Bye" });
        // the voice's last words take a moment
        /** @type {() => void} */
        let finish = () => {};
        fake.channel.disconnect.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(undefined))));
        const hanging = call.hangUp();
        expect(call.phase).toBe("ending");
        expect(call.closed).toBe(true);
        finish();
        await hanging;
        expect(fake.channel.disconnect).toHaveBeenCalledOnce();
        expect(call.phase).toBe("idle");
        expect(call.closed).toBe(false);
        expect(call.lines).toEqual([]);
        expect(call.ended).toBeNull();
        expect(call.session).toBeNull();
        expect(liveCall.session).toBeNull();
    });

    it("stays closed when the person hangs up while it connects", async () => {
        const { call, fake } = setup();
        const starting = call.start("s1");
        await call.hangUp();
        fake.fail(new Error("The connection closed."));
        await starting;
        expect(call.failure).toBeNull();
        expect(call.closed).toBe(false);
        expect(call.session).toBeNull();
        expect(call.lines).toEqual([]);
    });

    it("keeps the transcript and its session, until dismissed, when the studio ends it", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.connected();
        fake.emit({ type: "persona", delta: "Bye" });
        await call.hangUp("The call's session was deleted.");
        expect(call.phase).toBe("idle");
        expect(call.closed).toBe(false);
        expect(call.ended).toBe("The call's session was deleted.");
        expect(call.lines).toEqual([{ who: "persona", text: "Bye", live: false }]);
        expect(call.session).toBe("s1");
        call.dismiss();
        expect(call.lines).toEqual([]);
        expect(call.ended).toBeNull();
        expect(call.session).toBeNull();
    });

    it("says why it ended when the service ends it", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.connected();
        fake.emit({ type: "ended", why: "The persona ended the call." });
        fake.emit({ type: "closed" });
        expect(call.phase).toBe("idle");
        expect(call.ended).toBe("The persona ended the call.");
    });

    it("says why it couldn't start, once, in the channel's words", async () => {
        const { call, fake } = setup();
        const started = call.start("s1");
        fake.emit({ type: "ended", why: "The call couldn't start: no key." });
        fake.fail(new Error("The minter has no key."));
        await started;
        expect(call.phase).toBe("idle");
        expect(call.failure).toBe("The minter has no key.");
        expect(call.ended).toBeNull();
    });

    it("says why it couldn't start when the channel said it was over first", async () => {
        const { call, fake } = setup();
        const started = call.start("s1");
        fake.emit({ type: "closed" });
        expect(call.phase).toBe("idle");
        fake.fail(new Error("The browser didn't allow the microphone."));
        await started;
        expect(call.failure).toMatch(/microphone/);
    });

    it("leaves a newer call alone when an older start fails late", async () => {
        const { call, fake, open } = setup();
        const first = call.start("s1");
        fake.emit({ type: "closed" });
        const second = fakeChannel();
        open.mockImplementationOnce(() => /** @type {any} */ (second.channel));
        void call.start("s1");
        fake.fail(new Error("the first call's"));
        await first;
        expect(call.failure).toBeNull();
        expect(call.phase).toBe("connecting");
    });

    it("mutes and unmutes the microphone while live", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        await call.toggleMute();
        expect(fake.channel.setMuted).not.toHaveBeenCalled();
        fake.live();
        await call.toggleMute();
        expect(call.muted).toBe(true);
        await call.toggleMute();
        expect(call.muted).toBe(false);
    });

    it("notes what is worth knowing while it runs", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.emit({ type: "queued" });
        expect(call.note).toMatch(/busy/);
        fake.connected();
        expect(call.note).toBeNull();
        fake.emit({ type: "mic-silent", silent: true });
        expect(call.note).toMatch(/microphone/);
        fake.emit({ type: "network", quality: "good" });
        expect(call.note).toBeNull();
        fake.emit({ type: "speaking", who: "persona", speaking: true });
        expect(call.personaSpeaking).toBe(true);
        fake.emit({ type: "time-left", seconds: 300 });
        expect(call.secondsLeft).toBe(300);
    });

    it("hands what the persona passes on to its own session, until it hangs up", async () => {
        const { call, fake, sessions } = setup();
        void call.start("s1");
        call.looking("s2");
        fake.live();
        fake.emit({ type: "you-done", text: "Build a clock.", id: "e1" });
        fake.emit({ type: "hand-off", id: "del_1" });
        await settle();
        // the call's session, not the one looked at
        expect(sessions.s1.say).toHaveBeenCalledWith("[via: voice call]\nPerson: Build a clock.");
        expect(sessions.s2.say).not.toHaveBeenCalled();
        expect(sessions.s1.watchers.size).toBe(1);
        expect(liveCall.bridge).not.toBeNull();
        await call.hangUp();
        expect(sessions.s1.watchers.size).toBe(0);
        expect(liveCall.bridge).toBeNull();
    });

    it("keeps what the studio told the persona in the transcript", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.live();
        call.looking("s2");
        await settle();
        expect(call.lines.at(-1)).toEqual({ who: "note", kind: "context", text: STEPPED_AWAY, live: false });
    });

    it("starts one call at a time, and a new one from a clean slate", async () => {
        const { call, fake, open } = setup();
        void call.start("s1");
        void call.start("s2");
        expect(open).toHaveBeenCalledOnce();
        expect(call.session).toBe("s1");
        fake.connected();
        fake.emit({ type: "persona", delta: "Old." });
        await call.hangUp();
        void call.start("s2");
        expect(open).toHaveBeenCalledTimes(2);
        expect(call.lines).toEqual([]);
        expect(call.ended).toBeNull();
        expect(call.session).toBe("s2");
    });
});

describe("a call on hold", () => {
    it("holds while the person looks at another session, and goes on when they're back", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.live();
        const greeted = fake.notes().length;
        call.looking("s2");
        await settle();
        expect(call.held).toBe(true);
        expect(call.muted).toBe(true);
        expect(fake.notes().slice(greeted)).toEqual([["context", null, STEPPED_AWAY]]);
        call.looking("s1");
        await settle();
        expect(call.held).toBe(false);
        expect(call.muted).toBe(false);
        expect(fake.notes().slice(greeted)).toEqual([
            ["context", null, STEPPED_AWAY],
            ["context", null, BACK],
        ]);
    });

    it("leaves a microphone the person muted muted", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.live();
        await call.toggleMute();
        call.looking("s2");
        await settle();
        call.looking("s1");
        await settle();
        expect(fake.channel.setMuted.mock.calls).toEqual([[true]]);
        expect(call.muted).toBe(true);
    });

    it("holds once it's live, if the person looked away while it connected", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        call.looking("s2");
        await settle();
        expect(call.held).toBe(false);
        fake.live();
        await settle();
        expect(call.held).toBe(true);
    });

    it("moves to the session looked at when asked, and the persona is told, then given its recap", async () => {
        const { call, fake, give } = setup({ recaps: { s1: RECAP } });
        void call.start("s1");
        await settle();
        fake.live();
        const greeted = fake.notes().length;
        call.looking("s2");
        await settle();
        await call.move("s2");
        expect(call.session).toBe("s2");
        expect(liveCall.session).toBe("s2");
        expect(call.held).toBe(false);
        expect(call.muted).toBe(false);
        await give("s2", { fresh: true, text: "New." });
        expect(fake.notes().slice(greeted)).toEqual([
            ["context", null, STEPPED_AWAY],
            ["context", null, MOVED("Second")],
            ["context", null, "New."],
            ["instruct", null, RECAP_FRESH],
        ]);
    });

    it("names the session a late answer comes from, once the call has moved", async () => {
        const { call, fake, sessions } = setup();
        void call.start("s1");
        fake.live();
        fake.emit({ type: "you-done", text: "A clock.", id: "e1" });
        fake.emit({ type: "hand-off", id: "del_1" });
        await settle();
        sessions.s1.tell({ type: "started", prompt: sessions.s1.say.mock.calls[0][0] });
        call.looking("s2");
        await call.move("s2");
        liveCall.bridge?.speak(sessions.s1, "The clock is ready.");
        sessions.s1.tell({ type: "ended", status: "completed", reply: "See the clock.", error: null });
        expect(fake.notes()).toContainEqual(["answer", "del_1", 'In the session "Clock app": The clock is ready.']);
    });

    it("ends once quiet a while on hold, counted from the end of its work", async () => {
        vi.useFakeTimers();
        const { call, fake, sessions } = setup();
        void call.start("s1");
        fake.live();
        fake.emit({ type: "hand-off", id: "del_1" });
        await settle();
        sessions.s1.tell({ type: "started", prompt: sessions.s1.say.mock.calls[0][0] });
        call.looking("s2");
        await settle();
        // a hand-off still open: the call waits for its answer
        vi.advanceTimersByTime(HOLD_MS + HOLD_CHECK_MS);
        await settle();
        expect(fake.channel.disconnect).not.toHaveBeenCalled();
        sessions.s1.tell({ type: "ended", status: "completed", reply: "Done.", error: null });
        expect(fake.notes()).toContainEqual(["settled", "del_1", ""]);
        expect(call.pending).toBe(0);
        expect(call.lines.some(line => line.who === "note" && (line.text === "" || line.text.includes("Done.")))).toBe(false);
        // the quiet counts from completion
        vi.advanceTimersByTime(HOLD_MS - HOLD_CHECK_MS);
        await settle();
        expect(fake.channel.disconnect).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2 * HOLD_CHECK_MS);
        await settle();
        expect(fake.channel.disconnect).toHaveBeenCalledOnce();
        expect(call.ended).toBe("The call ended after 5 quiet minutes on hold.");
    });

    it("waits on hold while its session works, with no hand-off open", async () => {
        vi.useFakeTimers();
        const { call, fake, busy } = setup();
        void call.start("s1");
        fake.live();
        // a turn running that no hand-off waits on: typed, woken, or one whose hand-off an early word answered
        busy.add("s1");
        call.looking("s2");
        await settle();
        for (let i = 0; i < 3; i++) {
            vi.advanceTimersByTime(HOLD_MS);
            await settle();
        }
        expect(fake.channel.disconnect).not.toHaveBeenCalled();
        busy.delete("s1");
        vi.advanceTimersByTime(HOLD_MS - HOLD_CHECK_MS);
        await settle();
        expect(fake.channel.disconnect).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2 * HOLD_CHECK_MS);
        await settle();
        expect(fake.channel.disconnect).toHaveBeenCalledOnce();
    });
});

describe("a call's opening", () => {
    it("opens with the recap when it has come in time", async () => {
        const { call, fake, brief } = setup({ recaps: { s1: RECAP } });
        void call.start("s1");
        expect(brief).toHaveBeenCalledWith("s1");
        await settle();
        fake.live();
        expect(fake.notes()).toEqual([["context", null, RECAP.text]]);
        expect(fake.greeting()).toBe(GREETINGS.recap);
    });

    it("asks what to build, in a new session", async () => {
        const { call, fake } = setup({ recaps: { s1: { fresh: true, text: "New." } } });
        void call.start("s1");
        await settle();
        fake.live();
        expect(fake.greeting()).toBe(GREETINGS.fresh);
    });

    it("says it's catching up, and tells the recap when it comes", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        fake.live();
        expect(fake.notes()).toEqual([["context", null, RECAP_COMING]]);
        expect(fake.greeting()).toBe(GREETINGS.catchingUp);
        await give("s1", RECAP);
        expect(fake.notes()).toEqual([
            ["context", null, RECAP_COMING],
            ["context", null, RECAP.text],
            ["instruct", null, RECAP_READY],
        ]);
    });

    it("doesn't interrupt a person who has started talking with it", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        fake.live();
        fake.emit({ type: "you-done", text: "Make it blue.", id: "e1" });
        await give("s1", RECAP);
        expect(fake.notes().at(-1)).toEqual(["context", null, RECAP.text]);
    });

    it("says it couldn't catch up when the recap fails", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        fake.live();
        await give("s1", null);
        expect(fake.notes().at(-1)).toEqual(["instruct", null, RECAP_MISSING]);
    });

    it("drops a recap that comes after the call moved on", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        fake.live();
        call.looking("s2");
        await settle();
        await call.move("s2");
        await give("s1", RECAP);
        expect(fake.notes().map(([, , text]) => text)).not.toContain(RECAP.text);
    });
});

describe("a call's record", () => {
    /** A record's lines, briefly. @param {any} record */
    const said = (record) => record.lines.filter((/** @type {any} */ l) => l.who !== "note").map((/** @type {any} */ l) => `${l.who}: ${l.text}`);

    it("is kept in its session when it ends, notes and all", async () => {
        const { call, fake, sessions } = setup({ recaps: { s1: RECAP } });
        void call.start("s1");
        await settle();
        fake.live();
        fake.emit({ type: "you-done", text: "Hello.", id: "e1" });
        fake.emit({ type: "persona", delta: "Hi!" });
        await call.hangUp();
        await settle();
        expect(sessions.s1.recordCall).toHaveBeenCalledOnce();
        const record = sessions.s1.recordCall.mock.calls[0][0];
        expect(record).toMatchObject({ id: expect.stringMatching(/^call-/), ended: "You hung up.", voice: "Meridian" });
        expect(said(record)).toEqual(["you: Hello.", "persona: Hi!"]);
        expect(record.lines[0]).toEqual({ who: "note", kind: "context", text: RECAP.text });
    });

    it("isn't kept when nothing was said", async () => {
        const { call, fake, sessions } = setup();
        const started = call.start("s1");
        fake.fail(new Error("The minter has no key."));
        await started;
        await settle();
        expect(sessions.s1.recordCall).not.toHaveBeenCalled();
    });

    it("is kept in each session a moved call was in, its part there", async () => {
        const { call, fake, sessions } = setup({ recaps: { s1: RECAP, s2: RECAP } });
        void call.start("s1");
        await settle();
        fake.live();
        fake.emit({ type: "you-done", text: "A clock.", id: "e1" });
        call.looking("s2");
        await call.move("s2");
        await settle();
        fake.emit({ type: "you-done", text: "Now a timer.", id: "e2" });
        await call.hangUp();
        await settle();
        const first = sessions.s1.recordCall.mock.calls[0][0];
        const second = sessions.s2.recordCall.mock.calls[0][0];
        expect(first).toMatchObject({ ended: null, movedTo: "s2" });
        expect(said(first)).toEqual(["you: A clock."]);
        expect(second).toMatchObject({ id: first.id, ended: "You hung up.", movedFrom: "s1" });
        expect(said(second)).toEqual(["you: Now a timer."]);
    });

    it("keeps each visit to a session apart when the call comes back to it", async () => {
        const { call, fake, sessions } = setup({ recaps: { s1: RECAP, s2: RECAP } });
        void call.start("s1");
        await settle();
        fake.live();
        fake.emit({ type: "you-done", text: "A clock.", id: "e1" });
        call.looking("s2");
        await call.move("s2");
        await settle();
        fake.emit({ type: "you-done", text: "Now a timer.", id: "e2" });
        call.looking("s1");
        await call.move("s1");
        await settle();
        fake.emit({ type: "you-done", text: "Back to the clock.", id: "e3" });
        await call.hangUp();
        await settle();
        const [first, again] = sessions.s1.recordCall.mock.calls.map(([record]) => record);
        const there = sessions.s2.recordCall.mock.calls[0][0];
        expect(there.id).toBe(first.id);
        expect(again.id).toBe(`${first.id}-2`);
        expect(said(first)).toEqual(["you: A clock."]);
        expect(said(again)).toEqual(["you: Back to the clock."]);
    });

    it("follows its session from the start", async () => {
        const { call, sessions } = setup();
        void call.start("s1");
        await settle();
        expect(sessions.s1.watchers.size).toBe(1);
    });
});

describe("a call and what its agent asks on screen", () => {
    it("tells the persona as an ask opens in the call's session, and not one in another", async () => {
        const { call, fake, asks } = setup({ recaps: { s1: RECAP } });
        void call.start("s1");
        fake.live();
        await settle();
        void asks.ask("s1", "confirm", { step: "Pay $40 to Acme", tab: 1, title: "", url: "" });
        void asks.ask("s2", "key", { name: "K", origins: [], why: "" });
        const instructions = fake.notes().filter(([kind]) => kind === "instruct").map(([, , text]) => text);
        expect(instructions).toContain(askNote({ kind: "confirm", step: "Pay $40 to Acme" }));
        expect(instructions).not.toContain(askNote({ kind: "key" }));
    });

    it("tells the persona of an ask that opened while it connected, or before the call, once it can hear", async () => {
        const early = setup({ recaps: { s1: RECAP } });
        void early.call.start("s1");
        void early.asks.ask("s1", "key", { name: "K", origins: [], why: "" });
        expect(early.fake.notes().filter(([kind]) => kind === "instruct")).toEqual([]);
        early.fake.live();
        await settle();
        expect(early.fake.notes().map(([, , text]) => text)).toContain(askNote({ kind: "key" }));

        const before = setup({ recaps: { s1: RECAP } });
        void before.asks.ask("s1", "confirm", { step: "Send the email", tab: 1, title: "", url: "" });
        void before.call.start("s1");
        before.fake.live();
        await settle();
        expect(before.fake.notes().map(([, , text]) => text)).toContain(askNote({ kind: "confirm", step: "Send the email" }));
    });

    it("tells the persona of an ask open in the session a call moves to", async () => {
        const { call, fake, asks } = setup({ recaps: { s1: RECAP, s2: RECAP } });
        void call.start("s1");
        fake.live();
        await settle();
        void asks.ask("s2", "key", { name: "K", origins: [], why: "" });
        expect(fake.notes().map(([, , text]) => text)).not.toContain(askNote({ kind: "key" }));
        call.looking("s2");
        await call.move("s2");
        expect(fake.notes().map(([, , text]) => text)).toContain(askNote({ kind: "key" }));
    });

    it("says sites can be allowed out loud only with the setting on", async () => {
        const off = setup({ recaps: { s1: RECAP } });
        void off.call.start("s1");
        off.fake.live();
        await settle();
        void off.asks.ask("s1", "sites", { domains: ["github.com"], why: "" });
        expect(off.fake.notes().at(-1)?.[2]).toBe(askNote({ kind: "sites", domains: ["github.com"] }));
        const on = setup({ recaps: { s1: RECAP }, approvals: true });
        void on.call.start("s1");
        on.fake.live();
        await settle();
        void on.asks.ask("s1", "sites", { domains: ["github.com"], why: "" });
        expect(on.fake.notes().at(-1)?.[2]).toBe(askNote({ kind: "sites", domains: ["github.com"] }, { byVoice: true, names: ["github"] }));
    });

    it("allows the sites the person names out loud, and takes them back on Undo", async () => {
        vi.useFakeTimers();
        const { call, fake, asks, sites, granted } = setup({ recaps: { s1: RECAP }, approvals: true });
        void call.start("s1");
        fake.live();
        await settle();
        const answered = asks.ask("s1", "sites", { domains: ["github.com", "stripe.com"], why: "" });
        vi.advanceTimersByTime(3000);
        fake.emit({ type: "you", delta: "Allow GitHub." });
        fake.emit({ type: "you-done", text: "Allow GitHub.", id: "e1" });
        await expect(answered).resolves.toBe(true);
        expect(granted.s1).toEqual(["github.com"]);
        expect(call.allowed).toEqual({ session: "s1", domains: ["github.com"] });
        call.undoAllowed();
        expect(sites.grants.revokeSites).toHaveBeenCalledWith("s1", "github.com");
        expect(granted.s1).toEqual([]);
        expect(call.allowed).toBeNull();
        expect(fake.notes().at(-1)).toEqual(["context", null, revokedNote(["github.com"])]);
    });

    it("lets Undo lapse", async () => {
        vi.useFakeTimers();
        const { call, fake, asks } = setup({ recaps: { s1: RECAP }, approvals: true });
        void call.start("s1");
        fake.live();
        await settle();
        void asks.ask("s1", "sites", { domains: ["github.com"], why: "" });
        fake.emit({ type: "you-done", text: "Allow GitHub.", id: "e1" });
        expect(call.allowed).not.toBeNull();
        vi.advanceTimersByTime(UNDO_MS);
        expect(call.allowed).toBeNull();
    });

    it("allows nothing out loud with the setting off, on hold, or spoken over the persona", async () => {
        vi.useFakeTimers();
        const off = setup({ recaps: { s1: RECAP } });
        void off.call.start("s1");
        off.fake.live();
        await settle();
        void off.asks.ask("s1", "sites", { domains: ["github.com"], why: "" });
        off.fake.emit({ type: "you-done", text: "Allow GitHub.", id: "e1" });
        expect(off.sites.answer).not.toHaveBeenCalled();

        const held = setup({ recaps: { s1: RECAP }, approvals: true });
        void held.call.start("s1");
        held.fake.live();
        await settle();
        held.call.looking("s2");
        await settle();
        void held.asks.ask("s1", "sites", { domains: ["github.com"], why: "" });
        held.fake.emit({ type: "you-done", text: "Allow GitHub.", id: "e1" });
        expect(held.sites.answer).not.toHaveBeenCalled();

        const over = setup({ recaps: { s1: RECAP }, approvals: true });
        void over.call.start("s1");
        over.fake.live();
        await settle();
        void over.asks.ask("s1", "sites", { domains: ["github.com"], why: "" });
        over.fake.emit({ type: "persona", delta: "You can say allow GitHub" });
        vi.advanceTimersByTime(300);
        over.fake.emit({ type: "you", delta: "Allow GitHub" });
        over.fake.emit({ type: "you-done", text: "Allow GitHub.", id: "e1" });
        expect(over.sites.answer).not.toHaveBeenCalled();
    });
});

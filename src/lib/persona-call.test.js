import { ApiError, JoinTimeoutError, LegalRequiredError, MediaAccessError } from "@nuancelabs/js-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MinterError } from "./minter-client.js";
import { liveCall } from "./persona-bridge.js";
import {
    BACK,
    GREETINGS,
    HOLD_CHECK_MS,
    HOLD_MS,
    MOVED,
    PersonaCall,
    RECAP_COMING,
    RECAP_FRESH,
    RECAP_MISSING,
    RECAP_READY,
    STEPPED_AWAY,
    endText,
    startFailure,
} from "./persona-call.svelte.js";

afterEach(() => {
    vi.useRealTimers();
});

/**
 * A stand-in for the SDK's conversation: connect() waits until the test
 * settles it, and the test plays the events.
 */
function fakeConversation() {
    /** @type {((event: any) => void)[]} */
    const changes = [];
    /** @type {((event: any) => void)[]} */
    const events = [];
    /** @type {{ resolve: () => void, reject: (e: unknown) => void }} */
    let connecting = { resolve: () => {}, reject: () => {} };
    const video = { attach: vi.fn(), detach: vi.fn(), isEnabled: true };
    const audio = { attach: vi.fn(), detach: vi.fn(), isEnabled: true };
    let muted = false;
    const conversation = {
        state: "idle",
        options: /** @type {any} */ (null),
        onChange: (/** @type {any} */ fn) => (changes.push(fn), () => {}),
        onInterfaceEvent: (/** @type {any} */ fn) => (events.push(fn), () => {}),
        connect: vi.fn(() => new Promise((resolve, reject) => (connecting = { resolve: () => resolve(undefined), reject }))),
        disconnect: vi.fn(async () => {
            conversation.state = "disconnected";
            for (const fn of changes) fn({ type: "state-changed", state: "disconnected" });
        }),
        sendInterfaceEvent: vi.fn(async (/** @type {any} */ _event) => {}),
        avatar: { videoTrack: video, audioTrack: audio },
        user: {
            muteAudio: vi.fn(async () => {
                muted = true;
            }),
            unmuteAudio: vi.fn(async () => {
                muted = false;
            }),
            get isMuted() {
                return muted;
            },
        },
    };
    return {
        conversation,
        video,
        audio,
        /** @param {any} event */
        change(event) {
            if (event.type === "state-changed") conversation.state = event.state;
            for (const fn of changes) fn(event);
        },
        /** @param {any} event */
        event(event) {
            for (const fn of events) fn(event);
        },
        connected() {
            this.change({ type: "state-changed", state: "connected" });
            connecting.resolve();
        },
        live() {
            this.connected();
            this.change({ type: "avatar-presented" });
        },
        /** @param {unknown} error */
        fail(error) {
            connecting.reject(error);
        },
        /** The appends sent, as [kind, delegation id, content]. */
        appends() {
            return conversation.sendInterfaceEvent.mock.calls
                .map(([e]) => e)
                .filter((e) => /^session\..*\.append$/.test(e.type))
                .map((e) => [e.type.split(".")[1], e.delegation_id, e.content]);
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
 * (`recaps.give`), unless `recaps` are given up front.
 *
 * @param {{ recaps?: Record<string, import("./call-recap.js").Recap | null> }} [opts]
 */
function setup({ recaps = {} } = {}) {
    const fake = fakeConversation();
    const token = vi.fn(async () => "st_1");
    const create = vi.fn((/** @type {any} */ options) => ((fake.conversation.options = options), /** @type {any} */ (fake.conversation)));
    const sessions = { s1: fakeSession("s1", "Clock app"), s2: fakeSession("s2", "Second") };
    const find = vi.fn(async (/** @type {string} */ name) => /** @type {any} */ (sessions)[name] ?? null);
    /** @type {Record<string, (recap: import("./call-recap.js").Recap | null) => void>} */
    const waiting = {};
    const brief = vi.fn(async (/** @type {string} */ name) => (name in recaps ? recaps[name] : new Promise((resolve) => (waiting[name] = resolve))));
    const call = new PersonaCall({ create, token, find, brief: /** @type {any} */ (brief) });
    // the person looks at the session they call from, as the page tells the call
    call.looking("s1");
    /** @param {string} name @param {import("./call-recap.js").Recap | null} recap */
    const give = async (name, recap) => {
        waiting[name]?.(recap);
        await settle();
    };
    return { call, fake, create, token, sessions, brief, give };
}

const RECAP = { fresh: false, text: 'About the session "Clock app": A clock, ticking.' };

const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("a call", () => {
    it("starts in its session, with the minter's token and no camera", async () => {
        const { call, fake, create, token } = setup();
        const started = call.start("s1");
        expect(call.phase).toBe("connecting");
        expect(call.session).toBe("s1");
        expect(liveCall.session).toBe("s1");
        expect(create).toHaveBeenCalledOnce();
        expect(fake.conversation.options.mediaDevices).toEqual({ cameraEnabled: false });
        expect(fake.conversation.options.token).toBe(token);
        fake.connected();
        await started;
        expect(call.active).toBe(true);
    });

    it("asks the persona to open once it is in view", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.change({ type: "avatar-preparing" });
        expect(call.phase).toBe("preparing");
        fake.connected();
        fake.change({ type: "avatar-ready" });
        fake.change({ type: "avatar-presented" });
        expect(call.phase).toBe("live");
        expect(fake.conversation.sendInterfaceEvent).toHaveBeenCalledWith({ type: "response.create", response: { instructions: GREETINGS.catchingUp } });
    });

    it("plays the persona's face and voice in what's attached, before or after its tracks come", async () => {
        const { call, fake } = setup();
        const video = /** @type {any} */ ({ id: "v" });
        const audio = /** @type {any} */ ({ id: "a" });
        void call.start("s1");
        fake.connected();
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).not.toHaveBeenCalled();
        const offAudio = call.attachAudio(audio);
        expect(fake.audio.attach).toHaveBeenCalledWith(audio);
        expect(fake.video.attach).not.toHaveBeenCalled();
        const offVideo = call.attachVideo(video);
        expect(fake.video.attach).toHaveBeenCalledWith(video);
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).toHaveBeenCalledTimes(2);
        // the face's pane goes (another session looked at); the voice stays
        offVideo();
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).toHaveBeenCalledTimes(2);
        expect(fake.audio.attach).toHaveBeenLastCalledWith(audio);
        offAudio();
    });

    it("keeps the transcript", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.event({ type: "session.input_transcript.done", transcript: "Hello.", event_id: "e1" });
        fake.event({ type: "session.output_transcript.delta", delta: "Hi there." });
        expect(call.lines.map((line) => line.text)).toEqual(["Hello.", "Hi there."]);
    });

    it("hangs up, keeping the transcript and its session until dismissed", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.connected();
        fake.event({ type: "session.output_transcript.delta", delta: "Bye" });
        await call.hangUp();
        expect(fake.conversation.disconnect).toHaveBeenCalledOnce();
        expect(call.phase).toBe("idle");
        expect(call.ended).toBe("You hung up.");
        expect(call.lines).toEqual([{ who: "persona", text: "Bye", live: false }]);
        expect(call.session).toBe("s1");
        expect(liveCall.session).toBeNull();
        call.dismiss();
        expect(call.lines).toEqual([]);
        expect(call.ended).toBeNull();
        expect(call.session).toBeNull();
    });

    it("says why it ended when Nuance ends it", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.connected();
        fake.change({ type: "session-ended", reason: "ended", endReason: "end_call" });
        fake.change({ type: "state-changed", state: "disconnected" });
        expect(call.phase).toBe("idle");
        expect(call.ended).toBe("The persona ended the call.");
    });

    it("says why it couldn't start, once", async () => {
        const { call, fake } = setup();
        const started = call.start("s1");
        fake.change({ type: "session-ended", reason: "refused", error: new MinterError("The minter has no key.") });
        fake.fail(new MinterError("The minter has no key."));
        await started;
        expect(call.phase).toBe("idle");
        expect(call.failure).toBe("The minter has no key.");
        expect(call.ended).toBeNull();
    });

    it("says why it couldn't start when the SDK said it failed first", async () => {
        const { call, fake } = setup();
        const started = call.start("s1");
        fake.change({ type: "state-changed", state: "failed" });
        expect(call.phase).toBe("idle");
        fake.fail(new MediaAccessError(Object.assign(new Error("denied"), { name: "NotAllowedError" }), "microphone"));
        await started;
        expect(call.failure).toMatch(/microphone/);
    });

    it("leaves a newer call alone when an older start fails late", async () => {
        const { call, fake, create } = setup();
        const first = call.start("s1");
        fake.change({ type: "state-changed", state: "failed" });
        const second = fakeConversation();
        create.mockImplementationOnce(() => /** @type {any} */ (second.conversation));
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
        expect(fake.conversation.user.muteAudio).not.toHaveBeenCalled();
        fake.live();
        await call.toggleMute();
        expect(call.muted).toBe(true);
        await call.toggleMute();
        expect(call.muted).toBe(false);
    });

    it("notes what is worth knowing while it runs", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        fake.change({ type: "state-changed", state: "queued" });
        expect(call.note).toMatch(/busy/);
        fake.connected();
        expect(call.note).toBeNull();
        fake.change({ type: "mic-silent-changed", silent: true });
        expect(call.note).toMatch(/microphone/);
        fake.change({ type: "network-changed", quality: "good" });
        expect(call.note).toBeNull();
        fake.change({ type: "speaking-changed", participant: "avatar", isSpeaking: true });
        expect(call.personaSpeaking).toBe(true);
        fake.change({ type: "time-remaining", secondsRemaining: 300 });
        expect(call.secondsLeft).toBe(300);
    });

    it("hands what the persona passes on to its own session, until it hangs up", async () => {
        const { call, fake, sessions } = setup();
        void call.start("s1");
        call.looking("s2");
        fake.live();
        fake.event({ type: "session.input_transcript.done", transcript: "Build a clock.", event_id: "e1" });
        fake.event({ type: "session.delegation.created", delegation: { id: "del_1", type: "delegation", target: "client" } });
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
        expect(call.lines.at(-1)).toEqual({ who: "note", kind: "thinking", text: STEPPED_AWAY, live: false });
    });

    it("starts one call at a time, and a new one from a clean slate", async () => {
        const { call, fake, create } = setup();
        void call.start("s1");
        void call.start("s2");
        expect(create).toHaveBeenCalledOnce();
        expect(call.session).toBe("s1");
        fake.connected();
        fake.event({ type: "session.output_transcript.delta", delta: "Old." });
        await call.hangUp();
        void call.start("s2");
        expect(create).toHaveBeenCalledTimes(2);
        expect(call.lines).toEqual([]);
        expect(call.ended).toBeNull();
        expect(call.session).toBe("s2");
    });
});

describe("a call on hold", () => {
    it("holds while the person looks at another session, and goes on when they're back", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        call.looking("s1");
        fake.live();
        const greeted = fake.appends().length;
        call.looking("s2");
        await settle();
        expect(call.held).toBe(true);
        expect(call.muted).toBe(true);
        expect(fake.appends().slice(greeted)).toEqual([["thinking", null, STEPPED_AWAY]]);
        call.looking("s1");
        await settle();
        expect(call.held).toBe(false);
        expect(call.muted).toBe(false);
        expect(fake.appends().slice(greeted)).toEqual([
            ["thinking", null, STEPPED_AWAY],
            ["thinking", null, BACK],
        ]);
    });

    it("leaves a microphone the person muted muted", async () => {
        const { call, fake } = setup();
        void call.start("s1");
        call.looking("s1");
        fake.live();
        await call.toggleMute();
        call.looking("s2");
        await settle();
        call.looking("s1");
        await settle();
        expect(fake.conversation.user.muteAudio).toHaveBeenCalledOnce();
        expect(fake.conversation.user.unmuteAudio).not.toHaveBeenCalled();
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
        call.looking("s1");
        await settle();
        fake.live();
        const greeted = fake.appends().length;
        call.looking("s2");
        await settle();
        await call.move("s2");
        expect(call.session).toBe("s2");
        expect(liveCall.session).toBe("s2");
        expect(call.held).toBe(false);
        expect(call.muted).toBe(false);
        await give("s2", { fresh: true, text: "New." });
        expect(fake.appends().slice(greeted)).toEqual([
            ["thinking", null, STEPPED_AWAY],
            ["thinking", null, MOVED("Second")],
            ["thinking", null, "New."],
            ["instructions", null, RECAP_FRESH],
        ]);
    });

    it("names the session a late answer comes from, once the call has moved", async () => {
        const { call, fake, sessions } = setup();
        void call.start("s1");
        call.looking("s1");
        fake.live();
        fake.event({ type: "session.input_transcript.done", transcript: "A clock.", event_id: "e1" });
        fake.event({ type: "session.delegation.created", delegation: { id: "del_1", type: "delegation", target: "client" } });
        await settle();
        sessions.s1.tell({ type: "started", prompt: sessions.s1.say.mock.calls[0][0] });
        call.looking("s2");
        await call.move("s2");
        sessions.s1.tell({ type: "ended", status: "completed", reply: "The clock is ready.", error: null });
        expect(fake.appends()).toContainEqual(["commentary", "del_1", 'In the session "Clock app": The builder says: The clock is ready.']);
    });

    it("ends after a while on hold, once nothing is pending", async () => {
        vi.useFakeTimers();
        const { call, fake, sessions } = setup();
        void call.start("s1");
        call.looking("s1");
        fake.live();
        fake.event({ type: "session.delegation.created", delegation: { id: "del_1", type: "delegation", target: "client" } });
        await settle();
        sessions.s1.tell({ type: "started", prompt: sessions.s1.say.mock.calls[0][0] });
        call.looking("s2");
        await settle();
        // a hand-off still open: the call waits for its answer
        vi.advanceTimersByTime(HOLD_MS + HOLD_CHECK_MS);
        expect(fake.conversation.disconnect).not.toHaveBeenCalled();
        sessions.s1.tell({ type: "ended", status: "completed", reply: "Done.", error: null });
        vi.advanceTimersByTime(HOLD_CHECK_MS);
        await settle();
        expect(fake.conversation.disconnect).toHaveBeenCalledOnce();
        expect(call.ended).toMatch(/on hold/);
    });
});

describe("a call's opening", () => {
    /** The greeting the persona was asked for. @param {ReturnType<typeof fakeConversation>} fake */
    const greeting = (fake) =>
        fake.conversation.sendInterfaceEvent.mock.calls.map(([e]) => e).find((e) => e.type === "response.create")?.response.instructions;

    it("opens with the recap when it has come in time", async () => {
        const { call, fake, brief } = setup({ recaps: { s1: RECAP } });
        void call.start("s1");
        expect(brief).toHaveBeenCalledWith("s1");
        await settle();
        fake.live();
        expect(fake.appends()).toEqual([["thinking", null, RECAP.text]]);
        expect(greeting(fake)).toBe(GREETINGS.recap);
    });

    it("asks what to build, in a new session", async () => {
        const { call, fake } = setup({ recaps: { s1: { fresh: true, text: "New." } } });
        void call.start("s1");
        await settle();
        fake.live();
        expect(greeting(fake)).toBe(GREETINGS.fresh);
    });

    it("says it's catching up, and tells the recap when it comes", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        fake.live();
        expect(fake.appends()).toEqual([["thinking", null, RECAP_COMING]]);
        expect(greeting(fake)).toBe(GREETINGS.catchingUp);
        await give("s1", RECAP);
        expect(fake.appends()).toEqual([
            ["thinking", null, RECAP_COMING],
            ["thinking", null, RECAP.text],
            ["instructions", null, RECAP_READY],
        ]);
    });

    it("doesn't interrupt a person who has started talking with it", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        fake.live();
        fake.event({ type: "session.input_transcript.done", transcript: "Make it blue.", event_id: "e1" });
        await give("s1", RECAP);
        expect(fake.appends().at(-1)).toEqual(["thinking", null, RECAP.text]);
    });

    it("says it couldn't catch up when the recap fails", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        fake.live();
        await give("s1", null);
        expect(fake.appends().at(-1)).toEqual(["instructions", null, RECAP_MISSING]);
    });

    it("drops a recap that comes after the call moved on", async () => {
        const { call, fake, give } = setup();
        void call.start("s1");
        call.looking("s1");
        fake.live();
        call.looking("s2");
        await settle();
        await call.move("s2");
        await give("s1", RECAP);
        expect(fake.appends().map(([, , content]) => content)).not.toContain(RECAP.text);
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
        fake.event({ type: "session.input_transcript.done", transcript: "Hello.", event_id: "e1" });
        fake.event({ type: "session.output_transcript.delta", delta: "Hi!" });
        await call.hangUp();
        await settle();
        expect(sessions.s1.recordCall).toHaveBeenCalledOnce();
        const record = sessions.s1.recordCall.mock.calls[0][0];
        expect(record).toMatchObject({ id: expect.stringMatching(/^call-/), ended: "You hung up." });
        expect(said(record)).toEqual(["you: Hello.", "persona: Hi!"]);
        expect(record.lines[0]).toEqual({ who: "note", kind: "thinking", text: RECAP.text });
    });

    it("isn't kept when nothing was said", async () => {
        const { call, fake, sessions } = setup();
        const started = call.start("s1");
        fake.fail(new MinterError("The minter has no key."));
        await started;
        await settle();
        expect(sessions.s1.recordCall).not.toHaveBeenCalled();
    });

    it("is kept in each session a moved call was in, its part there", async () => {
        const { call, fake, sessions } = setup({ recaps: { s1: RECAP, s2: RECAP } });
        void call.start("s1");
        await settle();
        fake.live();
        fake.event({ type: "session.input_transcript.done", transcript: "A clock.", event_id: "e1" });
        call.looking("s2");
        await call.move("s2");
        await settle();
        fake.event({ type: "session.input_transcript.done", transcript: "Now a timer.", event_id: "e2" });
        await call.hangUp();
        await settle();
        const first = sessions.s1.recordCall.mock.calls[0][0];
        const second = sessions.s2.recordCall.mock.calls[0][0];
        expect(first).toMatchObject({ ended: null, movedTo: "s2" });
        expect(said(first)).toEqual(["you: A clock."]);
        expect(second).toMatchObject({ id: first.id, ended: "You hung up.", movedFrom: "s1" });
        expect(said(second)).toEqual(["you: Now a timer."]);
    });

    it("follows its session from the start", async () => {
        const { call, sessions } = setup();
        void call.start("s1");
        await settle();
        expect(sessions.s1.watchers.size).toBe(1);
    });
});

describe("words for the person", () => {
    it("say why a start failed", () => {
        expect(startFailure(new LegalRequiredError())).toMatch(/developer agreement/);
        expect(startFailure(new MediaAccessError(new Error("x"), "microphone"))).toMatch(/microphone/);
        expect(startFailure(new JoinTimeoutError("media"))).toMatch(/got as far as media/);
        expect(startFailure(new ApiError(429, "spent", { code: "credits_spent" }))).toBeTypeOf("string");
        expect(startFailure(new Error("odd"))).toMatch(/odd/);
    });

    it("say why a call ended", () => {
        expect(endText({ type: "session-ended", reason: "policy-violation", message: "Nuance's words." })).toBe("Nuance's words.");
        expect(endText({ type: "session-ended", reason: "time-limit" })).toBe("The call reached its time limit.");
        expect(endText({ type: "session-ended", reason: "refused", message: "no room" })).toBe("The call couldn't start: no room");
        expect(endText({ type: "session-ended", reason: "ended", endReason: "close_requested" })).toBe("You hung up.");
        expect(endText({ type: "session-ended", reason: "ended", endReason: "something-new" })).toBe("The call ended.");
    });
});

import { ApiError, JoinTimeoutError, LegalRequiredError, MediaAccessError } from "@nuancelabs/js-sdk";
import { describe, expect, it, vi } from "vitest";
import { MinterError } from "./minter-client.js";
import { liveCall } from "./persona-bridge.js";
import { GREETING, PersonaCall, endText, startFailure } from "./persona-call.svelte.js";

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
        sendInterfaceEvent: vi.fn(async () => {}),
        avatar: { videoTrack: video, audioTrack: audio },
        user: {
            muteAudio: vi.fn(async () => { muted = true; }),
            unmuteAudio: vi.fn(async () => { muted = false; }),
            get isMuted() { return muted; },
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
        /** @param {unknown} error */
        fail(error) {
            connecting.reject(error);
        },
    };
}

function setup() {
    const fake = fakeConversation();
    const token = vi.fn(async () => "st_1");
    const create = vi.fn((/** @type {any} */ options) => ((fake.conversation.options = options), /** @type {any} */ (fake.conversation)));
    const call = new PersonaCall({ create, token });
    return { call, fake, create, token };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a call", () => {
    it("starts with the minter's token and no camera", async () => {
        const { call, fake, create, token } = setup();
        const started = call.start();
        expect(call.phase).toBe("connecting");
        expect(create).toHaveBeenCalledOnce();
        expect(fake.conversation.options.mediaDevices).toEqual({ cameraEnabled: false });
        expect(fake.conversation.options.token).toBe(token);
        fake.connected();
        await started;
        expect(call.active).toBe(true);
    });

    it("asks the persona to open once it is in view", async () => {
        const { call, fake } = setup();
        void call.start();
        fake.change({ type: "avatar-preparing" });
        expect(call.phase).toBe("preparing");
        fake.connected();
        fake.change({ type: "avatar-ready" });
        fake.change({ type: "avatar-presented" });
        expect(call.phase).toBe("live");
        expect(fake.conversation.sendInterfaceEvent).toHaveBeenCalledWith({ type: "response.create", response: { instructions: GREETING } });
    });

    it("plays the persona in the screen attached, before or after its tracks come", async () => {
        const { call, fake } = setup();
        const screen = /** @type {any} */ ({ video: { id: "v" }, audio: { id: "a" } });
        void call.start();
        fake.connected();
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).not.toHaveBeenCalled();
        const detach = call.attach(screen);
        expect(fake.video.attach).toHaveBeenCalledWith(screen.video);
        expect(fake.audio.attach).toHaveBeenCalledWith(screen.audio);
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).toHaveBeenCalledTimes(2);
        detach();
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).toHaveBeenCalledTimes(2);
    });

    it("keeps the transcript", async () => {
        const { call, fake } = setup();
        void call.start();
        fake.event({ type: "session.input_transcript.done", transcript: "Hello.", event_id: "e1" });
        fake.event({ type: "session.output_transcript.delta", delta: "Hi there." });
        expect(call.lines.map((line) => line.text)).toEqual(["Hello.", "Hi there."]);
    });

    it("hangs up, keeping the transcript until dismissed", async () => {
        const { call, fake } = setup();
        void call.start();
        fake.connected();
        fake.event({ type: "session.output_transcript.delta", delta: "Bye" });
        await call.hangUp();
        expect(fake.conversation.disconnect).toHaveBeenCalledOnce();
        expect(call.phase).toBe("idle");
        expect(call.ended).toBe("You hung up.");
        expect(call.lines).toEqual([{ who: "persona", text: "Bye", live: false }]);
        call.dismiss();
        expect(call.lines).toEqual([]);
        expect(call.ended).toBeNull();
    });

    it("says why it ended when Nuance ends it", async () => {
        const { call, fake } = setup();
        void call.start();
        fake.connected();
        fake.change({ type: "session-ended", reason: "ended", endReason: "end_call" });
        fake.change({ type: "state-changed", state: "disconnected" });
        expect(call.phase).toBe("idle");
        expect(call.ended).toBe("The persona ended the call.");
    });

    it("says why it couldn't start, once", async () => {
        const { call, fake } = setup();
        const started = call.start();
        fake.change({ type: "session-ended", reason: "refused", error: new MinterError("The minter has no key.") });
        fake.fail(new MinterError("The minter has no key."));
        await started;
        expect(call.phase).toBe("idle");
        expect(call.failure).toBe("The minter has no key.");
        expect(call.ended).toBeNull();
    });

    it("says why it couldn't start when the SDK said it failed first", async () => {
        const { call, fake } = setup();
        const started = call.start();
        fake.change({ type: "state-changed", state: "failed" });
        expect(call.phase).toBe("idle");
        fake.fail(new MediaAccessError(Object.assign(new Error("denied"), { name: "NotAllowedError" }), "microphone"));
        await started;
        expect(call.failure).toMatch(/microphone/);
    });

    it("leaves a newer call alone when an older start fails late", async () => {
        const { call, fake, create } = setup();
        const first = call.start();
        fake.change({ type: "state-changed", state: "failed" });
        const second = fakeConversation();
        create.mockImplementationOnce(() => /** @type {any} */ (second.conversation));
        void call.start();
        fake.fail(new Error("the first call's"));
        await first;
        expect(call.failure).toBeNull();
        expect(call.phase).toBe("connecting");
    });

    it("mutes and unmutes the microphone while live", async () => {
        const { call, fake } = setup();
        void call.start();
        await call.toggleMute();
        expect(fake.conversation.user.muteAudio).not.toHaveBeenCalled();
        fake.connected();
        fake.change({ type: "avatar-presented" });
        await call.toggleMute();
        expect(call.muted).toBe(true);
        await call.toggleMute();
        expect(call.muted).toBe(false);
    });

    it("notes what is worth knowing while it runs", async () => {
        const { call, fake } = setup();
        void call.start();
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

    it("hands what the persona passes on to the session being looked at, until it hangs up", async () => {
        const fake = fakeConversation();
        const watchers = new Set();
        const session = {
            name: "s1",
            say: vi.fn(async () => {}),
            watchTurns: (/** @type {any} */ fn) => (watchers.add(fn), () => watchers.delete(fn)),
        };
        const call = new PersonaCall({ create: () => /** @type {any} */ (fake.conversation), token: async () => "st_1", session: async () => session });
        void call.start();
        fake.connected();
        fake.event({ type: "session.input_transcript.done", transcript: "Build a clock.", event_id: "e1" });
        fake.event({ type: "session.delegation.created", delegation: { id: "del_1", type: "delegation", target: "client" } });
        await flush();
        expect(session.say).toHaveBeenCalledWith("[via: voice call]\nPerson: Build a clock.");
        expect(watchers.size).toBe(1);
        expect(liveCall.bridge).not.toBeNull();
        await call.hangUp();
        expect(watchers.size).toBe(0);
        expect(liveCall.bridge).toBeNull();
    });

    it("starts one call at a time, and a new one from a clean slate", async () => {
        const { call, fake, create } = setup();
        void call.start();
        void call.start();
        expect(create).toHaveBeenCalledOnce();
        fake.connected();
        fake.event({ type: "session.output_transcript.delta", delta: "Old." });
        await call.hangUp();
        void call.start();
        expect(create).toHaveBeenCalledTimes(2);
        expect(call.lines).toEqual([]);
        expect(call.ended).toBeNull();
        await flush();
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

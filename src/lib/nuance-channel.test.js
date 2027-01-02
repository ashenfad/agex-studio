import { ApiError, JoinTimeoutError, LegalRequiredError, MediaAccessError } from "@nuancelabs/js-sdk";
import { describe, expect, it, vi } from "vitest";
import { MinterError } from "./minter-client.js";
import { endText, fromChange, fromNuance, nuanceChannel, startFailure } from "./nuance-channel.js";
import { appendOf } from "./live-protocol.js";

/** A stand-in for the SDK's conversation, its handlers played by the test. */
function fakeConversation() {
    /** @type {((event: any) => void)[]} */
    const changes = [];
    /** @type {((event: any) => void)[]} */
    const events = [];
    let muted = false;
    const video = { attach: vi.fn(), detach: vi.fn(), isEnabled: true };
    const audio = { attach: vi.fn(), detach: vi.fn(), isEnabled: true };
    const conversation = {
        state: "idle",
        options: /** @type {any} */ (null),
        onChange: (/** @type {any} */ fn) => (changes.push(fn), () => changes.splice(changes.indexOf(fn), 1)),
        onInterfaceEvent: (/** @type {any} */ fn) => (events.push(fn), () => events.splice(events.indexOf(fn), 1)),
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {}),
        sendInterfaceEvent: vi.fn(async (/** @type {any} */ _event) => {}),
        avatar: { videoTrack: video, audioTrack: audio },
        user: {
            muteAudio: vi.fn(async () => void (muted = true)),
            unmuteAudio: vi.fn(async () => void (muted = false)),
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
            for (const fn of [...changes]) fn(event);
        },
        /** @param {any} event */
        event(event) {
            for (const fn of [...events]) fn(event);
        },
    };
}

function channelOn() {
    const fake = fakeConversation();
    const token = vi.fn(async () => "st_1");
    const channel = nuanceChannel({ token, create: (options) => ((fake.conversation.options = options), /** @type {any} */ (fake.conversation)) });
    return { fake, token, channel };
}

describe("a Nuance Live channel", () => {
    it("starts a conversation on the minter's token, with no camera", async () => {
        const { fake, token, channel } = channelOn();
        expect(fake.conversation.options).toEqual({ token, mediaDevices: { cameraEnabled: false } });
        expect(channel.hasFace).toBe(true);
        await channel.connect();
        expect(fake.conversation.connect).toHaveBeenCalledOnce();
        await channel.disconnect();
        expect(fake.conversation.disconnect).toHaveBeenCalledOnce();
    });

    it("tells its listeners Nuance's events in the channel's terms, until they stop", () => {
        const { fake, channel } = channelOn();
        /** @type {any[]} */
        const heard = [];
        const stop = channel.listen((event) => heard.push(event));
        fake.change({ type: "state-changed", state: "connected" });
        fake.change({ type: "avatar-presented" });
        fake.event({ type: "session.input_transcript.done", transcript: "Hi.", event_id: "e1" });
        fake.event({ type: "session.started" });
        stop();
        fake.change({ type: "avatar-preparing" });
        expect(heard).toEqual([{ type: "connected" }, { type: "ready" }, { type: "you-done", text: "Hi.", id: "e1" }]);
    });

    it("sends the studio's notes as appends, and asks the persona to speak", async () => {
        const { fake, channel } = channelOn();
        await channel.note("answer", "Done.", "del_1");
        await channel.note("settled", "", "del_2");
        await channel.respond("Greet the person.");
        expect(fake.conversation.sendInterfaceEvent.mock.calls.map(([e]) => e)).toEqual([
            { type: "session.commentary.append", delegation_id: "del_1", content: "Done." },
            { type: "session.thinking.append", delegation_id: "del_2", content: "" },
            { type: "response.create", response: { instructions: "Greet the person." } },
        ]);
    });

    it("mutes and unmutes the microphone, saying how it is", async () => {
        const { channel } = channelOn();
        expect(await channel.setMuted(true)).toBe(true);
        expect(await channel.setMuted(false)).toBe(false);
    });

    it("plays the persona in what it's shown, once connected and when its tracks change", () => {
        const { fake, channel } = channelOn();
        const video = /** @type {any} */ ({ id: "v" });
        const audio = /** @type {any} */ ({ id: "a" });
        channel.show({ video, audio });
        expect(fake.video.attach).not.toHaveBeenCalled();
        fake.change({ type: "state-changed", state: "connected" });
        expect(fake.video.attach).toHaveBeenCalledWith(video);
        expect(fake.audio.attach).toHaveBeenCalledWith(audio);
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).toHaveBeenCalledTimes(2);
        // the face's pane went: the voice alone plays on
        channel.show({ video: null, audio });
        fake.change({ type: "tracks-changed" });
        expect(fake.video.attach).toHaveBeenCalledTimes(2);
        expect(fake.audio.attach).toHaveBeenCalledTimes(4);
    });
});

describe("Nuance's terms", () => {
    it("map each note to its append", () => {
        expect(appendOf("context", "a")).toEqual({ type: "session.thinking.append", delegation_id: null, content: "a" });
        expect(appendOf("progress", "b", "del_1")).toEqual({ type: "session.thinking.append", delegation_id: "del_1", content: "b" });
        expect(appendOf("answer", "c", "del_1")).toEqual({ type: "session.commentary.append", delegation_id: "del_1", content: "c" });
        expect(appendOf("tell", "d")).toEqual({ type: "session.commentary.append", delegation_id: null, content: "d" });
        expect(appendOf("instruct", "e")).toEqual({ type: "session.instructions.append", delegation_id: null, content: "e" });
    });

    it("map Nuance's words and hand-offs to the channel's", () => {
        expect(fromNuance({ type: "session.input_transcript.delta", delta: "Make" })).toEqual({ type: "you", delta: "Make" });
        expect(fromNuance({ type: "session.input_transcript.done", transcript: "Make it.", event_id: "e2", replaces_event_id: "e1" })).toEqual({
            type: "you-done",
            text: "Make it.",
            id: "e2",
            replaces: "e1",
        });
        expect(fromNuance({ type: "session.output_transcript.delta", delta: "Sure" })).toEqual({ type: "persona", delta: "Sure" });
        expect(fromNuance({ type: "session.output_audio.done", reason: "interrupted" })).toEqual({ type: "persona-done", cut: true });
        expect(fromNuance({ type: "session.output_audio.done", reason: "revised" })).toEqual({ type: "persona-done", cut: true });
        expect(fromNuance({ type: "session.output_audio.done", reason: "completed" })).toEqual({ type: "persona-done", cut: false });
        expect(fromNuance({ type: "session.delegation.created", delegation: { id: "del_1", target: "client" } })).toEqual({ type: "hand-off", id: "del_1" });
        // a hand-off to Nuance's own backend isn't the studio's to answer
        expect(fromNuance({ type: "session.delegation.created", delegation: { id: "del_2", target: "responses" } })).toBeNull();
        expect(fromNuance({ type: "session.started" })).toBeNull();
    });

    it("map the SDK's changes to the channel's", () => {
        /** @param {any} event */
        const change = (event) => fromChange(event);
        expect(change({ type: "state-changed", state: "queued" })).toEqual({ type: "queued" });
        expect(change({ type: "state-changed", state: "failed" })).toEqual({ type: "closed" });
        expect(change({ type: "state-changed", state: "disconnected" })).toEqual({ type: "closed" });
        expect(change({ type: "avatar-preparing" })).toEqual({ type: "preparing" });
        expect(change({ type: "speaking-changed", participant: "avatar", isSpeaking: true })).toEqual({ type: "speaking", who: "persona", speaking: true });
        expect(change({ type: "speaking-changed", participant: "user", isSpeaking: false })).toEqual({ type: "speaking", who: "you", speaking: false });
        expect(change({ type: "time-remaining", secondsRemaining: 300 })).toEqual({ type: "time-left", seconds: 300 });
        expect(change({ type: "join-slow" })).toEqual({ type: "slow" });
        expect(change({ type: "mic-silent-changed", silent: true })).toEqual({ type: "mic-silent", silent: true });
        expect(change({ type: "network-changed", quality: "poor" })).toEqual({ type: "network", quality: "poor" });
        expect(change({ type: "session-ended", reason: "ended", endReason: "end_call" })).toEqual({ type: "ended", why: "The persona ended the call." });
        expect(change({ type: "tracks-changed" })).toBeNull();
    });
});

describe("words for the person", () => {
    it("say why a start failed", () => {
        expect(startFailure(new MinterError("The minter has no key."))).toBe("The minter has no key.");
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

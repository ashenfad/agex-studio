/**
 * Nuance Live as a call channel (`calls.js`): a voice and a face in a
 * LiveKit room, through `@nuancelabs/js-sdk`.
 *
 * Each call asks the minter (`minter-client.js`) for a session token,
 * through the SDK, which asks again on each retry after a start Nuance
 * turned away. The SDK opens the microphone (never the camera: the
 * builder setup keeps the persona from using it), and plays the persona
 * in the elements it is shown, once it is connected and again whenever
 * its tracks change.
 *
 * Nuance's events become the channel's. The studio's notes become
 * Nuance's appends: context and progress are `thinking`, an answer and
 * something to tell are `commentary`, each naming its hand-off where
 * there is one, and something to act on now is `instructions`. A hand-off
 * is a `client` delegation's: one to Nuance's own backend isn't the
 * studio's to answer.
 */

import {
    ActiveSessionError,
    ApiError,
    JoinTimeoutError,
    LegalRequiredError,
    MaintenanceError,
    MediaAccessError,
    PolicyCurfewError,
    WebRTCUnavailableError,
    createNuanceConversation,
} from "@nuancelabs/js-sdk";
import { errorText } from "./errors.js";
import { MinterError, mintToken } from "./minter-client.js";

/**
 * @typedef {import("./calls.js").ChannelEvent} ChannelEvent
 * @typedef {import("./calls.js").NoteKind} NoteKind
 * @typedef {import("@nuancelabs/js-sdk").Conversation} Conversation
 * @typedef {import("@nuancelabs/js-sdk").ConversationEvent} ConversationEvent
 * @typedef {import("@nuancelabs/js-sdk").CreateNuanceConversationOptions} CreateOptions
 */

/**
 * Why a call couldn't start, in words for the person.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function startFailure(error) {
    if (error instanceof MinterError) return error.message;
    if (error instanceof LegalRequiredError) {
        return "Nuance needs the account that made the key to accept its developer agreement and acceptable use policy, on its platform.";
    }
    if (error instanceof PolicyCurfewError || error instanceof MaintenanceError) return error.message;
    if (error instanceof MediaAccessError) {
        if (error.reason === "permission-denied") return "The browser didn't allow the microphone: allow it for this site and call again.";
        if (error.reason === "device-not-found") return "No microphone found.";
        if (error.reason === "device-in-use") return "The microphone is in use by another app.";
        return "The microphone couldn't be opened.";
    }
    if (error instanceof ActiveSessionError) return "Your Nuance account already has as many calls running as its plan allows: end one first.";
    if (error instanceof WebRTCUnavailableError) return "This browser can't make calls: its WebRTC is off, by a setting, a policy or an extension.";
    if (error instanceof JoinTimeoutError) {
        return `The call didn't connect within a minute (it got as far as ${error.stage}). A VPN or a privacy extension can block calls.`;
    }
    if (error instanceof ApiError) {
        if (error.code === "credits_spent") return "Today's Nuance credits are spent.";
        if (error.code === "capacity_unavailable" || error.code === "busy") {
            return `Nuance has no room for a call right now${error.retryAfterSeconds ? `: try again in ${error.retryAfterSeconds}s` : ""}.`;
        }
        if (error.code === "start_limit") return "Your Nuance account has started as many calls this hour as its plan allows.";
        return `Nuance refused the call (${error.status}${error.code ? `, ${error.code}` : ""}): ${error.message}`;
    }
    return errorText(error);
}

/**
 * Why a call ended, in words for the person.
 *
 * @param {Extract<ConversationEvent, { type: "session-ended" }>} event
 * @returns {string}
 */
export function endText(event) {
    // a policy end and an age check come with words Nuance wants shown as they are
    if ((event.reason === "policy-violation" || event.reason === "age-check") && event.message) return event.message;
    if (event.reason === "time-limit" || event.endReason === "expired") return "The call reached its time limit.";
    if (event.reason === "refused") {
        const why = event.message ?? (event.error ? startFailure(event.error) : null);
        return `The call couldn't start${why ? `: ${why}` : "."}`;
    }
    if (event.reason === "connection-lost" || event.endReason === "connection_lost") return "The connection was lost.";
    if (event.endReason === "end_call") return "The persona ended the call.";
    if (event.endReason === "close_requested") return "You hung up.";
    if (event.endReason === "error") return "The call ended on Nuance's side.";
    return "The call ended.";
}

/** Each note's append. @type {Record<NoteKind, "thinking" | "commentary" | "instructions">} */
const APPENDS = { context: "thinking", progress: "thinking", answer: "commentary", tell: "commentary", instruct: "instructions" };

/**
 * The Nuance Live event a note is sent as.
 *
 * @param {NoteKind} kind
 * @param {string} text
 * @param {string | null} [handOff]  the delegation it reports on
 */
export function appendOf(kind, text, handOff = null) {
    return { type: `session.${APPENDS[kind]}.append`, delegation_id: handOff, content: text };
}

/**
 * A Nuance Live event as the channel's, or null for one the studio
 * doesn't use.
 *
 * @param {Record<string, unknown>} event
 * @returns {ChannelEvent | null}
 */
export function fromNuance(event) {
    switch (event.type) {
        case "session.input_transcript.delta":
            return { type: "you", delta: String(event.delta ?? "") };
        case "session.input_transcript.done":
            return {
                type: "you-done",
                text: String(event.transcript ?? ""),
                ...(typeof event.event_id === "string" && { id: event.event_id }),
                ...(typeof event.replaces_event_id === "string" && { replaces: event.replaces_event_id }),
            };
        case "session.output_transcript.delta":
            return { type: "persona", delta: String(event.delta ?? "") };
        case "session.output_audio.done":
            return { type: "persona-done", cut: event.reason === "interrupted" || event.reason === "revised" };
        case "session.delegation.created": {
            const delegation = /** @type {{ id?: unknown, target?: unknown } | undefined} */ (event.delegation);
            return delegation?.target === "client" && typeof delegation.id === "string" ? { type: "hand-off", id: delegation.id } : null;
        }
        default:
            return null;
    }
}

/**
 * An SDK change as the channel's, or null.
 *
 * @param {ConversationEvent} event
 * @returns {ChannelEvent | null}
 */
export function fromChange(event) {
    switch (event.type) {
        case "state-changed":
            if (event.state === "connected") return { type: "connected" };
            if (event.state === "queued") return { type: "queued" };
            if (event.state === "disconnected" || event.state === "failed") return { type: "closed" };
            return null;
        case "avatar-preparing":
            return { type: "preparing" };
        case "avatar-presented":
            return { type: "ready" };
        case "speaking-changed":
            return { type: "speaking", who: event.participant === "avatar" ? "persona" : "you", speaking: event.isSpeaking };
        case "time-remaining":
            return { type: "time-left", seconds: event.secondsRemaining };
        case "join-slow":
            return { type: "slow" };
        case "mic-silent-changed":
            return { type: "mic-silent", silent: event.silent };
        case "network-changed":
            return { type: "network", quality: event.quality };
        case "session-ended":
            return { type: "ended", why: endText(event) };
        default:
            return null;
    }
}

/**
 * A call on Nuance Live.
 *
 * @param {object} deps
 * @param {() => Promise<string>} deps.token  a session token for the call
 * @param {(options: CreateOptions) => Conversation} [deps.create]
 * @returns {import("./calls.js").Channel}
 */
export function nuanceChannel({ token, create = createNuanceConversation }) {
    const conversation = create({ token, mediaDevices: { cameraEnabled: false } });
    /** @type {{ video: HTMLVideoElement | null, audio: HTMLAudioElement | null }} */
    let media = { video: null, audio: null };
    const play = () => {
        if (conversation.state !== "connected") return;
        if (media.video !== null) conversation.avatar.videoTrack?.attach(media.video);
        if (media.audio !== null) conversation.avatar.audioTrack?.attach(media.audio);
    };
    // the persona plays once connected, and again when its tracks change
    conversation.onChange((event) => {
        if (event.type === "tracks-changed" || (event.type === "state-changed" && event.state === "connected")) play();
    });
    return {
        hasFace: true,
        listen(handler) {
            const offChange = conversation.onChange((event) => {
                const out = fromChange(event);
                if (out !== null) handler(out);
            });
            const offEvents = conversation.onInterfaceEvent((event) => {
                const out = fromNuance(event);
                if (out !== null) handler(out);
            });
            return () => {
                offChange();
                offEvents();
            };
        },
        connect: () => conversation.connect(),
        disconnect: () => conversation.disconnect(),
        note: (kind, text, handOff = null) => conversation.sendInterfaceEvent(appendOf(kind, text, handOff)),
        respond: (instructions) => conversation.sendInterfaceEvent({ type: "response.create", response: { instructions } }),
        async setMuted(muted) {
            if (muted) await conversation.user.muteAudio();
            else await conversation.user.unmuteAudio();
            return conversation.user.isMuted;
        },
        show(next) {
            media = next;
            play();
        },
        explain: startFailure,
    };
}

/** Nuance Live, its tokens from the minter in the settings, minted for
 *  its setup there. @type {import("./calls.js").CallService} */
export const nuanceService = {
    id: "nuance",
    label: "Nuance Live",
    open: (settings) => nuanceChannel({ token: () => mintToken(settings.minterUrl, fetch, settings.callSetup) }),
};

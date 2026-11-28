/**
 * A call with a live persona (Nuance Live: a voice and a face in a
 * LiveKit room), one at a time for the whole page, in one session: the
 * one it was started in, or moved to. What the persona hands off goes
 * there (`persona-bridge.js`). While the person looks at another session
 * the call holds: their microphone is muted, the persona is told, and it
 * still tells that session's news; back in it, the call goes on. A call
 * left on hold with nothing pending ends.
 *
 * Each call asks the minter (`minter-client.js`) for a session token,
 * through the SDK, which asks again on each retry after a start Nuance
 * turned away. The SDK opens the microphone (never the camera: the
 * builder setup keeps the persona from using it); the persona's video
 * plays in the call's pane, its voice in an element kept while the call
 * runs, wherever the person looks. The persona never speaks first, so
 * once it is in view the call asks it to open.
 *
 * A call starts fast: the session's recap (`call-recap.js`) is made
 * while it connects. If it has come when the persona is in view, the
 * persona opens with it; if not, the persona opens saying it is catching
 * up, told the recap is on its way, and is given it when it comes (asked
 * to tell it, unless the person has started talking). A call moved to
 * another session is given that session's recap the same way.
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
import { PersonaBridge, liveCall } from "./persona-bridge.js";
import { applyEvent, withNote } from "./persona-transcript.js";
import { getSettings } from "./settings.js";

/** What the persona is asked to open with: in a new session; with the
 *  session's recap in hand; or while the recap is still on its way. */
export const GREETINGS = {
    fresh: "Greet the person in one short sentence and ask what they'd like to build.",
    recap: "Greet the person, tell them in a sentence or two where this session stands, from the recap you were given, and ask what they'd like to do next.",
    catchingUp: "Greet the person in one short sentence, and say you're catching up on where this session left off.",
};
/** What the persona is told while the recap is on its way. */
export const RECAP_COMING = "A recap of this session is on its way from the studio: it comes as a note, as the builder's news does.";
/** What it is asked once the recap has come, if the person hasn't spoken meanwhile. */
export const RECAP_READY = "Tell the person in a sentence or two where this session stands, from the recap you were just given, and ask what they'd like to do next.";
/** The same, for a new session (a call moved to one). */
export const RECAP_FRESH = "Tell the person this session is new, and ask what they'd like to build in it.";
/** What it is asked if the recap couldn't be made. */
export const RECAP_MISSING = "The recap couldn't be made: tell the person you couldn't catch up on this session, and ask what they'd like to work on.";

/**
 * @typedef {"idle" | "connecting" | "preparing" | "live" | "ending"} Phase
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

/** What the persona is told when the person leaves the call's session. */
export const STEPPED_AWAY =
    "The person stepped away to another session in the studio: they can hear you, but you can't hear them. Keep anything you say short, and ask nothing until they're back.";
/** What the persona is told when they come back. */
export const BACK = "The person is back on the call.";
/** @param {string} title */
export const MOVED = (title) =>
    `The person moved the call to another session, "${title}": what they ask from now on goes there. A request still open in the session before is told by its name when it's done.`;
/**
 * A call as its session keeps it: what was said and what the persona
 * was told, while the call was in that session. A call moved between
 * sessions is kept in each, its part there, saying where it went or came
 * from.
 *
 * @typedef {object} CallRecord
 * @property {string} id
 * @property {number} startedAt  when the call (or its part in the session) began
 * @property {number} endedAt
 * @property {string | null} ended  why it ended; null for a part that moved on
 * @property {string} [movedTo]  the session it moved to
 * @property {string} [movedFrom]  the session it came from
 * @property {{ who: "you" | "persona" | "note", text: string, kind?: string, cut?: boolean }[]} lines
 */

/**
 * What the call needs of a session: the bridge's needs, and keeping a
 * call (a `ChatSession` has both).
 *
 * @typedef {import("./persona-bridge.js").BridgeSession & { recordCall?: (record: CallRecord) => Promise<void> }} CallSession
 */

/** How long a call may wait on hold, with nothing pending, before it ends. */
export const HOLD_MS = 5 * 60_000;
/** How often a call on hold looks whether it has waited long enough. */
export const HOLD_CHECK_MS = 30_000;

export class PersonaCall {
    /** @type {Phase} */
    phase = $state("idle");
    /** The call's session, by name: where it was started or moved to,
     *  and where its hand-offs go. Kept after the call ends, with its
     *  transcript, until dismissed. @type {string | null} */
    session = $state(null);
    /** The person is looking at another session: the call waits, their
     *  microphone muted. */
    held = $state(false);
    /** @type {import("./persona-transcript.js").Line[]} */
    lines = $state([]);
    /** Why the last call couldn't start, or null. @type {string | null} */
    failure = $state(null);
    /** Why the last call ended, or null while one runs. @type {string | null} */
    ended = $state(null);
    /** Something worth knowing about the call in progress, or null. @type {string | null} */
    note = $state(null);
    personaSpeaking = $state(false);
    youSpeaking = $state(false);
    muted = $state(false);
    /** Seconds left when the call is capped, as last told. @type {number | null} */
    secondsLeft = $state(null);

    /** The call in progress, until it is over. @type {Conversation | null} */
    #conversation = null;
    /** The call started last, over or not: a start that fails after
     *  the SDK has said the call failed is still this call's to report.
     *  @type {Conversation | null} */
    #latest = null;
    /** @type {HTMLVideoElement | null} */
    #video = null;
    /** @type {HTMLAudioElement | null} */
    #audio = null;
    /** The call in progress's bridge to the studio. @type {PersonaBridge | null} */
    #bridge = null;
    /** The session the person is looking at, by name. @type {string | null} */
    #looking = null;
    /** The hold muted the microphone, so coming back unmutes it. */
    #holdMuted = false;
    /** When the hold began. */
    #heldSince = 0;
    /** @type {ReturnType<typeof setInterval> | null} */
    #holdTimer = null;
    /** The recap of the call's session, once it has come.
     *  @type {import("./call-recap.js").Recap | null} */
    #recap = null;
    /** The persona has been asked to open. */
    #greeted = false;
    /** Counts the recaps asked for: one asked before another is stale. */
    #asks = 0;
    /** How many times the person had spoken when the recap was awaited:
     *  one who has spoken since isn't interrupted with it. */
    #heardBefore = 0;
    /** The call's id, for its record. */
    #callId = "";
    /** Where the call's part in its session begins: its first line, and
     *  when, and the session it came from. */
    #partFrom = 0;
    #partAt = 0;
    /** @type {string | undefined} */
    #movedFrom = undefined;
    #create;
    #token;
    #find;
    #brief;

    /**
     * @param {object} [deps]
     * @param {(options: CreateOptions) => Conversation} [deps.create]
     * @param {() => Promise<string>} [deps.token]  a session token for one call
     * @param {(name: string) => Promise<CallSession | null>} [deps.find]  a session open in this page, by name
     * @param {(name: string) => Promise<import("./call-recap.js").Recap | null>} [deps.brief]  a session's recap, by name
     */
    constructor({
        create = createNuanceConversation,
        token = () => mintToken(getSettings().minterUrl),
        // imported when they're needed, so this module loads without the studio's
        find = async (name) => (await import("./studio.svelte.js")).studio.opened(name) ?? null,
        brief = async (name) => {
            const [{ studio }, { recapNow }] = await Promise.all([import("./studio.svelte.js"), import("./call-recap.js")]);
            const session = studio.opened(name);
            return session === undefined ? null : recapNow(session);
        },
    } = {}) {
        this.#create = create;
        this.#token = token;
        this.#find = find;
        this.#brief = brief;
    }

    /** Whether a call is starting, running or ending. */
    get active() {
        return this.phase !== "idle";
    }

    /**
     * Starts a call in session `session`, from a click: browsers play
     * audio only after one.
     *
     * @param {string} session
     */
    async start(session) {
        if (this.active) return;
        this.phase = "connecting";
        this.session = session;
        this.held = false;
        this.lines = [];
        this.failure = null;
        this.ended = null;
        this.note = null;
        this.muted = false;
        this.secondsLeft = null;
        const conversation = this.#create({
            token: this.#token,
            mediaDevices: { cameraEnabled: false },
        });
        this.#conversation = conversation;
        this.#latest = conversation;
        const bridge = new PersonaBridge({
            send: (event) => {
                this.#noted(event);
                return conversation.sendInterfaceEvent(event);
            },
            current: () => (this.session === null ? null : this.#find(this.session)),
            home: () => this.session,
        });
        this.#bridge = bridge;
        liveCall.bridge = bridge;
        liveCall.session = session;
        // the recap is made while the call connects: its token, joining and face take seconds
        this.#recap = null;
        this.#greeted = false;
        void this.#prepare(session, conversation);
        this.#callId = `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        this.#partFrom = 0;
        this.#partAt = Date.now();
        this.#movedFrom = undefined;
        void this.#attend(session, bridge);
        // subscribed before connect(), to see the session's first events
        conversation.onChange((event) => {
            if (this.#conversation === conversation) this.#changed(event);
        });
        conversation.onInterfaceEvent((event) => {
            if (this.#conversation !== conversation) return;
            this.lines = applyEvent(this.lines, event);
            bridge.event(event);
        });
        try {
            await conversation.connect();
        } catch (error) {
            if (this.#latest !== conversation) return;
            this.failure = startFailure(error);
            // the failure says it; an end the SDK reported on the way would say it twice
            this.ended = null;
            this.#over();
        }
    }

    /**
     * Ends the call in progress.
     *
     * @param {string} [why]  what the person is told
     */
    async hangUp(why = "You hung up.") {
        const conversation = this.#conversation;
        if (conversation === null) return;
        this.phase = "ending";
        this.ended = why;
        try {
            await conversation.disconnect();
        } finally {
            if (this.#conversation === conversation) this.#over();
        }
    }

    /** Mutes the microphone, or unmutes it. */
    async toggleMute() {
        const conversation = this.#conversation;
        if (conversation === null || this.phase !== "live") return;
        if (this.muted) await conversation.user.unmuteAudio();
        else await conversation.user.muteAudio();
        this.muted = conversation.user.isMuted;
        // the person's own choice now: coming back from a hold leaves it
        this.#holdMuted = false;
    }

    /**
     * The person is looking at session `name` (null for none): away from
     * the call's session the call holds, and back in it, goes on.
     *
     * @param {string | null} name
     */
    looking(name) {
        this.#looking = name;
        void this.#applyHold();
    }

    /**
     * Moves the call to session `name`: what the person asks from now on
     * goes there, and the persona is told.
     *
     * @param {string} name
     */
    async move(name) {
        const conversation = this.#conversation;
        if (conversation === null || name === this.session) return;
        // the session it leaves keeps the call's part there
        const from = this.session;
        if (from !== null) void this.#keep(from, null, { movedTo: name });
        this.#partFrom = this.lines.length;
        this.#partAt = Date.now();
        this.#movedFrom = from ?? undefined;
        this.session = name;
        liveCall.session = name;
        if (this.#bridge !== null) void this.#attend(name, this.#bridge);
        // a recap of the session before, still on its way, is stale now
        this.#asks += 1;
        this.#recap = null;
        const title = (await this.#find(name))?.title || "a new session";
        if (this.#conversation !== conversation || this.session !== name) return;
        // told it moved, then where the new session stands
        this.#bridge?.context(MOVED(title));
        this.#heardBefore = this.#heard();
        void this.#prepare(name, conversation);
        await this.#applyHold({ tell: false });
    }

    /** The transcript of the last call, cleared away. */
    dismiss() {
        if (this.active) return;
        this.lines = [];
        this.failure = null;
        this.ended = null;
        this.session = null;
    }

    /**
     * Plays the persona's video in `video` until the returned function is
     * called.
     *
     * @param {HTMLVideoElement} video
     * @returns {() => void}
     */
    attachVideo(video) {
        this.#video = video;
        this.#showTracks();
        return () => {
            if (this.#video === video) this.#video = null;
        };
    }

    /**
     * Plays the persona's voice in `audio` until the returned function is
     * called: an element kept while the call runs, wherever the person
     * looks.
     *
     * @param {HTMLAudioElement} audio
     * @returns {() => void}
     */
    attachAudio(audio) {
        this.#audio = audio;
        this.#showTracks();
        return () => {
            if (this.#audio === audio) this.#audio = null;
        };
    }

    #showTracks() {
        const conversation = this.#conversation;
        if (conversation === null || conversation.state !== "connected") return;
        if (this.#video !== null) conversation.avatar.videoTrack?.attach(this.#video);
        if (this.#audio !== null) conversation.avatar.audioTrack?.attach(this.#audio);
    }

    /** What the studio told the persona, kept in the transcript.
     *  @param {Record<string, unknown>} event */
    #noted(event) {
        const kind = /^session\.(thinking|instructions|commentary)\.append$/.exec(String(event.type))?.[1];
        if (kind !== undefined && typeof event.content === "string") {
            this.lines = withNote(this.lines, /** @type {"thinking" | "instructions" | "commentary"} */ (kind), event.content);
        }
    }

    /**
     * Holds the call while the person looks at another session, and goes
     * on when they're back; the persona is told either way, unless `tell`
     * is false (a move says so itself).
     *
     * @param {{ tell?: boolean }} [options]
     */
    async #applyHold({ tell = true } = {}) {
        const conversation = this.#conversation;
        if (conversation === null || this.phase !== "live") return;
        const away = this.#looking !== this.session;
        if (away && !this.held) {
            this.held = true;
            this.#heldSince = Date.now();
            this.#holdTimer ??= setInterval(() => this.#holdTooLong(), HOLD_CHECK_MS);
            if (tell) this.#bridge?.context(STEPPED_AWAY);
            if (!this.muted) {
                this.#holdMuted = true;
                await conversation.user.muteAudio();
                this.muted = conversation.user.isMuted;
            }
        } else if (!away && this.held) {
            this.held = false;
            this.#stopHoldTimer();
            if (tell) this.#bridge?.context(BACK);
            if (this.#holdMuted) {
                this.#holdMuted = false;
                await conversation.user.unmuteAudio();
                this.muted = conversation.user.isMuted;
            }
        }
    }

    /**
     * Has the bridge follow session `name`, the call's: the turns it runs
     * that no hand-off started are told too.
     *
     * @param {string} name
     * @param {PersonaBridge} bridge
     */
    async #attend(name, bridge) {
        const session = await this.#find(name);
        if (session !== null && this.#bridge === bridge && this.session === name) bridge.attend(session);
    }

    /**
     * Keeps the call's part in session `name`: what was said and told
     * since it began there. A part with nothing said is not kept.
     *
     * @param {string} name
     * @param {string | null} ended  why the call ended; null for a part that moved on
     * @param {{ movedTo?: string }} [extra]
     */
    async #keep(name, ended, extra = {}) {
        // a long call's earliest lines are gone from the transcript: its part starts no later than what's left
        const lines = this.lines.slice(Math.min(this.#partFrom, this.lines.length)).map((line) => ({
            who: line.who,
            text: line.text,
            ...(line.kind !== undefined && { kind: line.kind }),
            ...(line.cut && { cut: true }),
        }));
        if (!lines.some((line) => line.who !== "note")) return;
        /** @type {CallRecord} */
        const record = {
            id: this.#callId,
            startedAt: this.#partAt,
            endedAt: Date.now(),
            ended,
            ...extra,
            ...(this.#movedFrom !== undefined && { movedFrom: this.#movedFrom }),
            lines,
        };
        try {
            await (await this.#find(name))?.recordCall?.(record);
        } catch (e) {
            console.warn("couldn't keep the call in its session:", e);
        }
    }

    /** How many times the person has spoken on the call. */
    #heard() {
        return this.lines.filter((line) => line.who === "you").length;
    }

    /**
     * Makes the recap of session `name` for the call `conversation`: told
     * with the greeting if it comes first, else as soon as it comes.
     *
     * @param {string} name
     * @param {Conversation} conversation
     */
    async #prepare(name, conversation) {
        const ask = ++this.#asks;
        const recap = await this.#brief(name).catch(() => null);
        // a call over, or moved since: another recap is its
        if (this.#conversation !== conversation || ask !== this.#asks) return;
        if (!this.#greeted) {
            this.#recap = recap;
            return;
        }
        if (recap === null) {
            this.#bridge?.instruct(RECAP_MISSING);
            return;
        }
        this.#bridge?.context(recap.text);
        // one who has started talking isn't interrupted with it: it's there when it's useful
        if (this.#heard() === this.#heardBefore) this.#bridge?.instruct(recap.fresh ? RECAP_FRESH : RECAP_READY);
    }

    /** Asks the persona to open: with the recap, if it has come, or
     *  saying it is catching up, told the recap is on its way. */
    #greet() {
        const conversation = this.#conversation;
        if (conversation === null || this.#greeted) return;
        this.#greeted = true;
        const recap = this.#recap;
        let greeting = GREETINGS.catchingUp;
        if (recap === null) {
            this.#heardBefore = this.#heard();
            this.#bridge?.context(RECAP_COMING);
        } else {
            this.#bridge?.context(recap.text);
            greeting = recap.fresh ? GREETINGS.fresh : GREETINGS.recap;
        }
        void conversation.sendInterfaceEvent({ type: "response.create", response: { instructions: greeting } }).catch(() => {});
    }

    /** A call on hold long enough, with nothing still to be told, ends. */
    #holdTooLong() {
        if (!this.held || Date.now() - this.#heldSince < HOLD_MS) return;
        if ((this.#bridge?.open.length ?? 0) > 0) return;
        void this.hangUp(`The call ended after ${Math.round(HOLD_MS / 60_000)} minutes on hold.`);
    }

    #stopHoldTimer() {
        if (this.#holdTimer !== null) clearInterval(this.#holdTimer);
        this.#holdTimer = null;
    }

    /** @param {ConversationEvent} event */
    #changed(event) {
        switch (event.type) {
            case "state-changed":
                if (event.state === "queued") this.note = "Nuance is busy: trying again.";
                else if (event.state === "connected") this.note = null;
                else if (event.state === "disconnected" || event.state === "failed") this.#over();
                break;
            case "avatar-preparing":
                this.phase = "preparing";
                break;
            case "tracks-changed":
                this.#showTracks();
                break;
            case "avatar-presented":
                this.phase = "live";
                this.#greet();
                // the person may have looked away while it connected
                void this.#applyHold();
                break;
            case "speaking-changed":
                if (event.participant === "avatar") this.personaSpeaking = event.isSpeaking;
                else this.youSpeaking = event.isSpeaking;
                break;
            case "time-remaining":
                this.secondsLeft = event.secondsRemaining;
                break;
            case "join-slow":
                this.note = "Still connecting: a VPN or a privacy extension can block calls.";
                break;
            case "mic-silent-changed":
                // a muted microphone is silent by choice
                this.note = event.silent && !this.muted ? "Your microphone is on, but no sound from it reaches the call." : null;
                break;
            case "network-changed":
                this.note = event.quality === "good" ? null : event.quality === "poor" ? "The connection is poor." : "The connection dropped.";
                break;
            case "session-ended":
                if (this.ended === null) this.ended = endText(event);
                break;
        }
    }

    /** The call is over, however it ended. */
    #over() {
        this.#conversation = null;
        // hand-offs still open go unanswered: the turns they started go on
        this.#bridge?.close();
        if (liveCall.bridge === this.#bridge) {
            liveCall.bridge = null;
            liveCall.session = null;
        }
        this.#bridge = null;
        this.#stopHoldTimer();
        this.#holdMuted = false;
        this.held = false;
        this.phase = "idle";
        this.note = null;
        this.personaSpeaking = false;
        this.youSpeaking = false;
        this.lines = applyEvent(this.lines, { type: "session.closed" });
        // its session keeps it: a start that failed said nothing, and isn't kept
        if (this.session !== null && this.#callId !== "") void this.#keep(this.session, this.ended ?? this.failure ?? "The call ended.");
        this.#callId = "";
    }
}

/** The page's call. */
export const personaCall = new PersonaCall();

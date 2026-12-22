/**
 * A call with a live persona (a voice, and a face where the service has
 * one), one at a time for the whole page, in one session: the
 * one it was started in, or moved to. What the persona hands off goes
 * there (`persona-bridge.js`). While the person looks at another session
 * the call holds: their microphone is muted, the persona is told, and it
 * still tells that session's news; back in it, the call goes on. A call
 * on hold waits as long as its session has work going on (a hand-off
 * still open, a turn running, a delegate working), so it is there to
 * tell the news; once all has been quiet on hold for a while, it ends.
 *
 * Each call is a channel (`calls.js`) on the service the settings choose
 * (`call-services.js`): this file knows no service's own terms. The
 * persona's face plays in the call's pane, its voice in an element kept
 * while the call runs, wherever the person looks. The persona never
 * speaks first, so once it is ready the call asks it to open.
 *
 * A call starts fast: the session's recap (`call-recap.js`) is made
 * while it connects. If it has come when the persona is in view, the
 * persona opens with it; if not, the persona opens saying it is catching
 * up, told the recap is on its way, and is given it when it comes (asked
 * to tell it, unless the person has started talking). A call moved to
 * another session is given that session's recap the same way.
 *
 * What the call's session's agent asks on screen (a key, sites, a step to
 * confirm) is told to the persona as it opens. With the setting on, the
 * agent's request for sites is answered out loud too: the person's own
 * settled words, while the call's session is in view and not spoken over
 * the persona, judged by `call-asks.js`; Undo takes it back for a while.
 */

import { asks as pageAsks } from "./asks.svelte.js";
import { askNote, revokedNote } from "./call-asks.js";
import { SERVICES } from "./call-services.js";
import { PersonaBridge, REPLY_WAIT, liveCall } from "./persona-bridge.js";
import { applyEvent, withNote } from "./persona-transcript.js";
import { getSettings } from "./settings.js";

/** How long sites allowed out loud can be taken back from the call's band. */
export const UNDO_MS = 15_000;
/** How long after the persona's last words its voice may still be heard:
 *  a line of the person's this near is spoken over it. */
const VOICE_TAIL_MS = 600;
/** A pause in the persona's words longer than this ends a stretch of speech. */
const VOICE_GAP_MS = 1_000;

/**
 * The page's requests for sites, as a call answers them: the open one,
 * answered with the sites allowed, and where grants are kept.
 *
 * @typedef {{
 *   open: (session: string) => { domains: string[] } | undefined,
 *   answer: (session: string, allowed: string[]) => void,
 *   grants: { revokeSites: (session: string, domain?: string) => void },
 * }} CallSites
 */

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
 * @typedef {import("./calls.js").Channel} Channel
 * @typedef {import("./calls.js").ChannelEvent} ChannelEvent
 */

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
 * @property {string} id  the call's, with the visit's number after it for a second visit to the session or later
 * @property {number} startedAt  when the call (or its part in the session) began
 * @property {number} endedAt
 * @property {string | null} ended  why it ended; null for a part that moved on
 * @property {string} [voice]  the voice's name on the call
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

/** How often a call on hold looks whether it has waited long enough. */
export const HOLD_CHECK_MS = 30_000;

/**
 * What a call needs of its page.
 *
 * @typedef {object} CallDeps
 * @property {boolean} [hosted]  its sessions are a Hub's, which can share a name with this browser's
 * @property {() => Channel} [open]  a channel for one call, on the service the settings choose
 * @property {(name: string) => Promise<CallSession | null>} [find]  a session open in this page, by name
 * @property {(name: string) => Promise<import("./call-recap.js").Recap | null>} [brief]  a session's recap, by name
 * @property {() => number} [holdFor]  how long a call may wait on hold, all quiet, in ms
 * @property {(name: string) => Promise<boolean>} [working]  whether a session has work going on: a turn running, or a delegate working
 * @property {Pick<import("./asks.svelte.js").Asks, "asking" | "listen">} [asks]  what agents ask the person on screen
 * @property {() => Promise<CallSites>} [sites]  the page's requests for sites
 * @property {() => Promise<typeof import("./spoken-sites.js")>} [spoken]  what judges sites allowed out loud
 * @property {() => boolean} [approvals]  whether sites may be allowed out loud
 * @property {{ startMs: number, maxMs: number }} [replyWait]  how long a hand-off waits for the persona's reply to it (`persona-bridge.js`)
 */

/** This page's own Studio. @type {Required<CallDeps>} */
const USUAL = {
    hosted: false,
    open: () => {
        const settings = getSettings();
        return (SERVICES.find(({ id }) => id === settings.callService) ?? SERVICES[0]).open(settings);
    },
    // imported when they're needed, so this module loads without the studio's
    find: async (name) => (await import("./studio.svelte.js")).studio.opened(name) ?? null,
    brief: async (name) => {
        const [{ studio }, { recapNow }] = await Promise.all([import("./studio.svelte.js"), import("./call-recap.js")]);
        const session = studio.opened(name);
        return session === undefined ? null : recapNow(session);
    },
    holdFor: () => 15 * 60_000,
    working: async (name) => {
        const session = (await import("./studio.svelte.js")).studio.opened(name);
        return session !== undefined && (session.busy || session.jobs.some((job) => job.status === "running"));
    },
    asks: pageAsks,
    sites: async () => (await import("./site-requests.svelte.js")).siteRequests,
    spoken: () => import("./spoken-sites.js"),
    approvals: () => getSettings().callVoiceApprovals === true,
    replyWait: REPLY_WAIT,
};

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
    /** The person hung up: the call's band is gone at once, though the
     *  call may still be finishing. */
    closed = $state(false);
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
    /** Whether the call's voice comes with a face (video), or moves a mark. */
    hasFace = $state(true);
    /** The call's voice, by name: its own for this call, which the next
     *  may not share. Kept with the transcript after the call. */
    name = $state("");
    /** Sites the person allowed out loud, which Undo takes back for a
     *  while. @type {{ session: string, domains: string[] } | null} */
    allowed = $state(null);

    /** The call in progress, until it is over. @type {Channel | null} */
    #channel = null;
    /** The call started last, over or not: a start that fails after
     *  its channel has said the call is over is still this call's to
     *  report. @type {Channel | null} */
    #latest = null;
    /** The call last hung up on. @type {Channel | null} */
    #hungUp = null;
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
    /** When the call on hold was last seen with work going on in its
     *  session, or the hold began: it ends once quiet this long. */
    #quietSince = 0;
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
    /** The record's id for the call's part in its session now: the call's,
     *  numbered for a later visit to a session, so it keeps the earlier. */
    #partId = "";
    /** How many times the call has been in each session, by name.
     *  @type {Map<string, number>} */
    #visits = new Map();
    /** Where the call's part in its session begins: its first line, and
     *  when, and the session it came from. */
    #partFrom = 0;
    #partAt = 0;
    /** @type {string | undefined} */
    #movedFrom = undefined;
    /** Stops hearing of asks as they open. @type {(() => void) | null} */
    #stopAsks = null;
    /** The page's requests for sites, once loaded. @type {CallSites | null} */
    #sitesNow = null;
    /** What judges sites allowed out loud, once loaded (its suffix list is large).
     *  @type {typeof import("./spoken-sites.js") | null} */
    #spokenNow = null;
    /** When the persona's recent stretches of speech began and ended.
     *  @type {{ from: number, to: number }[]} */
    #voiceSpans = [];
    /** When the person's line still settling began and last grew. @type {{ from: number, to: number } | null} */
    #youSpan = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    #allowedTimer = null;
    /** The page's sessions, and what a call needs of them (`use`).
     *  @type {Required<CallDeps>} */
    #deps = USUAL;
    /** Whose sessions the call is about: the view that started it.
     *  @type {object | null} */
    view = $state.raw(null);

    /** @param {CallDeps} [deps] */
    constructor(deps = {}) {
        this.use(deps);
    }

    /** What the next call runs on: what isn't given is this page's own
     *  Studio's. @param {CallDeps} deps @param {object | null} [view] */
    use(deps, view = null) {
        this.#deps = { ...USUAL, ...deps };
        this.view = view;
    }

    /** Whether a call is starting, running or ending. */
    get active() {
        return this.phase !== "idle";
    }

    /** How many hand-offs await their answers. */
    get pending() {
        return this.#bridge?.open.length ?? 0;
    }

    /** The call's audio both ways, for a voice without a face to move
     *  with; null when its channel doesn't offer it. */
    streams() {
        return this.#channel?.streams?.() ?? null;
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
        const channel = this.#deps.open();
        this.#channel = channel;
        this.#latest = channel;
        this.hasFace = channel.hasFace;
        this.name = channel.name;
        const bridge = new PersonaBridge({
            channel: {
                // what the persona is told is kept in the transcript too
                note: (kind, text, handOff) => {
                    this.lines = withNote(this.lines, kind, text);
                    return channel.note(kind, text, handOff);
                },
            },
            current: () => (this.session === null ? null : this.#deps.find(this.session)),
            home: () => this.session,
            replyWait: this.#deps.replyWait,
        });
        this.#bridge = bridge;
        liveCall.bridge = bridge;
        liveCall.session = session;
        liveCall.name = channel.name;
        liveCall.hosted = this.#deps.hosted;
        // the recap is made while the call connects: its token, joining and face take seconds
        this.#recap = null;
        this.#greeted = false;
        void this.#prepare(session, channel);
        this.#callId = `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        this.#partId = this.#callId;
        this.#visits = new Map([[session, 1]]);
        this.#partFrom = 0;
        this.#partAt = Date.now();
        this.#movedFrom = undefined;
        void this.#attend(session, bridge);
        this.#voiceSpans = [];
        this.#youSpan = null;
        this.#stopAsks?.();
        // told as it opens once the voice can hear; one open before then is told as it opens the call
        this.#stopAsks = this.#deps.asks.listen((name, ask) => {
            if (this.#bridge === bridge && name === this.session && this.phase === "live") this.#tellAsk(bridge, ask);
        });
        if (this.#sitesNow === null) {
            this.#deps.sites().then(
                (sites) => (this.#sitesNow = sites),
                (e) => console.warn("couldn't load the requests for sites:", e),
            );
        }
        this.#loadSpoken();
        // subscribed before connect(), to see the call's first events
        channel.listen((event) => {
            if (this.#channel !== channel) return;
            this.lines = applyEvent(this.lines, event);
            const at = Date.now();
            this.#timeWords(event, at);
            // before the bridge hears the line, so a hand-off carrying it knows what was done
            if (event.type === "you-done") this.#allowOutLoud(event, bridge, at);
            bridge.event(event);
            this.#changed(event);
        });
        try {
            await channel.connect();
        } catch (error) {
            // a connect the person hung up on failed as it should: nothing to tell
            if (this.#latest !== channel || this.#hungUp === channel) return;
            this.failure = channel.explain(error);
            // the failure says it; an end the channel reported on the way would say it twice
            this.ended = null;
            this.#over();
        }
    }

    /**
     * Ends the call in progress. The person's own hang-up (no `why`)
     * closes the call's band too; an end the studio makes keeps it,
     * saying why.
     *
     * @param {string} [why]  what the person is told
     */
    async hangUp(why) {
        const channel = this.#channel;
        if (channel === null) return;
        this.phase = "ending";
        this.ended = why ?? "You hung up.";
        this.#hungUp = channel;
        if (why === undefined) this.closed = true;
        try {
            await channel.disconnect();
        } finally {
            if (this.#channel === channel) this.#over();
        }
    }

    /** Mutes the microphone, or unmutes it. */
    async toggleMute() {
        const channel = this.#channel;
        if (channel === null || this.phase !== "live") return;
        this.muted = await channel.setMuted(!this.muted);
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
        const channel = this.#channel;
        if (channel === null || name === this.session) return;
        // the session it leaves keeps the call's part there
        const from = this.session;
        if (from !== null) void this.#keep(from, null, { movedTo: name });
        const visit = (this.#visits.get(name) ?? 0) + 1;
        this.#visits.set(name, visit);
        this.#partId = visit === 1 ? this.#callId : `${this.#callId}-${visit}`;
        this.#partFrom = this.lines.length;
        this.#partAt = Date.now();
        this.#movedFrom = from ?? undefined;
        this.session = name;
        liveCall.session = name;
        if (this.#bridge !== null) void this.#attend(name, this.#bridge);
        // a recap of the session before, still on its way, is stale now
        this.#asks += 1;
        this.#recap = null;
        const title = (await this.#deps.find(name))?.title || "a new session";
        if (this.#channel !== channel || this.session !== name) return;
        // told it moved, then where the new session stands
        this.#bridge?.context(MOVED(title));
        this.#heardBefore = this.#heard();
        void this.#prepare(name, channel);
        if (this.phase === "live") this.#tellOpenAsk();
        await this.#applyHold({ tell: false });
    }

    /** Takes back the sites the person allowed out loud. */
    undoAllowed() {
        const allowed = this.allowed;
        if (allowed === null) return;
        this.#clearAllowed();
        for (const domain of allowed.domains) this.#sitesNow?.grants.revokeSites(allowed.session, domain);
        this.#bridge?.context(revokedNote(allowed.domains));
    }

    /**
     * When each side's words came: the persona's in stretches of speech,
     * the person's line while it settles.
     *
     * @param {ChannelEvent} event
     * @param {number} at
     */
    #timeWords(event, at) {
        if (event.type === "persona" && event.delta !== "") {
            const last = this.#voiceSpans.at(-1);
            if (last !== undefined && at - last.to <= VOICE_GAP_MS) last.to = at;
            else this.#voiceSpans = [...this.#voiceSpans.slice(-19), { from: at, to: at }];
        } else if (event.type === "you" && event.delta !== "") {
            if (this.#youSpan === null) this.#youSpan = { from: at, to: at };
            else this.#youSpan.to = at;
        }
    }

    /**
     * The person's settled line `event`, as an answer to the open request
     * for sites: what it allows is granted, and the bridge told, unless
     * the setting is off, the call's session is out of view, or the
     * persona was speaking as they spoke.
     *
     * @param {Extract<ChannelEvent, { type: "you-done" }>} event
     * @param {PersonaBridge} bridge
     * @param {number} at
     */
    #allowOutLoud(event, bridge, at) {
        const span = this.#youSpan ?? { from: at, to: at };
        this.#youSpan = null;
        const session = this.session;
        const sites = this.#sitesNow;
        const spoken = this.#spokenNow;
        if (session === null || sites === null || spoken === null || this.held || !this.#deps.approvals()) return;
        const ask = sites.open(session);
        if (ask === undefined) return;
        // spoken over the persona: it may be the persona's own words, heard back
        const over = this.#voiceSpans.some((voice) => voice.from <= span.to && span.from <= voice.to + VOICE_TAIL_MS);
        if (over) return;
        const allowed = spoken.voiceApproval(event.text, ask.domains);
        if (allowed.length === 0) return;
        try {
            sites.answer(session, allowed);
        } catch (e) {
            console.warn("couldn't allow the sites:", e);
            return;
        }
        bridge.handled(event.id, allowed, spoken.onlyAllows(event.text, allowed));
        this.#clearAllowed();
        this.allowed = { session, domains: allowed };
        this.#allowedTimer = setTimeout(() => this.#clearAllowed(), UNDO_MS);
    }

    #clearAllowed() {
        if (this.#allowedTimer !== null) clearTimeout(this.#allowedTimer);
        this.#allowedTimer = null;
        this.allowed = null;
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
            if (this.#video !== video) return;
            // the pane went (another session looked at): the voice plays on alone
            this.#video = null;
            this.#showTracks();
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
            if (this.#audio !== audio) return;
            this.#audio = null;
            this.#showTracks();
        };
    }

    #showTracks() {
        this.#channel?.show({ video: this.#video, audio: this.#audio });
    }

    /**
     * Holds the call while the person looks at another session, and goes
     * on when they're back; the persona is told either way, unless `tell`
     * is false (a move says so itself).
     *
     * @param {{ tell?: boolean }} [options]
     */
    async #applyHold({ tell = true } = {}) {
        const channel = this.#channel;
        if (channel === null || this.phase !== "live") return;
        const away = this.#looking !== this.session;
        if (away && !this.held) {
            this.held = true;
            this.#quietSince = Date.now();
            this.#holdTimer ??= setInterval(() => this.#holdTooLong(), HOLD_CHECK_MS);
            if (tell) this.#bridge?.context(STEPPED_AWAY);
            if (!this.muted) {
                this.#holdMuted = true;
                this.muted = await channel.setMuted(true);
            }
        } else if (!away && this.held) {
            this.held = false;
            this.#stopHoldTimer();
            if (tell) this.#bridge?.context(BACK);
            if (this.#holdMuted) {
                this.#holdMuted = false;
                this.muted = await channel.setMuted(false);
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
        const session = await this.#deps.find(name);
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
            id: this.#partId,
            startedAt: this.#partAt,
            endedAt: Date.now(),
            ended,
            ...(this.name !== "" && { voice: this.name }),
            ...extra,
            ...(this.#movedFrom !== undefined && { movedFrom: this.#movedFrom }),
            lines,
        };
        try {
            await (await this.#deps.find(name))?.recordCall?.(record);
        } catch (e) {
            console.warn("couldn't keep the call in its session:", e);
        }
    }

    /** How many times the person has spoken on the call. */
    #heard() {
        return this.lines.filter((line) => line.who === "you").length;
    }

    /**
     * Makes the recap of session `name` for the call on `channel`: told
     * with the greeting if it comes first, else as soon as it comes.
     *
     * @param {string} name
     * @param {Channel} channel
     */
    async #prepare(name, channel) {
        const ask = ++this.#asks;
        const recap = await this.#deps.brief(name).catch(() => null);
        // a call over, or moved since: another recap is its
        if (this.#channel !== channel || ask !== this.#asks) return;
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
        const channel = this.#channel;
        if (channel === null || this.#greeted) return;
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
        void channel.respond(greeting).catch(() => {});
        this.#tellOpenAsk();
    }

    /**
     * Tells the persona what the agent asks on screen.
     *
     * @param {PersonaBridge} bridge
     * @param {import("./asks.svelte.js").Ask} ask
     */
    #tellAsk(bridge, ask) {
        const byVoice = ask.kind === "sites" && this.#deps.approvals();
        if (byVoice) this.#loadSpoken();
        // what to say to allow them, once what judges it has loaded; their domains till then
        const names = byVoice && this.#spokenNow !== null && Array.isArray(ask.domains) ? this.#spokenNow.spokenNames(ask.domains) : null;
        bridge.instruct(askNote(ask, { byVoice, names }));
    }

    /** Loads what judges sites allowed out loud, with the setting on. */
    #loadSpoken() {
        if (this.#spokenNow !== null || !this.#deps.approvals()) return;
        this.#deps.spoken().then(
            (spoken) => (this.#spokenNow = spoken),
            (e) => console.warn("couldn't load what judges sites allowed out loud:", e),
        );
    }

    /** Tells the persona of an ask already open in the call's session:
     *  one that opened before the voice could hear, or before the call
     *  came to the session. */
    #tellOpenAsk() {
        const ask = this.session === null ? undefined : this.#deps.asks.asking[this.session];
        if (this.#bridge !== null && ask !== undefined) this.#tellAsk(this.#bridge, ask);
    }

    /**
     * A call on hold that has been quiet long enough ends. Work in its
     * session (a hand-off still open, a turn running, whatever started
     * it, or a delegate working) keeps it, and quiet is counted from
     * when the work was last seen, so the news of work that ends is told
     * before the call does.
     */
    async #holdTooLong() {
        if (!this.held) return;
        const name = this.session;
        const busy = (this.#bridge?.open.length ?? 0) > 0 || (name !== null && (await this.#deps.working(name).catch(() => false)));
        // back, moved or over while it looked
        if (!this.held || this.session !== name) return;
        if (busy) {
            this.#quietSince = Date.now();
            return;
        }
        const holdFor = this.#deps.holdFor();
        if (Date.now() - this.#quietSince < holdFor) return;
        const minutes = Math.round(holdFor / 60_000);
        void this.hangUp(`The call ended after ${minutes} quiet minute${minutes === 1 ? "" : "s"} on hold.`);
    }

    #stopHoldTimer() {
        if (this.#holdTimer !== null) clearInterval(this.#holdTimer);
        this.#holdTimer = null;
    }

    /** @param {ChannelEvent} event */
    #changed(event) {
        switch (event.type) {
            case "queued":
                this.note = "The service is busy: trying again.";
                break;
            case "connected":
                this.note = null;
                break;
            case "closed":
                this.#over();
                break;
            case "preparing":
                this.phase = "preparing";
                break;
            case "ready":
                this.phase = "live";
                this.#greet();
                // the person may have looked away while it connected
                void this.#applyHold();
                break;
            case "speaking":
                if (event.who === "persona") this.personaSpeaking = event.speaking;
                else this.youSpeaking = event.speaking;
                break;
            case "time-left":
                this.secondsLeft = event.seconds;
                break;
            case "slow":
                this.note = "Still connecting: a VPN or a privacy extension can block calls.";
                break;
            case "mic-silent":
                // a muted microphone is silent by choice
                this.note = event.silent && !this.muted ? "Your microphone is on, but no sound from it reaches the call." : null;
                break;
            case "network":
                this.note = event.quality === "good" ? null : event.quality === "poor" ? "The connection is poor." : "The connection dropped.";
                break;
            case "ended":
                if (this.ended === null) this.ended = event.why;
                break;
        }
    }

    /** The call is over, however it ended. */
    #over() {
        this.#channel = null;
        this.#stopAsks?.();
        this.#stopAsks = null;
        this.#clearAllowed();
        // hand-offs still open go unanswered: the turns they started go on
        this.#bridge?.close();
        if (liveCall.bridge === this.#bridge) {
            liveCall.bridge = null;
            liveCall.session = null;
            liveCall.name = "";
        }
        this.#bridge = null;
        this.#stopHoldTimer();
        this.#holdMuted = false;
        this.held = false;
        this.phase = "idle";
        this.note = null;
        this.personaSpeaking = false;
        this.youSpeaking = false;
        this.lines = applyEvent(this.lines, { type: "closed" });
        // its session keeps it: a start that failed said nothing, and isn't kept
        if (this.session !== null && this.#callId !== "") void this.#keep(this.session, this.ended ?? this.failure ?? "The call ended.");
        this.#callId = "";
        this.#partId = "";
        // kept above: what's shown goes with the band
        if (this.closed) {
            this.closed = false;
            this.dismiss();
        }
    }
}

/** The page's call. */
export const personaCall = new PersonaCall();

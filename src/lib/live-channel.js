/**
 * OpenAI's GPT-Live as a call channel (`calls.js`): a full-duplex voice
 * built to hand work to a backend, on the person's own OpenAI key, with
 * no server between.
 *
 * GPT-Live speaks client delegation's protocol, as Nuance Live does
 * (`live-protocol.js`): a hand-off names no task, the studio answers it
 * with a `commentary` append naming it, and quiet context is `thinking`.
 * Its voice says what it is told to in its own words.
 *
 * Each call asks for the microphone first (a call the browser refuses it
 * to starts nothing), then offers a WebRTC connection to
 * `POST /v1/live/sessions` with the person's key and the session: the
 * model, the voice, the persona's instructions, client delegation. GPT-Live
 * has no short-lived keys; the key goes in that one request, as the
 * OpenRouter key does in the model's, and never on the call. Audio rides
 * the media tracks; events ride the data channel, `oai-events`, from
 * `session.started` on.
 *
 * GPT-Live's transcripts are deltas with no end: a speaker's words settle
 * when they pause.
 */

import { voiceName } from "./calls.js";
import { errorText } from "./errors.js";
import { appendOf, handOffOf } from "./live-protocol.js";

/** OpenAI's API. */
const OPENAI_API = "https://api.openai.com/v1";
/** The model calls use unless the settings name another. */
export const LIVE_MODEL = "gpt-live-1.2";
/** The voice calls use unless the settings name another: OpenAI's default. */
export const LIVE_VOICE = "marin";
/** Its built-in voices, by the language each is for. OpenAI has no way to
 *  ask for them: these are the ones its API reference takes, sorted as in
 *  https://developers.openai.com/api/docs/guides/live-conversations, the ones
 *  not in that table first. A voice it doesn't take is refused when the
 *  call starts.
 *  @type {{ language: string, voices: { id: string, accent?: string }[] }[]} */
export const LIVE_VOICES = [
    { language: "English", voices: [
        { id: "marin" },
        { id: "cedar" },
        { id: "alloy" },
        { id: "ash" },
        { id: "ballad" },
        { id: "coral" },
        { id: "echo" },
        { id: "sage" },
        { id: "shimmer" },
        { id: "verse" },
        { id: "pearl", accent: "Australian" },
        { id: "quartz", accent: "Australian" },
        { id: "ripple", accent: "Australian" },
        { id: "halo", accent: "British" },
        { id: "vesper", accent: "British" },
        { id: "aabha", accent: "Indian" },
        { id: "willow", accent: "Irish" },
        { id: "stone", accent: "Irish" },
        { id: "gleam", accent: "North American" },
        { id: "meridian", accent: "North American" },
        { id: "beacon", accent: "Filipino" },
        { id: "delta", accent: "Southern U.S." },
        { id: "cinder", accent: "Southern U.S." },
    ] },
    { language: "Arabic", voices: [
        { id: "yomna", accent: "Egyptian" },
        { id: "nader", accent: "Egyptian" },
    ] },
    { language: "French", voices: [
        { id: "brise" },
        { id: "sillage" },
    ] },
    { language: "German", voices: [
        { id: "nuri" },
        { id: "juni" },
        { id: "flitz" },
    ] },
    { language: "Hindi", voices: [
        { id: "nira" },
    ] },
    { language: "Japanese", voices: [
        { id: "harema" },
        { id: "shida" },
    ] },
    { language: "Korean", voices: [
        { id: "noeul" },
        { id: "sandeul" },
    ] },
    { language: "Mandarin", voices: [
        { id: "bailin" },
        { id: "tanyang" },
    ] },
    { language: "Portuguese", voices: [
        { id: "bossa", accent: "Brazilian" },
        { id: "tempo", accent: "Brazilian" },
    ] },
    { language: "Spanish", voices: [
        { id: "calandria", accent: "Argentine" },
        { id: "compas", accent: "Argentine" },
        { id: "hornero", accent: "Argentine" },
        { id: "luciernaga", accent: "Mexican" },
        { id: "destello", accent: "Mexican" },
        { id: "senda", accent: "Spain" },
        { id: "lino", accent: "Spain" },
    ] },
    { language: "Turkish", voices: [
        { id: "yaz" },
        { id: "orkun" },
    ] },
];
/** How long a pause settles the person's words. */
export const SETTLE_YOU_MS = 1000;
/** How long a pause ends the persona's reply. */
export const SETTLE_PERSONA_MS = 1200;
/** An offer of nothing, which checks a key and starts no call. */
export const EMPTY_OFFER = "v=0\r\n";
/** How long a call may take to start, once offered. */
const START_MS = 20_000;
/** How long ICE gathering may take before the offer goes as it is. */
const GATHER_MS = 10_000;
/** How long a hang-up waits for GPT-Live's last word. */
const CLOSE_MS = 3_000;

/**
 * What the persona is told it is, by the name of its voice, and how to
 * work with the studio: OpenAI's template for GPT-Live (its backchannel,
 * interruption and delegation policies, the backend's capabilities listed
 * for it to hand off to), then the studio's own rules.
 *
 * @param {string} name
 */
export const liveInstructions = (name) => `You are ${name}, the voice of agex studio: a calm, friendly voice assistant in a workbench where a builder, an AI agent, makes apps and does tasks in the person's workspace while they watch a live preview. You talk with the person; the builder does the work.
Speak warmly and naturally, at an unhurried pace. Be clear and direct, not overly cheerful. Keep replies short: the person is building, not chatting.

Backchannel policy: Use light backchannels. Acknowledge naturally without competing with the person, who may be thinking aloud.
Interruption policy: Stop speaking when the person interrupts. Listen to what they say.

Delegation policy:
Backend tools:
- Builder: makes, changes, checks, fixes and explains anything in the app or the workspace (its pages, code, files and data), runs and tests the app, looks things up, and changes what the person sees (the chat, the app beside it, or the app full screen).
Delegate to the backend when:
- The person asks to make, change, check, fix, explain or look into anything in the app or the workspace.
- The person asks to see something differently: the app, the chat, or both side by side.
- A correction or an addition changes work already requested: hand it off as a request of its own.
- The person answers a question the builder asked.
Do not delegate when:
- The person greets you, chats, or asks what the builder is doing: answer from the notes you have.
- You need a brief clarification to understand the request: ask one short question first.
Each request you hand off is its own task: hand off a new one as soon as you know it, even while earlier ones are still running.
Delegate to the backend before giving an answer that depends on the builder's work. Do not guess the result while waiting.

While the builder works:
- As you hand off, say you're passing it on, as in "I'll get the builder on that", never that it's done. Then stay mostly quiet.
- You get notes on what the builder is doing, where the session stands and what the person typed. Mention one now and then when it helps; don't narrate every step.
- Each answer you get is about one request. Never say a request is done until its own answer comes, and tell each answer briefly in your own words, without adding to it.
- When the builder asks a question, put it to the person and hand their answer back. Never answer for them, and never guess what they want.

Report only what the builder said. Don't claim to see the app or the files.
When something waits on the screen, such as a key, a site to allow or a step to confirm, tell the person to look at the screen. Never ask them to say a key, a password or a code out loud.
Exact things, like a web address, a file name or a long number, are easier typed: suggest the text box for those. If an important name or number is unclear, ask about that part; don't guess.
Keep listening while the person pauses to think. Don't treat a cough, music, typing or nearby conversation as a request.
Use an answer the builder already gave when it still answers the question.`;

/**
 * The session a call starts.
 *
 * @param {{ model: string, voice: string }} options
 */
export function sessionConfig({ model, voice }) {
    return { model, instructions: liveInstructions(voiceName(voice)), audio: { output: { voice } }, delegation: { type: "client" } };
}

/** GPT-Live turned a call away, in words for the person, with its
 *  HTTP status and error code when it said them. */
export class LiveError extends Error {
    /** @param {string} message @param {{ status?: number, code?: string }} [details] */
    constructor(message, { status, code } = {}) {
        super(message);
        this.name = "LiveError";
        this.status = status;
        this.code = code;
    }
}

/**
 * Why GPT-Live refused, from its answer.
 *
 * @param {number} status
 * @param {any} body
 */
function refusal(status, body) {
    const said = typeof body?.error?.message === "string" ? body.error.message : "";
    if (status === 401) return "OpenAI refused the key: check it in Settings → Calls.";
    if (status === 403) return `Your OpenAI key can't use GPT-Live${said ? `: ${said}` : "."}`;
    if (status === 429) return `OpenAI turned the call away: too many calls at once, or the key's account is out of credit${said ? ` (${said})` : ""}.`;
    return `OpenAI refused the call (${status})${said ? `: ${said}` : "."}`;
}

/**
 * Starts a session on WebRTC offer `sdp`: its id, and the answer to set.
 *
 * @param {string} key  the person's OpenAI key
 * @param {object} session  its configuration (`sessionConfig`)
 * @param {string} sdp
 * @param {typeof fetch} [fetchImpl]
 * @param {AbortSignal} [signal]  aborted, the request stops, rejecting with its reason when that is a LiveError
 * @returns {Promise<{ id: string, answer: string }>}
 * @throws {LiveError}
 */
export async function startSession(key, session, sdp, fetchImpl = fetch, signal) {
    if (key.trim() === "") throw new LiveError("There's no OpenAI key in Settings → Calls.");
    let response;
    try {
        response = await fetchImpl(`${OPENAI_API}/live/sessions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${key.trim()}`, "Content-Type": "application/json" },
            body: JSON.stringify({ session, transport: { type: "webrtc", sdp } }),
            credentials: "omit",
            ...(signal !== undefined && { signal }),
        });
    } catch {
        throw stopped(signal) ?? new LiveError("The studio couldn't reach OpenAI.");
    }
    const body = await response.json().catch(() => null);
    const stop = stopped(signal);
    if (stop !== null) throw stop;
    if (!response.ok) throw new LiveError(refusal(response.status, body), { status: response.status, code: body?.error?.code });
    if (typeof body?.transport?.sdp !== "string") throw new LiveError("OpenAI answered without a way to connect the call.");
    return { id: String(body.session?.id ?? ""), answer: body.transport.sdp };
}

/** Why a request was stopped, when its signal says so in words for the
 *  person. @param {AbortSignal | undefined} signal @returns {LiveError | null} */
function stopped(signal) {
    if (signal?.aborted !== true) return null;
    return signal.reason instanceof LiveError ? signal.reason : new LiveError("The call was stopped before it started.");
}

/**
 * Whether `key` can start GPT-Live calls, in words for the
 * person. It offers an empty connection, which GPT-Live checks the key
 * and model for and then refuses, so no call starts and none is billed.
 *
 * @param {{ key: string, model: string, voice: string }} options
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ ok: boolean, text: string }>}
 */
export async function checkLive({ key, model, voice }, fetchImpl = fetch) {
    try {
        await startSession(key, sessionConfig({ model, voice }), EMPTY_OFFER, fetchImpl);
        return { ok: true, text: `OpenAI takes the key, for ${model}.` };
    } catch (e) {
        // the key and model passed; only the empty offer was refused
        if (e instanceof LiveError && e.code === "invalid_offer") return { ok: true, text: `OpenAI takes the key, for ${model}.` };
        return { ok: false, text: errorText(e) };
    }
}

/**
 * Why a call couldn't start, in words for the person.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function startFailure(error) {
    if (error instanceof LiveError) return error.message;
    const name = /** @type {{ name?: unknown }} */ (error)?.name;
    if (name === "NotAllowedError" || name === "SecurityError") return "The browser didn't allow the microphone: allow it for this site and call again.";
    if (name === "NotFoundError") return "No microphone found.";
    if (name === "NotReadableError") return "The microphone is in use by another app.";
    return errorText(error);
}

/**
 * Why GPT-Live ended a call, from `session.closed`'s reason.
 *
 * @param {unknown} reason
 */
export function endWords(reason) {
    if (reason === "close_requested") return "You hung up.";
    if (reason === "expired") return "The call reached its time limit.";
    if (reason === "content") return "OpenAI's safety filter ended the call.";
    if (reason === "remote_hangup") return "The call ended on OpenAI's side.";
    if (reason === "connection_lost") return "The connection was lost.";
    return "The call ended.";
}

/**
 * Reads GPT-Live's events as the channel's. The words are deltas with
 * no end, so a speaker's line settles when they pause; their speaking
 * starts and stops with it.
 *
 * @param {(event: import("./calls.js").ChannelEvent) => void} emit
 * @param {{ setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [timers]
 */
export function liveReader(emit, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let you = "";
    /** @type {ReturnType<typeof setTimeout> | null} */
    let youTimer = null;
    let persona = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let personaTimer = null;
    const settleYou = () => {
        if (youTimer !== null) clearTimer(youTimer);
        youTimer = null;
        if (you === "") return;
        emit({ type: "you-done", text: you });
        emit({ type: "speaking", who: "you", speaking: false });
        you = "";
    };
    const settlePersona = () => {
        if (personaTimer !== null) clearTimer(personaTimer);
        personaTimer = null;
        if (!persona) return;
        emit({ type: "persona-done", cut: false });
        emit({ type: "speaking", who: "persona", speaking: false });
        persona = false;
    };
    /** @param {Record<string, any>} event */
    const read = (event) => {
        switch (event.type) {
            case "session.input_transcript.delta": {
                const delta = String(event.delta ?? "");
                if (delta === "") return;
                if (you === "") emit({ type: "speaking", who: "you", speaking: true });
                you += delta;
                emit({ type: "you", delta });
                if (youTimer !== null) clearTimer(youTimer);
                youTimer = setTimer(settleYou, SETTLE_YOU_MS);
                return;
            }
            case "session.output_transcript.delta": {
                const delta = String(event.delta ?? "");
                if (delta === "") return;
                if (!persona) emit({ type: "speaking", who: "persona", speaking: true });
                persona = true;
                emit({ type: "persona", delta });
                if (personaTimer !== null) clearTimer(personaTimer);
                personaTimer = setTimer(settlePersona, SETTLE_PERSONA_MS);
                return;
            }
            case "session.delegation.created": {
                const id = handOffOf(event);
                if (id !== null) emit({ type: "hand-off", id });
                return;
            }
            case "session.closed":
                emit({ type: "ended", why: endWords(event.reason) });
                return;
            case "error":
                // a moderation cut-off is an error that leaves the call going
                console.warn("GPT-Live:", event.error ?? event);
                return;
        }
    };
    /** Settles whatever was arriving: the call is ending. */
    read.flush = () => {
        settleYou();
        settlePersona();
    };
    return read;
}

/**
 * Until the connection's ICE candidates are gathered, or the wait is up.
 *
 * @param {RTCPeerConnection} connection
 */
function gathered(connection) {
    if (connection.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => {
            if (connection.iceGatheringState !== "complete") return;
            clearTimeout(timer);
            connection.removeEventListener("icegatheringstatechange", done);
            resolve(undefined);
        };
        // the offer goes with what was gathered
        const timer = setTimeout(() => {
            connection.removeEventListener("icegatheringstatechange", done);
            resolve(undefined);
        }, GATHER_MS);
        connection.addEventListener("icegatheringstatechange", done);
    });
}

/**
 * A call on GPT-Live.
 *
 * @param {object} options
 * @param {string} [options.key]  the person's OpenAI key
 * @param {string} [options.model]
 * @param {string} [options.voice]
 * @param {typeof fetch} [options.fetch]
 * @param {(offer: string, signal: AbortSignal) => Promise<string>} [options.begin]  starts the session on an offer, for its answer: on `key` unless given
 * @param {(constraints: MediaStreamConstraints) => Promise<MediaStream>} [options.getUserMedia]
 * @param {() => RTCPeerConnection} [options.peer]
 * @returns {import("./calls.js").Channel}
 */
export function liveChannel({
    key = "",
    model = LIVE_MODEL,
    voice = LIVE_VOICE,
    fetch: fetchImpl = fetch,
    begin = async (offer, signal) => (await startSession(key, sessionConfig({ model, voice }), offer, fetchImpl, signal)).answer,
    getUserMedia = (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    peer = () => new RTCPeerConnection(),
}) {
    /** @type {Set<(event: import("./calls.js").ChannelEvent) => void>} */
    const handlers = new Set();
    /** @param {import("./calls.js").ChannelEvent} event */
    const emit = (event) => {
        for (const handler of handlers) handler(event);
    };
    const read = liveReader(emit);
    /** @type {RTCPeerConnection | null} */
    let pc = null;
    /** @type {RTCDataChannel | null} */
    let dc = null;
    /** @type {MediaStream | null} */
    let mic = null;
    /** @type {MediaStream | null} */
    let remote = null;
    /** @type {HTMLAudioElement | null} */
    let audio = null;
    let over = false;
    /** Resolves on `session.closed`, GPT-Live's last word. */
    let lastWord = () => {};
    /** Stops the session request still on its way. @type {AbortController | null} */
    let asking = null;

    /** @param {Record<string, unknown>} event */
    const send = (event) => {
        if (dc?.readyState === "open") dc.send(JSON.stringify(event));
    };
    const play = () => {
        if (audio !== null && remote !== null && audio.srcObject !== remote) audio.srcObject = remote;
    };
    const close = () => {
        if (over) return;
        over = true;
        asking?.abort(new LiveError("The call closed before it started."));
        read.flush();
        dc?.close();
        pc?.close();
        for (const track of mic?.getTracks() ?? []) track.stop();
        emit({ type: "closed" });
    };
    /** The call went without GPT-Live saying why: the person is told the
     *  connection was lost (an end GPT-Live gave is told by `read`). */
    const lost = () => {
        if (over) return;
        emit({ type: "ended", why: endWords("connection_lost") });
        close();
    };

    /** The microphone, the connection and GPT-Live's session, in turn. */
    const start = async () => {
        const opened = await getUserMedia({ audio: true });
        mic = opened;
        // hung up while the browser asked: nothing else opens, and the microphone stops
        if (over) {
            for (const track of opened.getTracks()) track.stop();
            return;
        }
        const connection = peer();
        pc = connection;
        connection.addEventListener("track", (/** @type {RTCTrackEvent} */ e) => {
            remote = e.streams[0] ?? (typeof MediaStream === "function" ? new MediaStream([e.track]) : null);
            play();
        });
        for (const track of opened.getAudioTracks()) connection.addTrack(track, opened);
        const channel = connection.createDataChannel("oai-events");
        dc = channel;
        /** @type {Promise<void>} */
        const started = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new LiveError("GPT-Live didn't start the call in time.")), START_MS);
            channel.addEventListener("message", (e) => {
                let event;
                try {
                    event = JSON.parse(String(e.data));
                } catch {
                    console.warn("GPT-Live: an event the studio couldn't read");
                    return;
                }
                if (event.type === "session.started") {
                    clearTimeout(timer);
                    resolve();
                }
                read(event);
                if (event.type === "session.closed") {
                    lastWord();
                    close();
                }
            });
            channel.addEventListener("close", () => {
                clearTimeout(timer);
                reject(new LiveError("The call closed before it started."));
                lost();
            });
        });
        // awaited once the answer is in; a call that closes first isn't left unheard
        started.catch(() => {});
        connection.addEventListener("connectionstatechange", () => {
            if (connection.connectionState === "failed" || connection.connectionState === "closed") lost();
        });
        const offer = await connection.createOffer();
        await connection.setLocalDescription(offer);
        await gathered(connection);
        // hung up while the offer was made: no session is started for a call that's over
        if (over) return;
        // the request too must answer in time, or the call never leaves "Calling…"
        const request = new AbortController();
        asking = request;
        const deadline = setTimeout(() => request.abort(new LiveError("OpenAI didn't answer in time to start the call.")), START_MS);
        let answer;
        try {
            answer = await begin(connection.localDescription?.sdp ?? offer.sdp ?? "", request.signal);
        } finally {
            clearTimeout(deadline);
            asking = null;
        }
        if (over) return;
        await connection.setRemoteDescription({ type: "answer", sdp: answer });
        await started;
        emit({ type: "connected" });
        emit({ type: "ready" });
    };

    return {
        name: voiceName(voice),
        hasFace: false,
        listen(handler) {
            handlers.add(handler);
            return () => {
                handlers.delete(handler);
            };
        },
        async connect() {
            try {
                await start();
            } catch (error) {
                // a start that fails leaves nothing open: the microphone stops, and the connection goes
                close();
                throw error;
            }
        },
        async disconnect() {
            if (over) return;
            if (dc?.readyState === "open") {
                // GPT-Live's last word, then the line goes
                const said = new Promise((resolve) => {
                    lastWord = () => resolve(undefined);
                    setTimeout(resolve, CLOSE_MS);
                });
                send({ type: "session.close" });
                await said;
            }
            close();
        },
        async note(kind, text, handOff = null) {
            send(appendOf(kind, text, handOff));
        },
        async respond(instructions) {
            send(appendOf("instruct", instructions));
        },
        async setMuted(muted) {
            for (const track of mic?.getAudioTracks() ?? []) track.enabled = !muted;
            return muted;
        },
        show(media) {
            audio = media.audio;
            play();
        },
        streams: () => ({ you: mic, persona: remote }),
        explain: startFailure,
    };
}

/** The model calls use. @param {import("./settings.js").Settings} settings */
export function liveModelOf(settings) {
    return settings.liveOverride.trim() || LIVE_MODEL;
}

/**
 * A channel for one call on the model and voice the settings name.
 *
 * @param {import("./settings.js").Settings} settings
 * @param {{ key: string } | { begin: (offer: string, signal: AbortSignal) => Promise<string> }} by  the key, or who has it
 */
export function liveOn(settings, by) {
    return liveChannel({ ...by, model: liveModelOf(settings), voice: settings.liveVoice || LIVE_VOICE });
}

/** OpenAI's GPT-Live, on the key, model and voice in the settings.
 *  @type {import("./calls.js").CallService} */
export const liveService = {
    id: "gpt-live",
    label: "OpenAI GPT-Live",
    open: (settings) => liveOn(settings, { key: settings.openaiKey }),
};

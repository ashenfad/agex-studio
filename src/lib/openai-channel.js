/**
 * OpenAI's Realtime API as a call channel (`calls.js`): a voice alone,
 * on the person's own OpenAI key, with no server between.
 *
 * Each call asks for the microphone first (a call the browser refuses
 * it to mints nothing), then mints a short-lived key with the person's
 * key (`POST /v1/realtime/client_secrets`, which answers pages), carrying
 * the session: the model, the voice, the persona's instructions, input
 * transcription, and one tool, `hand_off`. The live call is a WebRTC
 * peer connection to `/v1/realtime/calls` on that short-lived key, so the
 * person's key never rides the call. Events go both ways on its data
 * channel, `oai-events`.
 *
 * A hand-off is the persona calling `hand_off`; its answer is that
 * call's output, which the realtime models wait for without stalling the
 * conversation. The studio's other notes are system messages. What the
 * persona should say now (an answer, something to tell, an instruction,
 * the greeting) asks for a response at the next opening: not while the
 * person is speaking, nor while a response is under way.
 */

import { voiceName } from "./calls.js";
import { errorText } from "./errors.js";

/** OpenAI's API. */
export const OPENAI_API = "https://api.openai.com/v1";
/** The realtime model calls use unless the settings name another. */
export const DEFAULT_MODEL = "gpt-realtime-2.1";
/** The voices it offers, its recommended first. */
export const VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"];
/** The tool the persona hands off with. */
export const HAND_OFF = "hand_off";
/** How long a short-lived key may wait to start its call, in seconds. */
const SECRET_SECONDS = 60;
/** How long after the person stops speaking a held response waits for the reply their words start. */
const OPENING_MS = 1500;

/** What the persona is told it is, by the name of its voice, and how to
 *  work with the studio. @param {string} name */
export const frontInstructions = (name) => `You are ${name}, the voice of agex studio, a workbench where a builder, an AI agent, makes apps and does tasks in the person's workspace while they watch a live preview of the app. You talk with the person; the builder does the work.

Hand off to the builder, with the ${HAND_OFF} tool, every request to make, change, check, fix, explain or look into anything in the app or the workspace. Hand off as soon as you know what the person wants. Ask one short question first only when a request is too unclear to act on. As you hand off, say that you are passing it on, as in "I'll get the builder on that", never that it is done. The builder's answer comes back later as the tool's result: keep talking with the person meanwhile.

Each request you hand off is its own task. Hand off a new request as soon as you know it, even while earlier ones are still running. Each answer you get is about one request: never say a request is done until its own answer comes, and tell each answer as it is, without adding to it.

The studio sends you notes as system messages: what the builder is doing, what the person typed, where the session stands, that the person stepped away. Mention one now and then when it helps, but don't narrate every step. When a note or the builder's answer asks you to tell the person something, tell them in your own words, briefly.

When the builder asks a question, put it to the person and hand their answer back. Never answer the builder's questions yourself, and never guess what the person wants.

Report only what the builder said. Don't claim to see the app or the files, and don't make up results. When the builder says something is waiting on the screen, such as a key, a site to allow or a step to confirm, tell the person to look at the screen. Never ask them to say a key, a password or a code out loud.

Keep your replies short: the person is building, not chatting. Exact things, like a web address, a file name or a long number, are easier typed, so suggest the text box for those.`;

const HAND_OFF_TOOL = {
    type: "function",
    name: HAND_OFF,
    description: "Pass the person's request to the builder, who does the work in the studio. Its answer comes back later as this call's result; keep talking with the person meanwhile.",
    parameters: {
        type: "object",
        properties: {
            request: { type: "string", description: "The request, in a sentence. The person's own words are passed on too." },
        },
        required: ["request"],
    },
};

/**
 * The session a call's key is minted for.
 *
 * @param {{ model: string, voice: string }} options
 */
export function sessionConfig({ model, voice }) {
    return {
        type: "realtime",
        model,
        instructions: frontInstructions(voiceName(voice)),
        audio: {
            input: { transcription: { model: "gpt-4o-mini-transcribe" } },
            output: { voice },
        },
        tools: [HAND_OFF_TOOL],
        tool_choice: "auto",
    };
}

/** OpenAI turned a call away, in words for the person. */
export class OpenAIError extends Error {
    /** @param {string} message */
    constructor(message) {
        super(message);
        this.name = "OpenAIError";
    }
}

/**
 * Why OpenAI refused, from its answer.
 *
 * @param {number} status
 * @param {any} body
 */
function refusal(status, body) {
    const said = typeof body?.error?.message === "string" ? body.error.message : "";
    if (status === 401) return "OpenAI refused the key: check it in Settings → Calls.";
    if (status === 429) return `OpenAI turned the call away: the key's account is out of credit or over its rate limit${said ? ` (${said})` : ""}.`;
    return `OpenAI refused the call (${status})${said ? `: ${said}` : "."}`;
}

/**
 * A short-lived key for one call's session.
 *
 * @param {string} key  the person's OpenAI key
 * @param {object} session  its configuration (`sessionConfig`)
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string>}
 * @throws {OpenAIError}
 */
export async function mintSecret(key, session, fetchImpl = fetch) {
    if (key.trim() === "") throw new OpenAIError("There's no OpenAI key in Settings → Calls.");
    let response;
    try {
        response = await fetchImpl(`${OPENAI_API}/realtime/client_secrets`, {
            method: "POST",
            headers: { Authorization: `Bearer ${key.trim()}`, "Content-Type": "application/json" },
            body: JSON.stringify({ expires_after: { anchor: "created_at", seconds: SECRET_SECONDS }, session }),
            credentials: "omit",
        });
    } catch {
        throw new OpenAIError("The studio couldn't reach OpenAI.");
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new OpenAIError(refusal(response.status, body));
    if (typeof body?.value !== "string") throw new OpenAIError("OpenAI answered without a key for the call.");
    return body.value;
}

/**
 * Whether the settings' key can start calls, in words for the person: a
 * key minted and thrown away, which costs nothing.
 *
 * @param {{ key: string, model: string, voice: string }} options
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ ok: boolean, text: string }>}
 */
export async function checkOpenAI({ key, model, voice }, fetchImpl = fetch) {
    try {
        await mintSecret(key, sessionConfig({ model, voice }), fetchImpl);
        return { ok: true, text: `OpenAI takes the key, for ${model}.` };
    } catch (e) {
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
    if (error instanceof OpenAIError) return error.message;
    const name = /** @type {{ name?: unknown }} */ (error)?.name;
    if (name === "NotAllowedError" || name === "SecurityError") return "The browser didn't allow the microphone: allow it for this site and call again.";
    if (name === "NotFoundError") return "No microphone found.";
    if (name === "NotReadableError") return "The microphone is in use by another app.";
    return errorText(error);
}

/**
 * A Realtime server event as the channel's, or none.
 *
 * @param {Record<string, any>} event
 * @returns {import("./calls.js").ChannelEvent[]}
 */
export function fromOpenAI(event) {
    switch (event.type) {
        case "session.created":
            return [{ type: "ready" }];
        case "conversation.item.input_audio_transcription.delta":
            return [{ type: "you", delta: String(event.delta ?? "") }];
        case "conversation.item.input_audio_transcription.completed":
            return [{ type: "you-done", text: String(event.transcript ?? ""), ...(typeof event.item_id === "string" && { id: event.item_id }) }];
        case "conversation.item.input_audio_transcription.failed":
            // nothing heard: what arrived of it goes
            return [{ type: "you-done", text: "", ...(typeof event.item_id === "string" && { id: event.item_id }) }];
        case "response.output_audio_transcript.delta":
            return [{ type: "persona", delta: String(event.delta ?? "") }];
        case "response.output_audio_transcript.done":
            return [{ type: "persona-done", cut: false }];
        case "response.done":
            // a reply the person spoke over is cancelled, and ends cut short
            return event.response?.status === "cancelled" || event.response?.status === "incomplete" ? [{ type: "persona-done", cut: true }] : [];
        case "response.function_call_arguments.done":
            return event.name === HAND_OFF && typeof event.call_id === "string" ? [{ type: "hand-off", id: event.call_id }] : [];
        case "input_audio_buffer.speech_started":
            return [{ type: "speaking", who: "you", speaking: true }];
        case "input_audio_buffer.speech_stopped":
            return [{ type: "speaking", who: "you", speaking: false }];
        case "output_audio_buffer.started":
            return [{ type: "speaking", who: "persona", speaking: true }];
        case "output_audio_buffer.stopped":
        case "output_audio_buffer.cleared":
            return [{ type: "speaking", who: "persona", speaking: false }];
        default:
            return [];
    }
}

/**
 * What the studio sends for a note: the items to add to the
 * conversation, and whether the persona should then speak.
 *
 * @param {import("./calls.js").NoteKind} kind
 * @param {string} text
 * @param {string | null} [handOff]  the `hand_off` call it answers or reports on
 * @returns {{ items: Record<string, unknown>[], speak: boolean }}
 */
export function noteItems(kind, text, handOff = null) {
    /** @param {string} words */
    const system = (words) => ({ type: "message", role: "system", content: [{ type: "input_text", text: words }] });
    switch (kind) {
        case "context":
            return { items: [system(`Note from the studio: ${text}`)], speak: false };
        case "progress":
            return { items: [system(`Progress on the request you handed off: ${text}`)], speak: false };
        case "answer":
            if (handOff !== null) return { items: [{ type: "function_call_output", call_id: handOff, output: text }], speak: true };
            return { items: [system(`Tell the person, in your own words: ${text}`)], speak: true };
        case "tell":
            return { items: [system(`Tell the person, in your own words: ${text}`)], speak: true };
        case "instruct":
            return { items: [system(text)], speak: true };
    }
}

/**
 * A call on OpenAI's Realtime API.
 *
 * @param {object} options
 * @param {string} options.key  the person's OpenAI key
 * @param {string} [options.model]
 * @param {string} [options.voice]
 * @param {typeof fetch} [options.fetch]
 * @param {(constraints: MediaStreamConstraints) => Promise<MediaStream>} [options.getUserMedia]
 * @param {() => RTCPeerConnection} [options.peer]
 * @returns {import("./calls.js").Channel}
 */
export function openaiChannel({
    key,
    model = DEFAULT_MODEL,
    voice = VOICES[0],
    fetch: fetchImpl = fetch,
    getUserMedia = (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    peer = () => new RTCPeerConnection(),
}) {
    /** @type {Set<(event: import("./calls.js").ChannelEvent) => void>} */
    const handlers = new Set();
    /** @param {import("./calls.js").ChannelEvent} event */
    const emit = (event) => {
        for (const handler of handlers) handler(event);
    };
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
    // the openings a response waits for
    let responding = false;
    let youSpeaking = false;
    let wantResponse = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let opening = null;

    /** @param {Record<string, unknown>} event */
    const send = (event) => {
        if (dc?.readyState === "open") dc.send(JSON.stringify(event));
    };
    const play = () => {
        if (audio !== null && remote !== null && audio.srcObject !== remote) audio.srcObject = remote;
    };
    /** Asks for a response now, if there's an opening; else at the next. */
    const speakSoon = () => {
        wantResponse = true;
        if (!responding && !youSpeaking) {
            wantResponse = false;
            // under way from the asking, so a second ask waits for it
            responding = true;
            send({ type: "response.create" });
        }
    };
    const close = () => {
        if (over) return;
        over = true;
        if (opening !== null) clearTimeout(opening);
        dc?.close();
        pc?.close();
        for (const track of mic?.getTracks() ?? []) track.stop();
        emit({ type: "closed" });
    };
    /** @param {Record<string, any>} event */
    const received = (event) => {
        switch (event.type) {
            case "response.created":
                responding = true;
                break;
            case "response.done":
                responding = false;
                if (wantResponse && !youSpeaking) speakSoon();
                break;
            case "input_audio_buffer.speech_started":
                youSpeaking = true;
                if (opening !== null) clearTimeout(opening);
                break;
            case "input_audio_buffer.speech_stopped":
                youSpeaking = false;
                // the reply the person's words start comes first; if none does, ours goes
                if (wantResponse) opening = setTimeout(() => !responding && wantResponse && speakSoon(), OPENING_MS);
                break;
            case "error":
                console.warn("OpenAI Realtime:", event.error ?? event);
                // a response asked for and refused never comes: the next ask may go
                responding = false;
                if (event.error?.code === "session_expired") {
                    emit({ type: "ended", why: "The call reached its time limit." });
                    close();
                }
                break;
        }
        for (const out of fromOpenAI(event)) emit(out);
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
            mic = await getUserMedia({ audio: true });
            if (over) return;
            const secret = await mintSecret(key, sessionConfig({ model, voice }), fetchImpl);
            if (over) return;
            const connection = peer();
            pc = connection;
            connection.ontrack = (e) => {
                remote = e.streams[0] ?? null;
                play();
            };
            for (const track of mic.getAudioTracks()) connection.addTrack(track, mic);
            const channel = connection.createDataChannel("oai-events");
            dc = channel;
            const opened = new Promise((resolve, reject) => {
                channel.addEventListener("open", () => resolve(undefined), { once: true });
                channel.addEventListener("close", () => reject(new OpenAIError("The call closed before it started.")), { once: true });
            });
            channel.addEventListener("message", (e) => {
                try {
                    received(JSON.parse(String(e.data)));
                } catch (error) {
                    console.warn("OpenAI Realtime: an event the studio couldn't read", error);
                }
            });
            channel.addEventListener("close", () => close());
            connection.addEventListener("connectionstatechange", () => {
                if (connection.connectionState === "failed" || connection.connectionState === "closed") close();
            });
            const offer = await connection.createOffer();
            await connection.setLocalDescription(offer);
            let answer;
            try {
                answer = await fetchImpl(`${OPENAI_API}/realtime/calls`, {
                    method: "POST",
                    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/sdp" },
                    body: offer.sdp,
                    credentials: "omit",
                });
            } catch {
                throw new OpenAIError("The studio couldn't reach OpenAI to start the call.");
            }
            if (!answer.ok) throw new OpenAIError(refusal(answer.status, await answer.json().catch(() => null)));
            await connection.setRemoteDescription({ type: "answer", sdp: await answer.text() });
            await opened;
            emit({ type: "connected" });
        },
        async disconnect() {
            close();
        },
        async note(kind, text, handOff = null) {
            const { items, speak } = noteItems(kind, text, handOff);
            for (const item of items) send({ type: "conversation.item.create", item });
            if (speak) speakSoon();
        },
        async respond(instructions) {
            send({ type: "conversation.item.create", item: noteItems("instruct", instructions).items[0] });
            speakSoon();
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

/** OpenAI's Realtime API, on the key, model and voice in the settings.
 *  @type {import("./calls.js").CallService} */
export const openaiService = {
    id: "openai",
    label: "OpenAI Realtime",
    open: (settings) => openaiChannel({ key: settings.openaiKey, model: settings.openaiModel || DEFAULT_MODEL, voice: settings.openaiVoice || VOICES[0] }),
};

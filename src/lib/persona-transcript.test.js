import { describe, expect, it } from "vitest";
import { MAX_LINES, applyEvent, withNote } from "./persona-transcript.js";

/** @param {Record<string, unknown>[]} events */
const replay = (events) => events.reduce(applyEvent, /** @type {import("./persona-transcript.js").Line[]} */ ([]));

const you = (delta) => ({ type: "session.input_transcript.delta", delta });
const settled = (transcript, event_id, more = {}) => ({ type: "session.input_transcript.done", transcript, event_id, ...more });
const persona = (delta) => ({ type: "session.output_transcript.delta", delta });
const replyEnd = (reason = "completed") => ({ type: "session.output_audio.done", reason });

describe("a call's transcript", () => {
    it("joins the person's live chunks, then settles them", () => {
        const live = replay([you("Make the"), you(" button blue")]);
        expect(live).toEqual([{ who: "you", text: "Make the button blue", live: true }]);
        const done = replay([you("Make the"), you(" button blue"), settled("Make the button blue.", "evt_1")]);
        expect(done).toEqual([{ who: "you", text: "Make the button blue.", live: false, id: "evt_1" }]);
    });

    it("joins the persona's chunks until its reply ends", () => {
        const lines = replay([settled("Hi.", "evt_1"), persona("I'll get"), persona(" the builder on that."), replyEnd()]);
        expect(lines).toEqual([
            { who: "you", text: "Hi.", live: false, id: "evt_1" },
            { who: "persona", text: "I'll get the builder on that.", live: false },
        ]);
    });

    it("marks a reply that stopped short", () => {
        expect(replay([persona("So the"), replyEnd("interrupted")])[0].cut).toBe(true);
        expect(replay([persona("So the"), replyEnd("revised")])[0].cut).toBe(true);
        expect(replay([persona("Done."), replyEnd("completed")])[0].cut).toBeUndefined();
        expect(replay([persona("Done."), replyEnd("something new")])[0]).toEqual({ who: "persona", text: "Done.", live: false });
    });

    it("starts a new line for each reply and each turn", () => {
        const lines = replay([persona("One."), replyEnd(), persona("Two."), replyEnd(), you("Three"), settled("Three.", "e3")]);
        expect(lines.map((line) => line.text)).toEqual(["One.", "Two.", "Three."]);
    });

    it("keeps the person talking over the persona apart from it", () => {
        const lines = replay([persona("Let me"), you("Wait"), replyEnd("interrupted"), settled("Wait, stop.", "e2"), persona("Sure.")]);
        expect(lines).toEqual([
            { who: "persona", text: "Let me", live: false, cut: true },
            { who: "you", text: "Wait, stop.", live: false, id: "e2" },
            { who: "persona", text: "Sure.", live: true },
        ]);
    });

    it("puts a later reading of a turn in the earlier one's place", () => {
        const lines = replay([
            you("Make it"),
            settled("Make it", "e1"),
            replyEnd(),
            you(" bigger"),
            settled("Make it bigger.", "e2", { replaces_event_id: "e1" }),
        ]);
        expect(lines).toEqual([{ who: "you", text: "Make it bigger.", live: false, id: "e2" }]);
    });

    it("drops a turn that settled as nothing", () => {
        expect(replay([you("uh"), settled("", "e1")])).toEqual([]);
        expect(replay([settled("  ", "e1")])).toEqual([]);
    });

    it("settles a turn whose chunks never came", () => {
        expect(replay([settled("Hello.", "e1")])).toEqual([{ who: "you", text: "Hello.", live: false, id: "e1" }]);
    });

    it("ends whatever was arriving when the call closes", () => {
        const lines = replay([persona("Goodb"), { type: "session.closed", reason: "end_call" }]);
        expect(lines).toEqual([{ who: "persona", text: "Goodb", live: false }]);
    });

    it("leaves the transcript as it was for other events", () => {
        const lines = replay([settled("Hi.", "e1")]);
        expect(applyEvent(lines, { type: "session.started" })).toBe(lines);
        expect(applyEvent(lines, persona(""))).toBe(lines);
        expect(applyEvent(lines, replyEnd())).toBe(lines);
    });

    it("keeps the latest lines of a long call", () => {
        const events = [];
        for (let i = 0; i < MAX_LINES + 5; i++) events.push(persona(`line ${i}`), replyEnd());
        const lines = replay(events);
        expect(lines).toHaveLength(MAX_LINES);
        expect(lines.at(-1)?.text).toBe(`line ${MAX_LINES + 4}`);
    });

    it("keeps notes of what the studio told the persona beside what was said", () => {
        const said = replay([{ type: "session.output_transcript.delta", delta: "Hi" }]);
        const noted = withNote(said, "commentary", "The builder says: done.");
        expect(noted.at(-1)).toEqual({ who: "note", kind: "commentary", text: "The builder says: done.", live: false });
        expect(withNote(said, "thinking", "")).toBe(said);
        // the persona's reply still arriving goes on after a note
        expect(applyEvent(noted, { type: "session.output_transcript.delta", delta: " there" })[0].text).toBe("Hi there");
    });
});

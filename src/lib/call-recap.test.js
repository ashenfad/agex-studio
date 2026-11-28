import { afterEach, describe, expect, it, vi } from "vitest";
import { NEW_SESSION, briefing, factsOf, fallbackSummary, forgetRecaps, recapFor, recapInput, summarize } from "./call-recap.js";

afterEach(() => {
    forgetRecaps();
});

/** @param {string} role @param {string} text */
const message = (role, text) => ({ role, parts: [{ kind: "text", text }] });

/** A run: what the person said, and what the agent answered. @param {string} asked @param {string} answered */
const run = (asked, answered) => /** @type {any} */ ({ runId: asked, status: "completed", messages: [message("user", asked), message("assistant", answered)] });

/** @param {Partial<import("./call-recap.js").RecapSession>} [over] */
function session(over = {}) {
    return /** @type {import("./call-recap.js").RecapSession} */ ({
        name: "s1",
        title: "Kitchen timer",
        runs: [run("Build a kitchen timer.", "Done: it counts down.\n\nMore below.")],
        folds: [],
        busy: false,
        live: [],
        ws: { head: "h1" },
        ...over,
    });
}

/** A model that answers `text`, counting its calls. @param {string} text */
function model(text) {
    return { provider: "openrouter.chat", doGenerate: vi.fn(async () => ({ content: [{ type: "text", text }] })) };
}

describe("a session's facts", () => {
    it("say whether it is new, and what a turn running now is doing", () => {
        expect(factsOf(session({ runs: [], title: "" }))).toEqual({ title: "a new session", fresh: true, working: null });
        const working = session({ busy: true, live: [{ kind: "text" }, { kind: "tool", name: "file_write", args: { path: "app/style.css" } }] });
        expect(factsOf(working)).toEqual({ title: "Kitchen timer", fresh: false, working: "writing the styles" });
        expect(briefing(factsOf(working), "A timer.")).toBe('About the session "Kitchen timer": A timer. The builder is writing the styles right now.');
        expect(briefing(factsOf(session({ runs: [] })), "ignored")).toBe(NEW_SESSION);
    });
});

describe("what the model reads", () => {
    it("is the latest fold, then the conversation's tail", () => {
        expect(recapInput(session())).toBe("user: Build a kitchen timer.\nassistant: Done: it counts down.\n\nMore below.");
        const folded = recapInput(session({ folds: [{ summary: "old" }, { summary: "A timer app, with sounds." }] }));
        expect(folded).toMatch(/^Earlier, in summary:\nA timer app, with sounds\.\n\nThe conversation since:\nuser: Build/);
    });
});

describe("a recap without the model", () => {
    it("is the person's last request and the agent's last words", () => {
        const voice = run("[via: voice call]\nSam: What shall we build?\nPerson: A clock, please.", "Your **clock** is ready.");
        expect(fallbackSummary(session({ runs: [run("A timer.", "Done."), voice] }))).toBe('The person last asked: "A clock, please.", and the builder answered: "Your clock is ready.".');
    });
});

describe("a recap", () => {
    it("asks nothing of the model for a new session", async () => {
        const m = model("unused");
        expect(await recapFor(session({ runs: [] }), { model: m })).toEqual({ fresh: true, text: NEW_SESSION });
        expect(m.doGenerate).not.toHaveBeenCalled();
    });

    it("is the model's few sentences, made speakable, kept for the session's head", async () => {
        const m = model("They're building a **kitchen timer**. It works; sounds are next.");
        const s = session();
        const first = await recapFor(s, { model: m });
        expect(first).toEqual({ fresh: false, text: 'About the session "Kitchen timer": They\'re building a kitchen timer. It works; sounds are next.' });
        await recapFor(s, { model: m });
        expect(m.doGenerate).toHaveBeenCalledOnce();
        // a new head, a new recap
        await recapFor(session({ ws: { head: "h2" } }), { model: m });
        expect(m.doGenerate).toHaveBeenCalledTimes(2);
    });

    it("tells what a turn running now is doing, whatever was kept", async () => {
        const m = model("A timer.");
        await recapFor(session(), { model: m });
        const busy = await recapFor(session({ busy: true, live: [{ kind: "tool", name: "test_app", args: {} }] }), { model: m });
        expect(busy.text).toBe('About the session "Kitchen timer": A timer. The builder is trying the app right now.');
    });

    it("goes without the model when it fails or is slow, and asks again next time", async () => {
        const failing = { provider: "x", doGenerate: vi.fn(async () => Promise.reject(new Error("no"))) };
        const fallback = 'About the session "Kitchen timer": The person last asked: "Build a kitchen timer.", and the builder answered: "Done: it counts down.".';
        expect((await recapFor(session(), { model: failing })).text).toBe(fallback);
        expect((await recapFor(session(), { model: failing })).text).toBe(fallback);
        expect(failing.doGenerate).toHaveBeenCalledTimes(2);
        const slow = { provider: "x", doGenerate: vi.fn(() => new Promise(() => {})) };
        expect((await recapFor(session(), { model: slow, timeoutMs: 5 })).text).toBe(fallback);
    });

    it("reads the end of the last call, not what the voice was told", async () => {
        const call = /** @type {any} */ ({
            id: "call-1",
            startedAt: 1,
            endedAt: 2,
            ended: "You hung up.",
            lines: [
                { who: "you", text: "Sounds next time." },
                { who: "note", kind: "thinking", text: "The builder is running code." },
                { who: "persona", text: "Sure, sounds next time." },
            ],
        });
        expect(recapInput(session(), call)).toMatch(/\n\nThe end of the last voice call about this session:\nperson: Sounds next time\.\nassistant: Sure, sounds next time\.$/);
        const m = model("A timer; sounds are next.");
        await recapFor(session({ lastCall: async () => call }), { model: m });
        expect(JSON.stringify(m.doGenerate.mock.calls[0])).toContain("person: Sounds next time.");
    });

    it("asks the model with little thought", async () => {
        const m = model("A timer.");
        expect(await summarize(m, "transcript", { thinking: "high" })).toBe("A timer.");
        expect(m.doGenerate).toHaveBeenCalledWith(expect.objectContaining({ reasoning: "low" }));
        await summarize(m, "transcript");
        expect(m.doGenerate).toHaveBeenLastCalledWith(expect.objectContaining({ reasoning: "none" }));
    });
});

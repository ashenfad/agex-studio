import { loadRun } from "agex-ts";
import { describe, expect, it } from "vitest";
import { sendFailure, sessionSummary } from "./contract.js";

// Structured cloning rejects callbacks. JSON also loses Error fields and
// other non-data payloads a local implementation could accidentally pass.
function roundTrip(value) {
    const copy = structuredClone(value);
    expect(JSON.parse(JSON.stringify(copy))).toStrictEqual(value);
    return copy;
}

describe("local Hub data", () => {
    it("projects the directory row without copying a live session", () => {
        const row = { name: "s-one", title: "Calendar", createdAt: 1, updatedAt: 2 };
        const session = { ...row, ws: { close() {} }, draft: "private" };
        const summary = sessionSummary(session);
        session.title = "Renamed";
        expect(roundTrip(summary)).toStrictEqual(row);
    });

    it("keeps a live snapshot and its deltas separate from the settled record", () => {
        /** @type {import("@agex-ts/world").TurnEvent[]} */
        const events = [
            { kind: "RunStarted", runId: "r1" },
            { kind: "TextDelta", text: "Hel" },
        ];
        /** @type {import("./contract.js").Observation[]} */
        const updates = [
            { type: "snapshot", live: { prompt: "Hi", events } },
            { type: "event", event: { kind: "TextDelta", text: "lo" } },
            { type: "ended", status: "completed", reply: "Hello", error: null },
        ];
        const history = loadRun({
            format: 1,
            runId: "r1",
            status: "completed",
            messages: [{ id: "m1", role: "assistant", parts: [{ kind: "text", text: "Hello" }] }],
        });
        const copy = roundTrip(updates);
        expect(copy[0].live.events).not.toBe(events);
        expect(loadRun(roundTrip(history))).toEqual(history);
    });

    it("preserves queue identity and reports cancellation independently of send", () => {
        /** @type {import("./contract.js").SendResult} */
        const queued = { type: "queued", id: "q.page.1" };
        /** @type {import("./contract.js").Observation} */
        const end = { type: "ended", status: "cancelled", reply: "", error: null };
        roundTrip([queued, end]);
    });

    it("only marks confirmed refusals as unsent, even with identical error text", () => {
        const cause = new Error("session closed", { cause: { private: true } });
        expect(roundTrip(sendFailure("not-sent", cause))).toStrictEqual({ type: "not-sent", message: cause.message });
        expect(roundTrip(sendFailure("error", cause))).toStrictEqual({ type: "error", message: cause.message });
    });
});

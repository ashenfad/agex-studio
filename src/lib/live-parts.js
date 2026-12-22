/**
 * A turn's live view: its parts in the order they streamed, a text or
 * a thinking part growing as its deltas arrive, and each tool call with
 * its result once it ends.
 *
 * @typedef {(
 *   | { kind: "text", text: string }
 *   | { kind: "thinking", text: string }
 *   | { kind: "tool", callId: string, name: string, args: Record<string, unknown>,
 *       result: string | null, isError: boolean }
 *   | { kind: "notes", notes: { kind: "principal" | "mechanism" | "event", label: string, text: string }[] }
 *   | { kind: "folded", summary: string }
 * )} LivePart
 */

/** Project both replayed and streaming events without repeating runtime
 *  side effects. Return the completed tool for the session's job refresh.
 *  @param {LivePart[]} parts
 *  @param {import("@agex-ts/world").TurnEvent} event */
export function appendPart(parts, event) {
    const last = parts.at(-1);
    switch (event.kind) {
        case "TextDelta":
        case "ThinkingDelta": {
            const kind = event.kind === "TextDelta" ? "text" : "thinking";
            if (last?.kind === kind) last.text += event.text;
            else parts.push({ kind, text: event.text });
            break;
        }
        case "ToolStarted":
            parts.push({ kind: "tool", callId: event.callId, name: event.name, args: { ...event.args }, result: null, isError: false });
            break;
        case "ToolEnded": {
            const tool = parts.find((p) => p.kind === "tool" && p.callId === event.callId);
            if (tool?.kind === "tool") {
                tool.result = event.result;
                tool.isError = event.isError;
                return tool;
            }
            break;
        }
        case "Delivered":
            parts.push({ kind: "notes", notes: event.notes.map((n) => ({ kind: n.kind, label: n.label, text: n.text })) });
            break;
        case "Compacted":
            parts.push({ kind: "folded", summary: event.summary ?? "" });
            break;
    }
}

/** How much the model's context holds, in tokens, when the event says.
 *  @param {import("@agex-ts/world").TurnEvent} event */
export function contextFrom(event) {
    if (event.kind === "Usage") return event.inputTokens;
    return event.kind === "Compacted" ? event.tokensAfter ?? null : null;
}

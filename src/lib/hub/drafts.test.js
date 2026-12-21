import { afterEach, expect, it, vi } from "vitest";
import { HubDrafts } from "./drafts.svelte.js";

afterEach(() => vi.unstubAllGlobals());

it("returns a refusal to its original composer even after reopening with storage blocked", async () => {
    vi.stubGlobal("sessionStorage", undefined);
    const drafts = new HubDrafts();
    const draft = drafts.get("hub", "one");
    draft.text = "first";
    const reply = Promise.withResolvers();
    const result = draft.send({ send: () => reply.promise });
    const other = drafts.get("hub", "two");
    other.text = "separate";
    const reopened = drafts.get("hub", "one");
    expect(reopened.sending).toBe(true);
    expect(reopened.text).toBe("");
    reopened.text = "next";
    reply.resolve({ type: "not-sent", message: "Session busy" });
    await result;
    expect(reopened.sending).toBe(false);
    expect(reopened.text).toBe("first\n\nnext");
    expect(other.text).toBe("separate");
    expect(drafts.get("another", "one").text).toBe("");
});

it("keeps later typing and never requeues an uncertain send", async () => {
    const draft = new HubDrafts().get("hub", "one");
    draft.text = "maybe accepted";
    const result = draft.send({ send: async () => ({ type: "error", message: "Disconnected" }) });
    draft.text = "more";
    await result;
    expect(draft.text).toBe("more");
    expect(draft.sending).toBe(false);
});

import { afterEach, expect, it, vi } from "vitest";
import { HubDrafts } from "./drafts.svelte.js";

afterEach(() => vi.unstubAllGlobals());

it("gives each session its own draft, and the same one again with storage blocked", () => {
    vi.stubGlobal("sessionStorage", undefined);
    const drafts = new HubDrafts();
    const draft = drafts.get("hub", "one");
    draft.text = "first";
    drafts.get("hub", "two").text = "separate";
    expect(drafts.get("hub", "one")).toBe(draft);
    expect(drafts.get("hub", "one").text).toBe("first");
    expect(drafts.get("another", "one").text).toBe("");
});

it("keeps the files attached with the words, over a reload", () => {
    const kept = new Map();
    vi.stubGlobal("sessionStorage", { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) });
    const draft = new HubDrafts().get("hub", "one");
    draft.text = "Chart it";
    draft.attached = ["/workspace/uploads/a.csv"];
    const again = new HubDrafts().get("hub", "one");
    expect([again.text, again.attached]).toEqual(["Chart it", ["/workspace/uploads/a.csv"]]);
    again.text = "";
    again.attached = [];
    expect(kept.size).toBe(0);
});

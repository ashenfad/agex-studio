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

// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adRules, rulesOf } from "./ad-rules.js";

let folder;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "ad-rules-")); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const block = (condition, rest) => ({ id: 7, priority: 10, action: { type: "block" }, condition, ...rest });
/** Each list, of so many rules. */
const lists = (count, name = "ad") => vi.fn(async () => Response.json(Array.from({ length: count }, (_, i) => block({ urlFilter: `||${name}${i}.example^` }))));

it("takes only what blocks a part of a page or lets it through", () => {
    expect(rulesOf([[
        block({ urlFilter: "||ads.example^" }),
        { priority: 30, action: { type: "allow" }, condition: { requestDomains: ["fine.example"], resourceTypes: ["script", "main_frame"] } },
        block({ urlFilter: "x", excludedResourceTypes: ["image"] }),
        // none of these
        block({ requestDomains: ["site.example"], resourceTypes: ["main_frame"] }),
        block({ urlFilter: "y", tabIds: [1] }),
        block({}),
        { action: { type: "redirect", redirect: { url: "https://elsewhere.example/" } }, condition: { urlFilter: "z" } },
        { action: { type: "modifyHeaders", responseHeaders: [] }, condition: { urlFilter: "z" } },
        null, "rule",
    ], "not a list"])).toEqual([
        { id: 1, priority: 30, action: { type: "allow" }, condition: { requestDomains: ["fine.example"], resourceTypes: ["script"] } },
        { id: 2, priority: 10, action: { type: "block" }, condition: { urlFilter: "||ads.example^" } },
        { id: 3, priority: 10, action: { type: "block" }, condition: { urlFilter: "x", excludedResourceTypes: ["image", "main_frame"] } },
    ]);
});

it("fetches the lists once, and again for the next start when they're a week old", async () => {
    const first = lists(300);
    const kept = await adRules(folder, { fetch: first });
    expect(JSON.parse(kept)).toHaveLength(1200);
    expect(first).toHaveBeenCalledTimes(4);
    const later = lists(400);
    expect(await adRules(folder, { fetch: later })).toBe(kept);
    expect(later).not.toHaveBeenCalled();
    const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    utimesSync(join(folder, "ad-rules.json"), old, old);
    expect(await adRules(folder, { fetch: later })).toBe(kept);
    await vi.waitFor(() => expect(JSON.parse(readFileSync(join(folder, "ad-rules.json"), "utf8"))).toHaveLength(1600));
});

it("does without them when they can't be had, and keeps the old over a bad answer", async () => {
    const warn = vi.fn();
    expect(await adRules(folder, { fetch: async () => { throw new Error("offline"); }, warn })).toBeNull();
    expect(await adRules(folder, { fetch: lists(3), warn })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    const kept = await adRules(folder, { fetch: lists(300), warn });
    const old = new Date(0);
    utimesSync(join(folder, "ad-rules.json"), old, old);
    expect(await adRules(folder, { fetch: async () => new Response("no", { status: 500 }), warn })).toBe(kept);
    expect(readFileSync(join(folder, "ad-rules.json"), "utf8")).toBe(kept);
});

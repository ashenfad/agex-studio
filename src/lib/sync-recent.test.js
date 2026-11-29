import { describe, expect, it } from "vitest";
import { RECENT_MS, RecentChanges } from "./sync-recent.js";

/** The repo's sessions as maps, by name. @param {string[]} live @param {string[]} archived */
const repo = (live, archived) => ({
    live: new Map(live.map((name) => [name, { name }])),
    archived: new Map(archived.map((name) => [name, { name }])),
});

describe("this device's recent changes to the sync repo", () => {
    it("keep a session just moved to the trash out of the repo's live sessions while its list lags", () => {
        const recent = new RecentChanges();
        recent.note("s1", "trash", 0);
        const lagging = repo(["s1", "s2"], []);
        recent.apply(lagging.live, lagging.archived, 1000);
        expect([...lagging.live.keys()]).toEqual(["s2"]);
        expect([...lagging.archived.keys()]).toEqual(["s1"]);
    });

    it("keep a session just restored out of the trash", () => {
        const recent = new RecentChanges();
        recent.note("s1", "live", 0);
        const lagging = repo([], ["s1"]);
        recent.apply(lagging.live, lagging.archived, 1000);
        expect([...lagging.live.keys()]).toEqual(["s1"]);
        expect([...lagging.archived.keys()]).toEqual([]);
    });

    it("keep a trash just emptied empty", () => {
        const recent = new RecentChanges();
        recent.note("s1", "gone", 0);
        const lagging = repo([], ["s1"]);
        recent.apply(lagging.live, lagging.archived, 1000);
        expect([...lagging.archived.keys()]).toEqual([]);
    });

    it("keep a session deleted, then emptied from the trash, gone while the list still shows it live", () => {
        const recent = new RecentChanges();
        recent.note("s1", "trash", 0);
        recent.note("s1", "gone", 500);
        const lagging = repo(["s1"], []);
        recent.apply(lagging.live, lagging.archived, 1000);
        expect([...lagging.live.keys()]).toEqual([]);
        expect([...lagging.archived.keys()]).toEqual([]);
        // still kept until the list agrees
        const again = repo(["s1"], []);
        recent.apply(again.live, again.archived, 2000);
        expect([...again.live.keys()]).toEqual([]);
    });

    it("let a change go once the repo agrees", () => {
        const recent = new RecentChanges();
        recent.note("s1", "trash", 0);
        const agreed = repo([], ["s1"]);
        recent.apply(agreed.live, agreed.archived, 1000);
        // the repo's word stands from then on, whatever it says
        const later = repo(["s1"], []);
        recent.apply(later.live, later.archived, 2000);
        expect([...later.live.keys()]).toEqual(["s1"]);
    });

    it("let a change go once it's too old", () => {
        const recent = new RecentChanges();
        recent.note("s1", "trash", 0);
        const stale = repo(["s1"], []);
        recent.apply(stale.live, stale.archived, RECENT_MS + 1);
        expect([...stale.live.keys()]).toEqual(["s1"]);
    });
});

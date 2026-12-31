// A session's pages, end to end: read, waited on, sent on and shot, in
// background tabs of the dev build in Chromium, with a page on localhost
// playing the studio.
//
//     pnpm extension:test

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DEV_EXTENSION_ID } from "../src/protocol.js";
import { build, launch } from "./harness.mjs";

const ext = fileURLToPath(new URL("..", import.meta.url));

describe("a session's pages", () => {
    /** @type {Awaited<ReturnType<typeof launch>>} */
    let browser;
    /** whether the server ever answered a request for the fixture `id` */
    const loaded = (id) => browser.served().some((r) => r.id === id);
    before(async () => {
        build("--dev");
        browser = await launch({ extension: `${ext}/dist/dev`, query: { ext: DEV_EXTENSION_ID, scenarios: "pages,blockers,twoTurns,loading" } });
    });
    after(() => browser?.close());

    it("reads a background tab's page as it renders in front, frames and all", async () => {
        const { first } = await browser.report("pages", 90_000);
        const o = first.value;
        assert.equal(o.version, 1);
        assert.equal(o.title, "Hotels in Lisbon", "the title, without the working mark");
        assert.equal(o.blocker, null);
        // drawn in an animation frame: a hidden tab never runs one
        assert.match(o.text, /^2 hotels$/m);
        assert.match(o.text, /^# Hotels in Lisbon$/m);
        // a heading that is the result's link keeps its ref
        assert.match(o.text, /^### \[\d+\] link "Casa Alfama"$/m);
    });

    it("takes two calls at once in a tab not yet worked in", async () => {
        const { first, together } = await browser.report("pages", 90_000);
        assert.equal(first.value?.version, 1, JSON.stringify(first.error));
        assert.equal(together, "image/jpeg");
    });

    it("gives what can be clicked or typed into a ref, with its state", async () => {
        const { text } = (await browser.report("pages", 90_000)).first.value;
        assert.match(text, /Destination \[\d+\] textbox "Destination" = "Lisbon"/);
        assert.match(text, /\[\d+\] select "Guests" = "2" \(options: 1 \| 2 \| 3\)/);
        assert.match(text, /\[\d+\] checkbox "Flexible dates" \(checked\)/);
        assert.match(text, /\[\d+\] button "Search"/);
        assert.match(text, /\[\d+\] button "Reserve"/);
    });

    it("joins inline text, drops photo carousels, and folds a run of alike lines", async () => {
        const { text } = (await browser.report("pages", 90_000)).first.value;
        assert.match(text, /\(383 reviews\)/);
        assert.match(text, /From 124 EUR a night/);
        assert.doesNotMatch(text, /Photo \d/);
        assert.match(text, /\[\d+\] button "Save to list" \(and 4 more like it\)/);
        // a card that is one link: its ref, then its text
        assert.match(text, /^\[\d+\] link:$/m);
    });

    it("versions each read, and cuts the text to maxChars", async () => {
        const { second } = await browser.report("pages", 90_000);
        assert.equal(second.value.version, 2);
        assert.equal(second.value.text.length, 200);
        assert.ok(second.value.cut > 200);
    });

    it("waits for text to show, and times out on what never does", async () => {
        const { rates, never, badSelector } = await browser.report("pages", 90_000);
        assert.ok(rates.value.ms >= 0, JSON.stringify(rates));
        assert.equal(never.error.code, "timeout");
        assert.equal(badSelector.error.code, "failed");
    });

    it("takes a screenshot of a background tab", async () => {
        const { shot } = await browser.report("pages", 90_000);
        assert.equal(shot.mime, "image/jpeg");
        assert.ok(shot.bytes > 1000, `${shot.bytes} bytes`);
    });

    it("goes to a granted page, and refuses one without a grant, or redirected to one", async () => {
        const { went, ungranted, redirected, afterBlock } = await browser.report("pages", 90_000);
        assert.match(went.value.url, /id=went$/);
        assert.equal(went.value.title, "site went");
        assert.equal(ungranted.error.code, "not-granted");
        assert.equal(redirected.error.code, "not-granted");
        assert.match(redirected.error.message, /localhost/);
        assert.equal(loaded("leak-goto"), false);
        assert.equal(loaded("leak-goto-redirect"), false);
        // reading the browser's page for the stopped load says so
        assert.match(afterBlock.value.blocked?.url ?? "", /id=leak-goto-redirect/);
    });

    it("works in a tab while a turn runs, and rests it when the turn ends", async () => {
        const { working, rested } = await browser.report("pages", 90_000);
        assert.equal(working, true);
        assert.equal(rested, false);
    });

    it("rests a tab only once no studio tab's turn runs", async () => {
        const r = await browser.report("twoTurns", 60_000);
        assert.deepEqual(r, { afterOne: true, stillOne: true, afterAll: false });
    });

    it("scrolls with the wheel, so a list that loads as it is scrolled loads, and says when there's more below", async () => {
        const r = await browser.report("loading", 90_000);
        assert.equal(r.first.hotels, 10);
        assert.ok(r.first.below > 0, `below: ${r.first.below}`);
        assert.ok(r.down.top > 0, "the page didn't move");
        assert.equal(r.all.hotels, 30);
        assert.equal(r.all.below, 0);
        assert.equal(r.badTo.error.code, "bad-request");
        // a turn of the wheel the page never got is made again, and isn't taken for the bottom
        assert.ok(r.swallowed[0].value?.top > 0, JSON.stringify(r.swallowed));
        assert.equal(r.swallowed[1].value?.below, 0, JSON.stringify(r.swallowed));
        // and one that scrolled something inside the page isn't
        assert.deepEqual(r.inside, ["1 turns", "1 turns"]);
    });

    it("waits, with settle, for a page that draws its results late", async () => {
        const r = await browser.report("loading", 90_000);
        assert.equal(r.early, true, "the first read was already the last state");
        assert.deepEqual(r.late, { text: true, settled: true });
    });

    it("refuses another session's tab", async () => {
        const { other } = await browser.report("pages", 90_000);
        assert.equal(other.error.code, "not-found");
    });

    it("says when a page is a CAPTCHA or a bot check", async () => {
        const { notice, slotted, ...r } = await browser.report("blockers", 60_000);
        // a challenge's badge, or a frame on a page with much else to read, isn't a blocker;
        // a challenge over such a page is
        assert.deepEqual(r, { captcha: "captcha", checking: "bot-check", hotel: null, badge: null, resort: null, overlay: "captcha", wall: "captcha" });
    });

    it("reads what a web component puts in its shadow root's slots", async () => {
        const { slotted } = await browser.report("blockers", 60_000);
        assert.match(slotted ?? "", /Courses\n# Disc golf near Corvallis\nWillamette Park: 18 holes, wooded\.\n\[1\] button "Directions"/, slotted);
    });

    it("reads a cookie notice after the page's own text, so a short read is the page", async () => {
        const { notice } = await browser.report("blockers", 60_000);
        assert.match(notice.short, /^# Rooms\nOcean view king/);
        assert.doesNotMatch(notice.short, /cookies/);
        assert.match(notice.whole, /\(a cookie or consent notice, over the page:\)\nWe and our partners use cookies[^\n]*\n\[\d+\] button "Accept all"/);
        // its controls are refs still, and a sticky header that links the privacy policy is the page's
        assert.equal(notice.accept, "button");
        assert.ok(notice.whole.indexOf('"Privacy Policy"') < notice.whole.indexOf("(a cookie or consent notice"), notice.whole);
        assert.ok(notice.whole.indexOf('"Cookie settings"') < notice.whole.indexOf("(a cookie or consent notice"), notice.whole);
    });
});

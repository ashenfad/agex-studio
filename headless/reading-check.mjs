// Where a chat opens and how it scrolls: at its end, or at a line before
// what came since the person last looked; the way back to the end; and a long
// chat's newest turns first, the rest drawn over them. And what
// another device starts, which shows here at once. A
// Hub with a scripted model, and a second device that writes to its chats.
// Loopback only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { step, use } from "./check/scripted.mjs";
import { shot, until, withStudio } from "./check/studio.mjs";

const long = "What there is to say about it, at some length. ".repeat(60);
/** What the working turn waits for: its second step, and its end. */
const goOn = [Promise.withResolvers(), Promise.withResolvers()];
let worked = 0;
/** Held until the turn another device started is to end. */
const elsewhere = Promise.withResolvers();
const model = new ScriptedProvider(async sent => {
    const [role, words] = sent.at(-1);
    if (role === "tool") {
        const work = sent.findLast(([role]) => role === "user")[1].startsWith("Work");
        if (work) {
            const step = worked++;
            await goOn[step].promise;
            if (step === 0) return use("file_write", { path: "more.txt", content: "More" });
        }
        return step({ text: (work ? "Worked. " : "") + long });
    }
    if (words === "Brief from afar") await elsewhere.promise;
    if (words.startsWith("Work")) return use("file_write", { path: "note.txt", content: "Noted" });
    if (/^(Short|Brief)/.test(words)) return step({ text: "Brief" });
    // Anything else asks for a session's name.
    return step({ text: words.startsWith("Long") ? long : "A name" });
});

/** What the Hub tells the page, held back while this is an array.
 *  @type {any[] | null} */
let held = null;
/** @type {(message: any) => void} */
let tell = () => {};
/** @param {MessagePort} port @param {(port: MessagePort) => () => void} serve */
function relay(port, serve) {
    const { port1, port2 } = new MessageChannel();
    tell = message => port.postMessage(message);
    port2.onmessage = ({ data }) => { if (held) held.push(data); else tell(data); };
    port.onmessage = ({ data }) => port2.postMessage(data);
    const stop = serve(port1);
    return () => { stop(); port2.close(); };
}

await withStudio({ model, serve: relay }, async ({ runtime, newPage, open }) => {
    // The other device.
    const { port1, port2 } = new MessageChannel();
    runtime.serve(port1);
    const other = new RemoteHub();
    await other.connect(port2);
    async function write(name, message) {
        await other.openSession(name);
        const ended = Promise.withResolvers();
        const leave = other.watch(name, ({ type }) => { if (type === "ended") ended.resolve(); });
        assert.equal((await other.send(name, message)).type, "started");
        await ended.promise;
        leave();
    }
    const [trip, brief] = [await other.createSession(), await other.createSession()];
    for (const n of [1, 2, 3]) await write(trip, "Long " + n);
    await write(brief, "Short");
    const many = await other.createSession();
    for (let n = 1; n <= 45; n++) await write(many, "Brief " + n);

    const page = await newPage({ viewport: { width: 900, height: 700 } });
    const list = page.locator(".messages");
    const line = list.getByRole("separator", { name: "New" });
    const toEnd = page.getByRole("button", { name: /Go to the end$/ });
    const row = title => page.locator("nav li button").filter({ hasText: title }).first();
    /** How far the view is from the chat's end. */
    const left = () => list.evaluate(el => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    const atEnd = () => until(async () => await left() < 5, "The chat wasn't at its end");
    /** Where an element's top is in the chat's view. */
    const top = async item => (await item.boundingBox()).y - (await list.boundingBox()).y;
    async function scrollUp() {
        await list.hover();
        await page.mouse.wheel(0, -900);
    }
    async function show(title, words) {
        await row(title).click();
        await list.getByText(words, { exact: true }).waitFor();
    }

    // A first look is at the end.
    await open(page);
    await show("Long 1", "Long 3");
    await atEnd();
    assert.equal(await line.count(), 0);
    assert.equal(await toEnd.count(), 0);

    // Scrolled up from it, there's a way back.
    await scrollUp();
    await toEnd.waitFor();
    assert.equal(await toEnd.getAttribute("aria-label"), "Go to the end");
    await toEnd.click();
    await atEnd();
    await toEnd.waitFor({ state: "detached" });

    // What another device wrote since starts at the line, until it's read.
    await show("Short", "Short");
    await write(trip, "Long 4");
    await write(trip, "Long 5");
    await show("Long 1", "Long 5");
    await line.waitFor();
    await until(async () => { const y = await top(line); return y > 20 && y < 120; }, "The new part wasn't at the top");
    const first = list.getByText("Long 4", { exact: true });
    assert.ok(await top(first) > await top(line) && await top(list.getByText("Long 3", { exact: true })) < await top(line));
    assert.ok(await left() > 300);
    await shot(page, "new-line");
    await toEnd.click();
    await atEnd();
    assert.equal(await line.count(), 1, "the line went while they read");
    await show("Short", "Short");
    await show("Long 1", "Long 5");
    await atEnd();
    assert.equal(await line.count(), 0, "what was read was new again");

    // Left while a turn works: the line comes after the step they saw.
    const message = page.getByLabel("Message", { exact: true });
    await message.fill("Work on it");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await list.getByText("Wrote").waitFor();
    await scrollUp();
    await page.getByRole("button", { name: "Working. Go to the end" }).waitFor();
    await shot(page, "to-end");
    await toEnd.click();
    await atEnd();
    await show("Short", "Short");
    goOn[0].resolve();
    await until(() => worked === 2, "The turn never went on");

    // Back while it still works: what it did meanwhile is there already,
    // with nothing more from the Hub.
    await page.waitForTimeout(300);
    held = [];
    await row("Long 1").click();
    await list.getByText("more.txt").waitFor({ timeout: 3000 });
    await line.waitFor();
    assert.ok(await top(list.getByText("note.txt").last()) < await top(line));
    assert.ok(await top(list.getByText("more.txt")) > await top(line));
    await shot(page, "still-working");
    held.forEach(tell);
    held = null;
    await atEnd();
    await show("Short", "Short");
    goOn[1].resolve();
    await until(async () => (await other.getRuns(trip)).at(-1).messages.some(({ parts }) => parts.some(({ text }) => text?.startsWith("Worked."))), "The turn never ended");
    await show("Long 1", "Work on it");
    await line.waitFor();
    assert.ok(await top(list.getByText("Wrote").last()) < await top(line));
    assert.ok(await top(list.getByText(/^Worked\./)) > await top(line));
    await shot(page, "new-in-turn");

    // Another device starts a turn in the one not shown. It's marked well
    // before this page would ask, and its turn is there when it opens.
    const dot = page.locator("nav li").filter({ hasText: "Short" }).locator(".dot.working");
    await other.send(brief, "Brief from afar");
    await dot.waitFor({ timeout: 3000 });
    await page.waitForTimeout(500);
    held = [];
    await row("Short").click();
    await list.getByText("Brief from afar", { exact: true }).waitFor({ timeout: 3000 });
    held.forEach(tell);
    held = null;
    await show("Long 1", "Work on it");
    elsewhere.resolve();
    await dot.waitFor({ state: "detached", timeout: 3000 });

    // Sending goes to the end, and what's above has been read.
    await message.fill("Short");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await line.waitFor({ state: "detached" });
    const turns = list.locator("[data-run]");
    await until(async () => await turns.count() === 7, "The turn never ended");
    await list.getByText("Brief").waitFor();
    await atEnd();

    // The same for a page out of sight.
    const hide = hidden => page.evaluate(hidden => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await hide(true);
    await write(trip, "Long 6");
    await until(async () => await turns.count() === 8, "The hidden page never had the turn");
    assert.equal(await line.count(), 0);
    await hide(false);
    await line.waitFor();
    await until(async () => { const y = await top(line); return y > 20 && y < 120; }, "The page came back somewhere else");

    // A long one opens with its newest, and has the rest soon after.
    await page.evaluate(() => {
        window.drawn = [];
        new MutationObserver(() => {
            if (document.querySelector(".messages")?.textContent.includes("Brief 45")) window.drawn.push(document.querySelectorAll("[data-run]").length);
        }).observe(document.body, { childList: true, subtree: true });
    });
    await show("Brief 1", "Brief 45");
    await until(async () => await turns.count() === 45, "The rest were never drawn");
    assert.equal(await page.evaluate(() => window.drawn[0]), 30);
    await atEnd();
    await list.getByText("Brief 1", { exact: true }).waitFor();

    // They're drawn over what's being read, which stays where it is.
    await show("Short", "Short");
    await write(many, "Long 7");
    await page.evaluate(() => { window.idle = window.requestIdleCallback; window.waiting = []; window.requestIdleCallback = fn => window.waiting.push(fn); });
    await show("Brief 1", "Long 7");
    await line.waitFor();
    await until(async () => { const y = await top(line); return y > 20 && y < 120; }, "The new part wasn't at the top");
    // The copy here may have opened before the new one came.
    assert.ok([30, 31].includes(await turns.count()));
    const place = await top(line);
    await page.evaluate(() => { window.requestIdleCallback = window.idle; for (const fn of window.waiting) window.idle(fn); });
    await until(async () => await turns.count() === 46, "The rest were never drawn");
    assert.ok(Math.abs(await top(line) - place) < 2, `what was read moved: ${place}, ${await top(line)}`);
    await page.setViewportSize({ width: 390, height: 780 });
    await shot(page, "phone");
    other.disconnect();
    console.log("Where a chat opens, what's new in it, the way to its end, and a long one's turns passed.");
});

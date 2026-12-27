// Where a chat opens and how it scrolls: at its end, or at a line before
// what came since the person last looked; and the way back to the end. A
// Hub with a scripted model, and a second device that writes to its chats.
// Loopback only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { step, use } from "./check/scripted.mjs";
import { shot, until, withStudio } from "./check/studio.mjs";

const long = "What there is to say about it, at some length. ".repeat(60);
/** Held until the working turn is to go on. */
let goOn = Promise.withResolvers();
const model = new ScriptedProvider(async sent => {
    const [role, words] = sent.at(-1);
    if (role === "tool") {
        const work = sent.findLast(([role]) => role === "user")[1].startsWith("Work");
        if (work) await goOn.promise;
        return step({ text: (work ? "Worked. " : "") + long });
    }
    if (words.startsWith("Work")) return use("file_write", { path: "note.txt", content: "Noted" });
    if (words.startsWith("Short")) return step({ text: "Brief" });
    // Anything else asks for a session's name.
    return step({ text: words.startsWith("Long") ? long : "A name" });
});

await withStudio({ model }, async ({ runtime, newPage, open }) => {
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
    goOn.resolve();
    await until(async () => (await other.getRuns(trip)).at(-1).messages.some(({ parts }) => parts.some(({ text }) => text?.startsWith("Worked."))), "The turn never ended");
    await show("Long 1", "Work on it");
    await line.waitFor();
    assert.ok(await top(list.getByText("Wrote").last()) < await top(line));
    assert.ok(await top(list.getByText(/^Worked\./)) > await top(line));
    await shot(page, "new-in-turn");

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
    other.disconnect();
    console.log("Where a chat opens, what's new in it, and the way to its end passed.");
});

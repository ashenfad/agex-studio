// In the shipped Studio connected to a Hub: a
// delegate, an agent task, a call going on in the background, and
// messages sent while a turn runs.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { step, use } from "./check/scripted.mjs";
import { download, withStudio } from "./check/studio.mjs";

const TASK = "const say = agex.task({ name: 'say', instructions: 'Say it', params: {}, returns: { type: 'string' } })\nconsole.log('task said ' + await say({}))";
const NAP = "await new Promise(r => setTimeout(r, 6000))\nawait fs.writeFile('nap.txt', 'slept well')\nconsole.log('slept')";
/** Lets the delegate answer. */
const gate = Promise.withResolvers();
/** Lets the second delegate answer, and the call in the background end. */
const later = Promise.withResolvers();
/** Lets the turn end that the person left. */
const away = Promise.withResolvers();
const seen = [];
const model = new ScriptedProvider(async sent => {
    const told = sent.filter(([r]) => r !== "system"), text = told.map(([, t]) => t).join("\n"), last = told.at(-1)[1];
    seen.push(last);
    if (sent.some(([r, t]) => r === "user" && t.includes("you are a delegate of"))) {
        if (text.includes("Look again")) { await later.promise; return step({ text: "Four now." }); }
        await gate.promise;
        return step({ text: "Three red ones." });
    }
    if (last.includes("delegate home.lookout")) return step({ text: "The lookout found four." });
    if (last.includes("Send a lookout")) return use("terminal", { command: "ws-sessions ask --name lookout 'Look again'" });
    if (text.includes("Say it") && !text.includes("Use a task")) return use("run_ts", { code: "await task.success('hi there')" });
    if (last.includes("delegate home.scout")) return step({ text: "The scout found three." });
    if (last.includes("Ask the scout")) return use("terminal", { command: "ws-sessions ask --name scout 'Count them'" });
    if (last.includes("Use a task")) return use("run_ts", { code: TASK });
    if (last.includes("task said")) return step({ text: "Task: " + last.match(/task said .*/)[0] });
    if (last.includes("What takes so long")) return step({ text: "Still napping." });
    if (last.includes("Take a nap")) return use("run_ts", { code: NAP });
    if (last.includes("slept well")) return step({ text: "It slept." });
    if (last.includes("slept")) return use("terminal", { command: "cat nap.txt; ws-ps" });
    if (last.includes("Hold")) { await new Promise(r => setTimeout(r, 4000)); return step({ text: "Held." }); }
    if (last.includes("Take your time")) { await away.promise; return step({ text: "Done." }); }
    return step({ text: "ok: " + last.slice(0, 60) });
});
const seed = async store => { const home = await store.open("home"); await home.commit({}); await home.close(); };

await withStudio({ model, worker: true, seed }, async ({ newPage, open }) => {
    const page = await newPage();
    const button = name => page.getByRole("button", { name, exact: true });
    const say = async text => { await page.getByLabel("Message", { exact: true }).fill(text); await button("Send").click(); };
    await open(page);
    await download(page, "home");

    // A delegate at work, followed live, then its answer waking the chat.
    await say("Ask the scout");
    const card = page.locator(".strip .card", { hasText: "scout" });
    await card.waitFor();
    await card.click();
    await page.getByText("A delegate: working, read-only").waitFor();
    await page.getByText("Count them").first().waitFor();
    gate.resolve();
    await page.getByText("Three red ones.").waitFor();
    await page.getByText("A delegate: its transcript, read-only").waitFor();
    await page.getByRole("button", { name: /back to/ }).click();
    await page.getByText("The scout found three.").waitFor();

    // An agent task, run by code the Hub's browser runs.
    await say("Use a task");
    await page.getByText("Task: task said hi there").waitFor();

    // A call left running once the person speaks over it.
    await say("Take a nap");
    await button("Stop").waitFor(); await page.waitForTimeout(700);
    await say("What takes so long");
    await page.getByText(/Queued · reaches/).waitFor();
    await page.getByText("in the background: 1 running").waitFor();
    await page.getByText("Still napping.").waitFor();
    await page.getByText("It slept.").waitFor({ timeout: 20000 });
    await page.getByText("in the background: 1 running").waitFor({ state: "hidden" });

    // A message taken back before the turn reached it.
    await say("Hold"); await button("Stop").waitFor(); await say("Not this");
    await button("Take it back").click();
    await page.waitForFunction(() => document.querySelector("textarea").value === "Not this");
    await page.getByText("Held.").waitFor();
    assert.ok(!seen.some(t => t.includes("Not this")));

    // Its row says it's at work after the person goes to another session, and once it's done.
    const marker = (page, name) => page.locator("nav li", { hasText: "Ask the scout" }).getByRole("img", { name });
    await say("Take your time"); await button("Stop").waitFor();
    await button("+ New session").click();
    await page.locator("nav li.current", { hasText: "New session" }).waitFor();
    await marker(page, "Working…").waitFor();
    // A page opened since hears it from the Hub alone.
    const other = await newPage();
    await open(other);
    await download(other, "Ask the scout");
    await other.getByRole("button", { name: "+ New session", exact: true }).click();
    await marker(other, "Working…").waitFor();
    assert.equal(await marker(page, "Working…").count(), 1);
    away.resolve();
    await marker(page, "Finished while you were away").waitFor({ timeout: 20000 });
    assert.equal(await marker(page, "Working…").count(), 0);

    // The same while only a delegate works, on screen and off.
    await page.locator("nav li", { hasText: "Ask the scout" }).getByText("Ask the scout").click();
    await say("Send a lookout");
    await page.locator(".strip .card", { hasText: "lookout" }).waitFor();
    await button("Stop").waitFor({ state: "hidden" });
    await marker(page, "Working…").waitFor();
    await page.locator("nav li", { hasText: "New session" }).first().getByText("New session").click();
    await marker(other, "Working…").waitFor({ timeout: 20000 });
    assert.equal(await marker(page, "Working…").count(), 1);
    later.resolve();
    await marker(page, "Finished while you were away").waitFor({ timeout: 20000 });
    console.log("A delegate, a task, a background call, a withdrawn message and the list's markers passed.");
}).catch(error => {
    console.log("The model last saw", seen.slice(-4));
    throw error;
});

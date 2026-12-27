// What Studio's own chat, schedules and settings do
// for a Hub's session: approve, stop, resume, control a schedule, and
// forget the Hub. A scripted model, loopback only.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { step, use } from "./check/scripted.mjs";
import { download, shot, showSide, withStudio } from "./check/studio.mjs";

const ask = domain => use("request_sites", { domains: [domain], why: "Read the status" });
const model = new ScriptedProvider([
    ask("example.org"), step({ text: "Approved and read" }), ask("example.com"),
    step({ fail: "provider" }), step({ text: "Carried on" }),
    ask("example.net"), use("book", {}), step({ text: "Booked" }), step({ fail: "provider" }),
]);
/** A step on a page that commits, as the Hub's browser asks about one. */
const book = ({ ws, asks }) => ({
    name: "book", description: "Book the room", parameters: { type: "object", properties: {} }, summary: () => "book",
    call: async (_args, { signal }) => {
        const yes = await asks.confirm(ws.session, { step: 'Click button "Reserve"', title: "Book a room", url: "https://example.org/form" }, signal);
        return { text: yes ? "Reserved." : "Declined.", images: [], isError: false };
    },
});
async function seed(store) {
    const home = await store.open("home");
    // Due once a year, so it only runs when asked.
    await home.files.write("cron/yearly.cron", "# home=home since=2026-03-01T00:00Z\n0 0 1 1 * echo ran >> /workspace/ran.txt\n");
    await home.commit({});
    await home.close();
}

await withStudio({ model, seed, hub: { browser: { tools: about => [book(about)] } } }, async ({ runtime, newPage, open }) => {
    const page = await newPage();
    const button = name => page.getByRole("button", { name, exact: true });
    const text = value => page.getByText(value, { exact: true });
    const message = page.getByLabel("Message", { exact: true });
    const settings = page.getByRole("dialog", { name: "Settings" });

    await open(page);
    await download(page, "home");

    // The agent waits for an answer, and a message for its next step.
    await message.fill("Check the status");
    await button("Send").click();
    await button("Allow it").waitFor();
    await message.fill("Next idea");
    await message.press("Enter");
    await page.getByText(/^Queued · reaches the agent/).waitFor();
    await page.waitForFunction(() => document.querySelector("textarea")?.value === "");
    await button("Allow it").click();
    await text("Approved and read").waitFor();
    assert.equal(model.seen.length, 2);
    assert.match(JSON.stringify(model.seen[1]), /Next idea/);

    // Stop a waiting turn. Its question goes with it.
    await message.fill("Another idea");
    await button("Send").click();
    await button("Allow it").waitFor();
    await button("Stop").click();
    await button("Allow it").waitFor({ state: "hidden" });
    await message.fill("Still here");
    await page.waitForFunction(() => !document.querySelector('[aria-label="Send"]')?.disabled);
    assert.equal(model.seen.length, 3);

    // A turn cut short holds new messages until it's resumed.
    await button("Send").click();
    await button("Resume it").waitFor({ timeout: 40000 });
    await page.getByText("Resume the last turn or set it aside first.").waitFor();
    await shot(page, "resume");
    await button("Resume it").click();
    await text("Carried on").waitFor();
    await button("Resume it").waitFor({ state: "hidden" });

    // Declined, the agent goes on. A step that commits is asked about by name.
    await message.fill("Book a room");
    await button("Send").click();
    await page.getByText("example.net").first().waitFor();
    await button("Not now").click();
    await page.getByText('Click button "Reserve"').waitFor();
    await page.getByText("https://example.org/form").waitFor();
    await button("Yes, do it").click();
    await text("Booked").waitFor();
    assert.match(JSON.stringify(model.seen.at(-2)), /Owner declined example\.net/);
    assert.match(JSON.stringify(model.seen.at(-1)), /Reserved\./);

    // A turn cut short can be set aside too, and nothing runs again.
    await message.fill("One more");
    await button("Send").click();
    await button("Set it aside").waitFor({ timeout: 40000 });
    const asked = model.seen.length;
    await button("Set it aside").click();
    await button("Set it aside").waitFor({ state: "hidden" });
    assert.equal(model.seen.length, asked);

    // A schedule is held and let go on the Hub. Its command comes from the copy.
    await showSide(page);
    await page.getByRole("tab", { name: "Schedules" }).click();
    const row = page.getByRole("group", { name: "yearly" });
    await row.getByRole("button", { name: "Pause" }).click();
    await row.getByRole("button", { name: "Resume" }).waitFor();
    assert.ok(await row.getByRole("button", { name: "Run now" }).isDisabled());
    await row.getByRole("button", { name: "Resume" }).click();
    await row.getByRole("button", { name: "Pause" }).waitFor();
    await row.getByRole("button", { name: "Run now" }).click();
    await page.getByRole("tab", { name: /^Files/ }).click();
    await button("ran.txt").waitFor();
    await page.getByRole("tab", { name: "Schedules" }).click();
    await page.getByRole("button", { name: /yearly/ }).first().click();
    await page.getByText(/echo ran/).first().waitFor();

    // Every session's background work, from Settings.
    await button("Settings").click();
    await button("Pause all background work").click();
    await button("Resume all background work").waitFor();
    await page.keyboard.press("Escape");
    await page.getByText(/All background work on the Hub is paused/).waitFor();
    assert.ok(await row.getByRole("button", { name: "Run now" }).isDisabled());
    // A file the Hub can't read is named. Paused, it doesn't wake the agent.
    const { ws } = runtime.studio.opened("home");
    await ws.files.write("cron/broken.cron", "every so often\n");
    await ws.commit({});
    await page.getByText(/This schedule file isn’t valid/).waitFor();
    await ws.files.remove("cron/broken.cron");
    await ws.commit({});
    await page.getByText(/This schedule file isn’t valid/).waitFor({ state: "hidden" });
    await button("Settings").click();
    await button("Resume all background work").click();
    await button("Pause all background work").waitFor();

    // Forgetting takes the copies too, and leaves the Hub alone.
    await button("Forget Hub…").click();
    await settings.getByText(/also removes the downloaded session from this device/).waitFor();
    await button("Forget Hub").click();
    // What's left is this browser's own sessions, with the Hub gone from the menu.
    await message.waitFor();
    await page.getByTitle("Where these sessions run").click();
    await page.getByRole("button", { name: /Connect a Hub/ }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("agex-connected-hub") || null), null);
    assert.ok((await runtime.studio.hub.getRuns("home")).length >= 2);
    console.log("Approval, a held message, Stop, Resume, schedules, background pause and forgetting the Hub passed.");
});

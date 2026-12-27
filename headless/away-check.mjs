// A turn with nobody watching: asked on one device, allowed from
// another, and finished with neither there. Then one a schedule started,
// which goes on without an answer. The worker, the session's
// database, the browser an app is tested in and a scheduled command are
// the Hub's real ones. A scripted model, loopback only.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ScriptedProvider } from "agex-ts";
import { serveApps } from "./apps/apps-page.mjs";
import { createManagedBrowser } from "./browser/index.js";
import { step, use } from "./check/scripted.mjs";
import { chrome, download, shot, showSide, withStudio } from "./check/studio.mjs";

const code = `
    await db.query("CREATE TABLE checks (id INTEGER PRIMARY KEY, name TEXT)")
    await db.query("INSERT INTO checks VALUES (1, 'Calendar')")
    await fs.write("app/index.html", \`<h1></h1><script type="module">
        const kv = agex.kvStore();
        await kv.set("seen", new Uint8Array([7]));
        await agex.db.query("INSERT INTO checks VALUES (2, 'A test')");
        const { rows } = await agex.db.query("SELECT count(*) AS n FROM checks");
        document.querySelector("h1").textContent = "Calendar " + rows[0].n + " " + (await kv.get("seen"))[0] + " " + await getCacheValue("mood") + " " + (await (await fetch("place.json")).json()).name;
    </script>\`)
    await fs.write("app/place.json", JSON.stringify({ name: "Lisbon" }))
    await cache.set("mood", "sunny")
    return 42
`;
const steps = [
    use("request_sites", { domains: ["example.org"], why: "Check the documentation" }),
    // What a model writes is formatting to Studio, never the page's own.
    { ...use("run_ts", { code }), thinking: "Grouped thought ![pixel](https://example.org/test) <button>Unsafe</button>" },
    use("test_app", { actions: [{ waitUntil: "document.querySelector('h1').textContent" }, { read: "h1" }, { screenshot: true }] }),
    step({ text: 'Saved the calendar. <style>body{display:none}</style><img src="/test">' }),
    use("request_sites", { domains: ["example.com"], why: "Collect the news" }),
    use("request_sites", { domains: ["example.net"], why: "Collect more news" }),
    step({ text: "I couldn't reach example.com or example.net." }),
];
const reached = Promise.withResolvers();
const release = Promise.withResolvers();
let calls = 0;
const model = new ScriptedProvider(async () => {
    const index = calls++;
    if (index === 3) {
        reached.resolve();
        await release.promise;
    }
    return steps[index];
});
async function seed(store) {
    const home = await store.open("home");
    await home.files.write("cron/probe.cron", `# home=home since=2020-01-01T00:00Z
@at 2099-01-01T00:00:00Z run-ts -e 'console.log(6 * 7)' > scheduled.txt
`);
    await home.commit({});
    await home.close();
}

const browser = createManagedBrowser({ executablePath: chrome, serveApps });
try {
    await withStudio({ model, seed, worker: true, hub: { browser, scheduling: { patience: 300 } } }, async ({ storage, runtime, hangUp, newPage, open }) => {
        const device = async title => {
            const page = await newPage();
            await open(page);
            await download(page, title);
            return page;
        };
        const leave = page => page.context().close();
        const named = (page, name) => page.getByRole("button", { name, exact: true });

        const first = await device("home");
        await first.getByLabel("Message", { exact: true }).fill("Create a calendar");
        await named(first, "Send").click();
        await named(first, "Allow it").waitFor();
        await leave(first);
        assert.equal(calls, 1);

        const second = await device("home");
        await named(second, "Allow it").click();
        await reached.promise;
        await leave(second);
        release.resolve();
        const runs = () => runtime.studio.hub.getRuns("home");
        for (let tries = 0; (await runs()).at(-1)?.status !== "completed" && tries < 400; tries++) await delay(50);

        const [run] = await runs();
        assert.equal(run?.status, "completed");
        const results = run.messages.flatMap(({ parts }) => parts).filter(({ kind }) => kind === "tool_result");
        assert.deepEqual(results.map(({ name }) => name), ["request_sites", "run_ts", "test_app"]);
        for (const result of results) assert.ok(!result.isError, result.content);
        assert.match(results[1].content, /42/);
        assert.match(results[2].content, /Calendar 2 7 sunny Lisbon/);
        assert.ok(results[2].images.length, results[2].content);
        // The app was tested on a copy of the database, gone with the test.
        const db = await runtime.apps.database("home");
        assert.deepEqual((await db.query("SELECT name FROM checks")).rows.map(({ name }) => name), ["Calendar"]);
        assert.deepEqual(await readdir(join(storage.directory, "databases", ".tests")), []);

        // One nobody started asks, and goes on without an answer.
        const chat = runtime.studio.opened("home");
        await chat.session.inbox.putSchedule("Collect the news", { origin: "probe", fire: "news", final: true });
        await chat.checkWake();
        for (let tries = 0; (await runs()).length < 2 && tries < 400; tries++) await delay(50);
        assert.equal((await runs()).at(-1).status, "completed");
        assert.match(JSON.stringify(model.seen.at(-1)), /Nobody answered/);

        const third = await device("Create a calendar");
        await third.getByText(/^Saved the calendar\./).waitFor();
        assert.equal(calls, 7);
        await third.getByRole("heading", { name: "Your agent asked to open a site while you were away" }).waitFor();
        await shot(third, "missed");
        await third.locator(".ask", { hasText: "example.com" }).getByRole("button", { name: "Allow it" }).click();
        await third.locator(".ask", { hasText: "example.net" }).getByRole("button", { name: "Not now" }).click({ timeout: 5000 });
        await third.locator(".ask").waitFor({ state: "hidden" });
        assert.equal((await runs()).length, 2);
        await showSide(third);
        await third.getByRole("tab", { name: "Schedules" }).click();
        const probe = third.getByRole("group", { name: "probe" });
        await probe.getByRole("button", { name: "Run now" }).click();
        await third.getByRole("tab", { name: /^Files/ }).click();
        await named(third, "scheduled.txt").waitFor();
        assert.equal((await runtime.studio.opened("home").ws.files.readText("scheduled.txt")).trim(), "42");
        assert.equal(calls, 7);

        // The chat reads on without the Hub, and keeps what was being typed.
        await third.getByLabel("Message", { exact: true }).fill("Unsent");
        await hangUp();
        await third.waitForFunction(() => document.querySelector('[aria-label="Send"]')?.disabled);
        assert.equal(await third.getByLabel("Message", { exact: true }).inputValue(), "Unsent");
        await third.getByRole("button", { name: /tested the app/ }).click();
        await third.getByRole("button", { name: /Thought/ }).click();
        await third.getByText(/Grouped thought/).waitFor();
        assert.equal(await third.locator(".markdown :is(img, style, button)").count(), 0);
        console.log("Approval from another device, a turn nobody watched, its worker, database and app test, a site nobody allowed in time, and a scheduled command passed.");
    });
} finally {
    release.resolve();
    await browser.close();
}

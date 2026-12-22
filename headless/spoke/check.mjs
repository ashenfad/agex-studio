// Exercise the actual development UI, Hub protocol and loopback bridge.
// A deterministic session makes stop and reattachment observable.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { PortHost } from "../../src/lib/hub/port-host.js";
import { listenHub } from "../transport/server.mjs";

let emit;
let sends = 0;
const runs = [];
const decisions = [];
const questions = ["first", "second"].map((id) => ({
    id, kind: "sites", hostOnly: false, domains: [id + ".example.org"], why: "Look up a page",
}));
questions.push({ id: "third", kind: "confirm", hostOnly: false, step: 'Click button "Reserve"', title: "Book a room", url: "https://example.org/form" });
const capabilities = ["sessions", "turns", "recovery", "approvals"];
const actions = [];
let globalPaused = false;
let remaining = 0;
let held = false;
let revision = "v1";
const running = Promise.withResolvers();
const controls = {
    schedules: async (name) => ({
        globalPaused,
        budget: { left: remaining, capacity: 10, nextAt: 1800000000000 },
        schedules: [{
            name: "report", revision, home: name, paused: true, state: "paused", held,
            when: revision === "v1" ? "@daily" : "@weekly", tz: "UTC",
            last: { state: "ok", due: 1799900000 },
        }],
        errors: [{ path: "cron/broken.cron" }],
    }),
    async controlSchedule(name, job, rev, action) {
        actions.push([name, job, rev, action]);
        if (rev === "v1") {
            revision = "v2";
            throw new Error("The schedule changed.");
        }
        if (action === "run") return running.promise;
        held = action === "pause";
        if (held) running.resolve({ state: "killed" });
        return null;
    },
    async pauseBackground(name, paused) {
        actions.push([name, paused]);
        globalPaused = paused;
        return null;
    },
    approvals: async () => questions.slice(0, 1),
    answer: async (name, id, allowed) => {
        assert.equal(questions[0]?.id, id);
        decisions.push([name, id, allowed]);
        questions.shift();
    },
};
const session = { name: "home", title: "Home" };
const chat = { ws: {} };
const hub = {
    listSessions: async () => [session, { name: "missing", title: "Removed" }],
    openSession: async (name) => {
        if (name !== session.name) throw new Error("Session removed");
        return session;
    },
    getRuns: async () => runs,
    watch(_name, listener) {
        emit = listener;
        return () => {};
    },
    async sendTracked(_name, prompt) {
        ++sends;
        emit({ type: "started", prompt });
        emit({ type: "event", event: { kind: "RunStarted", runId: "r1" } });
        emit({ type: "event", event: { kind: "TextDelta", text: "In progress" } });
        return { type: "started", runId: "r1" };
    },
    async resume(name, id) {
        assert.deepEqual([name, id], ["home", "r2"]);
        emit({ type: "started", prompt: "Resuming" });
        emit({ type: "event", event: { kind: "RunStarted", runId: id } });
        return { type: "started", runId: id };
    },
    async abandon(name, id) {
        assert.deepEqual([name, id], ["home", "r2"]);
        runs.at(-1).status = "cancelled";
        emit({ type: "ended", status: "cancelled", reply: "", error: null });
    },
    async stop() {
        const message = { id: "m", role: "assistant", parts: [{ kind: "text", text: "Stopped and saved" }] };
        runs.push({ runId: "r1", status: "cancelled", messages: [message] });
        emit({ type: "ended", status: "cancelled", reply: "", error: null });
    },
};

const vite = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
let browser, server, host;
try {
    await vite.listen();
    host = new PortHost({ hub, opened: () => chat, beingDeleted: () => false }, { controls });
    const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
    const token = crypto.randomUUID();
    server = await listenHub({ origin, token, serve: (port) => host.serve(port, capabilities) });
    browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROME });
    const page = await browser.newPage();
    page.on("pageerror", (error) => console.error(error));
    page.setDefaultTimeout(10000);
    await page.goto(origin + "/headless/spoke/");
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    const connect = async () => {
        await page.getByLabel("Hub URL").fill(server.url);
        await page.getByLabel("Token").fill(token);
        await click("Connect");
        await page.getByLabel("Session").waitFor();
        assert.equal(page.url(), origin + "/headless/spoke/");
        assert.equal(await page.evaluate(secret => JSON.stringify([sessionStorage, localStorage]).includes(secret), token), false);
    };
    await connect();
    await page.getByLabel("Session").selectOption("missing");
    await page.getByText("Session removed").waitFor();
    assert.equal(await page.getByLabel("Session").inputValue(), session.name);
    await page.getByLabel("Message").fill("Test prompt");
    await click("Send");
    await page.getByText("In progress").waitFor();
    await page.getByText("first.example.org").waitFor();
    assert.equal(await page.getByText("Schedules", { exact: true }).count(), 0);
    await click("Disconnect");
    capabilities.push("schedules", "background");
    await connect();
    await page.getByText("In progress").waitFor();
    await page.getByText("first.example.org").waitFor();
    assert.deepEqual(decisions, []);
    await click("Not now");
    await page.getByText("second.example.org").waitFor();
    await click("Allow it");
    await page.getByText("second.example.org").waitFor({ state: "hidden" });
    await page.getByText('Click button "Reserve"').waitFor();
    await page.getByText("https://example.org/form").waitFor();
    await click("Yes, do it");
    await page.getByText('Click button "Reserve"').waitFor({ state: "hidden" });
    assert.deepEqual(decisions, [["home", "first", false], ["home", "second", true], ["home", "third", true]]);
    await click("Stop");
    await page.getByText("Stopped and saved").waitFor();
    assert.equal(sends, 1);
    runs.push({ runId: "r2", status: "interrupted", messages: [] });
    const interrupted = { type: "ended", status: "interrupted", reply: "", error: null };
    emit(interrupted);
    await page.getByText(/external actions may have completed/).waitFor();
    await click("Resume");
    // The preceding warning also contains "before resuming". Wait for
    // the new live turn before interrupting it a second time.
    await page.locator("article").getByText("Resuming", { exact: true }).waitFor();
    emit(interrupted);
    await click("Abandon");
    await page.getByText("cancelled · r2").waitFor();
    assert.equal(sends, 1);
    await page.getByText("Schedules", { exact: true }).click();
    await page.getByText("0/10 starts left").waitFor();
    await page.getByText("cron/broken.cron").waitFor();
    const report = page.getByRole("group", { name: "report" });
    await report.getByText("Paused in the schedule file").waitFor();
    await report.getByText(/Last run · ok/).waitFor();
    const run = report.getByRole("button", { name: "Run now" });
    await run.click();
    await page.getByText(/The schedule changed/).waitFor();
    await report.getByText("@weekly").waitFor();
    // A depleted allowance and a file pause still permit a manual check.
    await run.click();
    await report.getByText("Running…").waitFor();
    await click("Pause on Hub");
    await report.getByText("Paused by the owner").waitFor();
    await page.getByText(/Manual run killed/).waitFor();
    assert.ok(await run.isDisabled());
    await click("Resume on Hub");
    await report.getByText("Paused by the owner").waitFor({ state: "hidden" });
    await click("Pause all background work");
    await page.getByText("Hub paused").waitFor();
    assert.ok(await run.isDisabled());
    await click("Disconnect");
    await connect();
    await page.getByText("Hub paused").waitFor();
    await page.getByText("Schedules", { exact: true }).click();
    await click("Resume all background work");
    await page.getByText("Hub paused").waitFor({ state: "hidden" });
    await report.getByText("Paused in the schedule file").waitFor();
    await run.click({ trial: true });
    // An allowance change from elsewhere reaches an idle Spoke with
    // no new commands or turns.
    remaining = 3;
    await page.getByText("3/10 starts left").waitFor();
    assert.deepEqual(actions, [
        ["home", "report", "v1", "run"], ["home", "report", "v2", "run"],
        ["home", "report", "v2", "pause"], ["home", "report", "v2", "resume"],
        ["home", true], ["home", false],
    ]);
    await server.close();
    await page.getByText(/Connection lost/).waitFor();
    // The replica also renders thinking nested inside groups of tool
    // calls. Only formatting can cross from its Markdown into Studio.
    await page.evaluate(async () => (await import("./replica-fixture.js")).mountReplica());
    const replica = page.locator("aside");
    await replica.getByText(/Stored reply/).waitFor();
    await replica.getByRole("button", { name: "Thought" }).click();
    await replica.getByText(/Grouped thought/).waitFor();
    assert.equal(await replica.locator(".markdown :is(img, style, button)").count(), 0);
    assert.equal(await replica.getByLabel("Message").inputValue(), "Unsent");
    assert.ok(await replica.getByRole("button", { name: "Send" }).isDisabled());
    console.log("Development Spoke connected, watched, reattached, stopped, recovered and controlled Hub schedules.");
} finally {
    await browser?.close();
    await server?.close();
    host?.close();
    await vite.close();
}

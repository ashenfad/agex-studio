import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, runFire, scheduleCommands } from "@agex-ts/world";
import { Policy, ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { Allowance } from "../src/lib/allowance.js";
import { scheduledRunner } from "./delegates.mjs";

const due = 1767225600;
const answer = (text = "", tool_calls = []) => ({ kind: "model", text, thinking: "", tool_calls, fail: "", input_tokens: 0 });
const factory = vi.fn(() => { throw new Error("Managed worker unavailable"); });

async function fixture(command, steps, capacity = 1, worker = { target: "browser", factory }) {
    const store = await Store.open(new Memory());
    const home = await store.open("home", { profile: {
        code: { worker }, commands: scheduleCommands({ timezone: "UTC" }),
    } });
    onTestFinished(() => home.close());
    await home.files.write("cron/check.cron", `# home=home since=2020-01-01T00:00Z\n@hourly ${command}\n`);
    const model = new ScriptedProvider(steps);
    const budget = new Allowance({ capacity });
    const runner = scheduledRunner({ model, allowance(name) {
        expect(name).toBe("home");
        return budget;
    } });
    const fire = (options) => runFire(home, "check", { now: due, scheduledRunner: runner, ...options });
    return { home, budget, model, fire, runner: runner(home, { name: "check" }) };
}

it("replenishes hourly, keeps fractional progress, caps idle time and refills on owner input", () => {
    let now = 100;
    const hour = 3_600_000;
    const budget = new Allowance({ now: () => now });
    expect(budget.status()).toEqual({ capacity: 10, left: 10, nextAt: null });
    for (let i = 0; i < 10; i++) expect(budget.take()).toBe(true);
    now += hour - 1;
    expect(budget.take()).toBe(false);
    expect(budget.status().nextAt).toBe(100 + hour);
    now += 1 + hour / 2;
    expect(budget.take()).toBe(true);
    expect(budget.status()).toEqual({ capacity: 10, left: 0, nextAt: 100 + 2 * hour });
    now += 20 * hour;
    expect(budget.status().left).toBe(10);
    expect(budget.take()).toBe(true);
    expect(budget.status().nextAt).toBe(now + hour);
    budget.heard();
    expect(budget.status()).toEqual({ capacity: 10, left: 10, nextAt: null });
});

it("charges a quiet reply, rejects an exhausted delegate and still runs ordinary checks", async () => {
    const { home, fire, budget, model } = await fixture(
        "ws-sessions ask --wait --allow-nothing --raw check", [answer("NOTHING\nFine")],
    );
    expect((await home.terminal("ws-cron run check")).stderr).toContain("command not found");
    expect(budget.status().left).toBe(1);
    expect(await fire()).toMatchObject({ state: "ok", wake: false });
    expect(budget.take()).toBe(false);
    const retry = await fire({ now: due + 3600 });
    expect(retry.state).toBe("failed");
    expect(retry.outputTail).toContain("allowance exhausted");
    expect(model.seen).toHaveLength(1);
    await home.files.write("cron/check.cron", "# home=home since=2020-01-01T00:00Z\n@hourly echo ok\n");
    expect((await fire({ now: due + 7200 })).state).toBe("ok");
});

it("charges every delegate start in a manual fire including resume", async () => {
    const { fire, budget, model } = await fixture(
        "ws-sessions ask --name scout --wait first && ws-sessions ask --wait --resume scout second",
        [answer("One"), answer("Two")], 2,
    );
    const result = await fire({ manual: true });
    expect(result.state, result.outputTail).toBe("ok");
    expect(model.seen).toHaveLength(2);
    expect(budget.take()).toBe(false);
});

it("shares the last start with concurrent delegates and wakes, even on cancellation", async () => {
    const started = Promise.withResolvers();
    const { budget, runner, model } = await fixture("true", () => {
        started.resolve();
        return new Promise(() => {});
    });
    const stop = new AbortController();
    const options = { signal: stop.signal };
    const first = runner.run("home.first", "one", options);
    await expect(runner.run("home.second", "two", options)).rejects.toThrow("allowance exhausted");
    expect(budget.take()).toBe(false);
    await started.promise;
    stop.abort();
    await expect(first).resolves.toMatchObject({ status: "failed" });
    expect(budget.take()).toBe(false);
    expect(model.seen).toHaveLength(1);
});

it("checks a new hold before a running command can start another delegate", async () => {
    const { home, model, budget } = await fixture("true", []);
    let paused = false;
    const runner = scheduledRunner({
        model, allowance: () => budget, hold: () => paused ? "Paused on Hub" : null,
    })(home, { name: "check" });
    paused = true;
    await expect(runner.run("home.first", "check", { signal: new AbortController().signal }))
        .rejects.toThrow("Paused on Hub");
    expect(budget.status().left).toBe(1);
    expect(model.seen).toHaveLength(0);
});

it("refuses an unmanaged worker before admission", async () => {
    const { fire, budget, model } = await fixture("ws-sessions ask --wait work", [], 1, { target: "node" });
    const result = await fire();
    expect(result.state).toBe("failed");
    expect(result.outputTail).toContain("managed Chromium");
    expect(budget.status().left).toBe(1);
    expect(model.seen).toHaveLength(0);
});

it("keeps the managed worker without carrying over schedule commands or nested delegation", async () => {
    const { fire, model } = await fixture("ws-sessions ask --wait check", [
        answer("", [
            { name: "terminal", args: { command: "ws-sessions ask nested" } },
            { name: "terminal", args: { command: "ws-cron ls" } },
            { name: "run_ts", args: { code: "return 1" } },
        ]),
        answer("Done"),
    ]);
    const result = await fire();
    expect(result.state, result.outputTail).toBe("ok");
    expect(factory).toHaveBeenCalledOnce();
    const messages = model.seen[1].flatMap(m => m.parts).filter(p => p.kind === "tool_result");
    expect(messages[0].content).toContain("command not found");
    expect(messages[1].content).toContain("command not found");
    expect(messages[2].content).toContain("Managed worker unavailable");
});

it("selects once per ask from home with the child's affinity and preserves budget on failed selection", async () => {
    const { home, budget, model } = await fixture("true", [], 2);
    const first = new ScriptedProvider([
        answer("", [{ name: "terminal", args: { command: "echo check" } }]), answer("one"),
    ]);
    const second = new ScriptedProvider([answer("two")]);
    const modelFor = vi.fn()
        .mockImplementationOnce(() => { throw new Error("Provider unavailable"); })
        .mockReturnValueOnce(first).mockReturnValueOnce(second);
    const runner = scheduledRunner({ model, modelFor, allowance: () => budget })(home, { name: "check" });
    const ask = task => runner.run("home.scout", task, { signal: new AbortController().signal });
    await expect(ask("check")).rejects.toThrow("Provider unavailable");
    expect(budget.status().left).toBe(2);
    expect(await ask("check")).toBe("one");
    expect(await ask("continue")).toBe("two");
    expect(modelFor.mock.calls).toEqual(Array(3).fill(["home", "home.scout"]));
    expect(first.seen).toHaveLength(2);
    expect(second.seen[0].flatMap(m => m.parts).map(p => p.text)).toContain("one");
    expect(model.seen).toHaveLength(0);
    expect(budget.status().left).toBe(0);
});

it("folds a long check within its run", async () => {
    const { home, budget } = await fixture("true", []);
    const echo = (word, input_tokens) => ({
        ...answer("", [{ name: "terminal", args: { command: `echo ${word}` } }]), input_tokens,
    });
    const model = new ScriptedProvider([echo("FIRST", 100), echo("SECOND", 5000), answer("SUMMARY"), answer("done")]);
    const runner = scheduledRunner({ model, compaction: new Policy(1000), allowance: () => budget })(home, { name: "check" });
    expect(await runner.run("home.scout", "check", { signal: new AbortController().signal })).toBe("done");
    expect(model.seen).toHaveLength(4);
    expect(model.seen[3].flatMap(m => m.parts).map(p => p.text ?? "").join("\n")).toContain("SUMMARY");
});

it("shows the workspaces of delegates at work", async () => {
    const store = await Store.open(new Memory());
    const home = await store.open("home", { profile: { code: { worker: { target: "browser", factory } } } });
    onTestFinished(() => home.close());
    const open = new Set();
    let seen;
    const model = new ScriptedProvider(() => {
        seen = [...open].map(ws => ws.session);
        return answer("Fine.");
    });
    const runner = scheduledRunner({ model, allowance: () => new Allowance(), open })(home, { name: "check" });
    expect(await runner.run("home.first", "one", { signal: new AbortController().signal })).toBe("Fine.");
    expect(seen).toEqual(["home.first"]);
    expect(open.size).toBe(0);
});

it("holds an unavailable model before opening a scheduled delegate or spending a start", async () => {
    const { home, budget } = await fixture("echo ok", []);
    const modelFor = vi.fn();
    const runner = scheduledRunner({ modelReady: () => false, modelFor, allowance: () => budget });
    await expect(runner(home, { name: "check" }).run("home.child", "check", { signal: new AbortController().signal }))
        .rejects.toThrow(/unavailable/);
    expect(modelFor).not.toHaveBeenCalled();
    expect(budget.status().left).toBe(1);
});

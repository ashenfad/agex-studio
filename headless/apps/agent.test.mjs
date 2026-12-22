import { ScriptedProvider } from "agex-ts";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { expect, it, vi } from "vitest";
import { RATE } from "../../src/lib/app-meter.js";
import { settleFork } from "../../src/lib/store.js";
import { HubAppAgent } from "./agent.mjs";

const messages = [{ id: "m", role: "user", parts: [{ kind: "text", text: "hi" }] }];

async function setup({ source, spec = "openrouter:some/model" } = {}) {
    const store = await Store.open(new Memory());
    const ws = await store.open("home");
    await settleFork(ws, { title: "Home", createdAt: 1, updatedAt: 1 }, source, "test");
    await ws.close();
    let now = 1e6;
    const model = new ScriptedProvider(() => ({ kind: "model", text: "Hello", thinking: "", tool_calls: [], fail: "", input_tokens: 1 }));
    const modelFor = vi.fn(() => model);
    const agent = new HubAppAgent({ store, worker: null, modelFor, modelOf: () => spec, now: () => now });
    const asked = [];
    agent.watch("home", question => asked.push(question?.kind ?? null));
    const call = (signal = new AbortController().signal) => {
        const events = [];
        return agent.model("home", { messages, tools: [] }, { signal, onEvent: e => events.push(e.kind) }).then(() => events);
    };
    return { agent, asked, call, modelFor, wait: ms => { now += ms; } };
}

it("runs the owner's own app at once, on its session's model", async () => {
    const { asked, call, modelFor } = await setup();
    expect(await call()).toContain("Reply");
    expect(modelFor).toHaveBeenCalledWith("home", "home:app");
    expect(asked).toEqual([null]);
});

it("asks before an app from elsewhere uses the model, once", async () => {
    const { agent, asked, call, modelFor } = await setup({ source: { kind: "bundle", name: "x" } });
    const first = call();
    await vi.waitFor(() => expect(asked.at(-1)).toBe("allow"));
    expect(modelFor).not.toHaveBeenCalled();
    agent.answer("home", false);
    await expect(first).rejects.toThrow(/stopped/);
    await expect(call()).rejects.toThrow(/stopped/);
    expect(asked.at(-1)).toBe("stopped");
    agent.answer("home", true);
    await call();
    await call();
    expect(asked.at(-1)).toBe(null);
});

it("pauses an app that calls too often until the person says, and a closed app's question goes", async () => {
    const { agent, asked, call, modelFor, wait } = await setup();
    await Promise.all(Array.from({ length: RATE.modelCalls }, () => call()));
    const stop = new AbortController();
    const held = call(stop.signal);
    await vi.waitFor(() => expect(asked.at(-1)).toBe("pause"));
    stop.abort(new Error("closed"));
    await expect(held).rejects.toThrow("closed");
    expect(asked.at(-1)).toBe(null);
    const next = call();
    await vi.waitFor(() => expect(asked.at(-1)).toBe("pause"));
    expect(modelFor).toHaveBeenCalledTimes(RATE.modelCalls);
    agent.answer("home", true);
    await next;
    wait(RATE.windowMs);
    await call();
    expect(asked.at(-1)).toBe(null);
});

it("refuses to spend a ChatGPT plan on an app", async () => {
    const { call, modelFor } = await setup({ spec: "chatgpt:gpt" });
    await expect(call()).rejects.toThrow(/ChatGPT plan/);
    expect(modelFor).not.toHaveBeenCalled();
});

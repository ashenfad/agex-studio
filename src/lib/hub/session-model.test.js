// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { SessionModel } from "./session-model.svelte.js";

const original = {
    providers: [{ id: "openrouter", label: "OpenRouter", models: ["one/base:free"] }],
    defaultModel: "openrouter:one/base:free", current: "openrouter:one/base:free", available: true, revision: "one",
};
const updated = { ...original, current: "compatible:mine:large", revision: "two" };
beforeEach(() => localStorage.clear());

function setup(fields = {}) {
    const remote = {
        capabilities: ["models", "catalog"],
        modelOptions: vi.fn(async () => original),
        chooseModel: vi.fn(async () => updated),
        modelList: vi.fn(async () => [{ id: "a" }]),
        ...fields,
    };
    const session = { name: "chat", remote, offline: "", busy: false };
    const hub = { id: "desk", sessions: [{ name: "chat" }, { name: "other" }] };
    return { remote, session, hub, model: new SessionModel(session, hub) };
}

it("changes the model from the choice it last saw, and has it before the next connection", async () => {
    const { remote, session, hub, model } = setup();
    expect(model.current).toBe("");
    await model.refresh();
    expect([model.current, model.available, model.why]).toEqual([original.current, true, ""]);
    await model.choose(updated.current);
    expect(remote.chooseModel).toHaveBeenCalledWith("chat", updated.current, "one", expect.any(String));
    expect(model.current).toBe(updated.current);

    const later = new SessionModel({ ...session, remote: null, offline: "Offline" }, hub);
    expect(later.current).toBe(updated.current);
    expect(later.why).toMatch(/^Reconnect/);
    expect(new SessionModel(session, { ...hub, id: "elsewhere" }).current).toBe("");
    // A session gone from the Hub is forgotten.
    const other = new SessionModel({ ...session, name: "other" }, { ...hub, sessions: [{ name: "other" }] });
    await other.refresh();
    expect(JSON.parse(localStorage.getItem("agex-hub-models"))).toEqual({ hub: "desk", models: { other: original.current } });
});

it("reads back a change that failed, which may have been made", async () => {
    const { remote, model } = setup();
    await model.refresh();
    remote.chooseModel.mockRejectedValue(new Error("The model choice changed. Refresh and try again."));
    remote.modelOptions.mockResolvedValue({ ...original, current: "openrouter:theirs", revision: "three" });
    await expect(model.choose(updated.current)).rejects.toThrow("changed somewhere else");
    expect(model.current).toBe("openrouter:theirs");
    remote.chooseModel.mockRejectedValue(new Error("Hub disconnected"));
    remote.modelOptions.mockResolvedValue(updated);
    await model.choose(updated.current);
    expect(model.current).toBe(updated.current);
});

it("drops a check that a change overtook", async () => {
    const { remote, model } = setup();
    await model.refresh();
    const slow = Promise.withResolvers();
    remote.modelOptions.mockReturnValueOnce(slow.promise);
    const checking = model.refresh();
    await model.choose(updated.current);
    slow.resolve(original);
    await checking;
    expect(model.current).toBe(updated.current);
});

it("waits for a turn, and says when the Hub can't run it", async () => {
    const { session, model } = setup({ modelOptions: async () => ({ ...original, available: false }) });
    await model.refresh();
    expect(model.available).toBe(false);
    session.busy = true;
    expect(model.why).toMatch(/once this turn ends/);
    session.busy = false;
    session.remote.capabilities = ["turns"];
    expect(model.why).toMatch(/doesn’t let/);
});

it("asks for a provider's list once a connection, and again after a failure", async () => {
    const { remote, session, model } = setup();
    remote.modelList.mockRejectedValueOnce(new Error("HTTP 500"));
    await expect(model.list("openrouter")).rejects.toThrow("HTTP 500");
    expect(await model.list("openrouter")).toEqual([{ id: "a" }]);
    await model.list("openrouter");
    expect(remote.modelList).toHaveBeenCalledTimes(2);
    session.remote.capabilities = ["models"];
    expect(await model.list("openrouter")).toEqual([]);
});

it("asks the current Hub for fresh ChatGPT choices without changing a stale selection", async () => {
    const { remote, model } = setup({ capabilities: ["models", "catalog", "chatgpt"],
        modelOptions: async () => ({ ...original, current: "chatgpt:previous" }) });
    await model.refresh();
    expect(await model.list("chatgpt")).toEqual([{ id: "a" }]);
    remote.modelList.mockResolvedValueOnce([{ id: "b" }]);
    expect(await model.list("chatgpt")).toEqual([{ id: "b" }]);
    expect(model.current).toBe("chatgpt:previous");
    expect(remote.chooseModel).not.toHaveBeenCalled();
});

it("distinguishes a pin from inheritance on readback and hides reset on older Hubs", async () => {
    const { remote, model } = setup();
    await model.refresh();
    expect(model.inherited).toBeUndefined();
    await expect(model.choose(null)).rejects.toThrow(/cannot reset/);
    remote.modelOptions.mockResolvedValue({ ...original, inherited: true });
    await model.refresh();
    remote.chooseModel.mockRejectedValue(new Error("The model choice changed. Refresh and try again."));
    await expect(model.choose(original.current)).rejects.toThrow(/changed somewhere else/);
    remote.chooseModel.mockResolvedValue({ ...original, inherited: false });
    await model.choose(original.current);
    expect(model.inherited).toBe(false);
    remote.chooseModel.mockRejectedValue(new Error("Disconnected"));
    await model.choose(null);
    expect(remote.chooseModel).toHaveBeenLastCalledWith("chat", null, original.revision, expect.any(String));
    expect(model.inherited).toBe(true);
});

it("reads window limits after catalog discovery and gates edits on Hub support", async () => {
    const folding = { defaultBudget: 150000, override: null, effective: 150000, window: null };
    const { model, remote } = setup({
        modelOptions: vi.fn(async () => ({ ...original, folding })),
        chooseFold: vi.fn(async () => ({ ...original, folding: { ...folding, override: 0, effective: 0 } })),
    });
    await model.refresh();
    expect(model.folding).toBeUndefined();
    await expect(model.chooseFold(0)).rejects.toThrow(/unavailable/);
    remote.capabilities.push("autoFold");
    remote.modelList.mockResolvedValueOnce([{ id: "one/base:free", context: 32000 }]);
    remote.modelOptions.mockResolvedValueOnce({ ...original, folding: { ...folding, effective: 24000, window: 32000 } });
    await model.list("openrouter");
    expect(model.folding.effective).toBe(24000);
    await model.chooseFold(0);
    expect(remote.chooseFold).toHaveBeenCalledWith("chat", 0, original.revision, expect.any(String));
    expect(model.folding.override).toBe(0);
});

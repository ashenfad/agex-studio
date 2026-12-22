import { expect, it, vi } from "vitest";
import { SessionModel } from "./session-model.svelte.js";

const original = {
    providers: [
        { id: "openrouter", label: "OpenRouter", models: ["one/base:free"] },
        { id: "compatible", label: "Local", models: [] },
    ],
    defaultModel: "openrouter:one/base:free",
    current: "openrouter:one/base:free",
    available: true,
    revision: "one",
};
const updated = { ...original, current: "compatible:mine:large", revision: "two" };

async function setup(options = original) {
    const hub = {
        modelOptions: vi.fn().mockResolvedValue(options),
        chooseModel: vi.fn().mockResolvedValue(updated),
    };
    const view = new SessionModel(hub, "chat");
    await view.refresh();
    expect(hub.modelOptions).toHaveBeenCalledWith("chat");
    view.edit();
    return { view, hub };
}

it("splits only the provider prefix and only saves a valid explicit change", async () => {
    const { view, hub } = await setup();
    expect(view.draft.model).toBe("one/base:free");
    await view.save();
    view.draft.provider = "unknown";
    await view.save();
    view.draft.provider = "compatible";
    view.draft.model = "https://example.com";
    expect(view.invalid).toBe(true);
    await view.save();
    expect(hub.chooseModel).not.toHaveBeenCalled();
    view.draft.model = " mine:large ";
    await Promise.all([view.save(), view.save()]);
    expect(hub.chooseModel).toHaveBeenCalledTimes(1);
    expect(hub.chooseModel).toHaveBeenCalledWith("chat", updated.current, original.revision, expect.any(String));
    expect(view.options).toEqual(updated);
    expect(view.draft).toBeNull();
});

it("does not select a replacement when a provider disappears", async () => {
    const { view, hub } = await setup({ ...original, current: "lost:old", available: false });
    expect(view.draft.provider).toBe("");
    expect(view.draft.model).toBe("");
    await view.save();
    expect(hub.chooseModel).not.toHaveBeenCalled();
    view.draft.provider = "compatible";
    view.draft.model = "new";
    expect(view.canSave).toBe(true);
});

it("shows other devices’ changes without rebasing an open edit onto a new revision", async () => {
    const { view, hub } = await setup();
    view.draft.model = "two/custom";
    hub.modelOptions.mockResolvedValue(updated);
    await view.refresh();
    expect(view.options).toEqual(updated);
    expect(view.draft.model).toBe("two/custom");
    expect(view.stale).toBe(true);
    await view.save();
    expect(hub.chooseModel).not.toHaveBeenCalled();
    view.draft.revision = view.options.revision;
    expect(view.canSave).toBe(true);
});

it("discards a poll started before a write and stops working on disconnect", async () => {
    const { view, hub } = await setup();
    const poll = Promise.withResolvers();
    hub.modelOptions.mockReturnValueOnce(poll.promise);
    const pending = view.refresh();
    view.draft.provider = "compatible";
    view.draft.model = "mine:large";
    await view.save();
    poll.resolve(original);
    await pending;
    expect(view.options).toEqual(updated);
    view.edit();
    view.draft.model = "small";
    view.close();
    await view.save();
    await view.refresh();
    expect(hub.chooseModel).toHaveBeenCalledTimes(1);
    expect(hub.modelOptions).toHaveBeenCalledTimes(2);
});

it("keeps a refused edit and verifies the choice before allowing an explicit retry", async () => {
    const { view, hub } = await setup();
    view.draft.model = "other";
    hub.chooseModel.mockRejectedValueOnce(new Error("Session busy"));
    hub.modelOptions.mockRejectedValueOnce(new Error("Offline"));
    await view.save();
    expect(view.problem).toBe("Session busy");
    expect(view.readError).toBe("Offline");
    expect(view.draft.model).toBe("other");
    await view.save();
    await view.refresh();
    expect(hub.chooseModel).toHaveBeenCalledTimes(1);
    expect(view.readError).toBe("");
    expect(view.canSave).toBe(true);
});

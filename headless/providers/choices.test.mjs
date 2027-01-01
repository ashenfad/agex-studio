import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { openChoices } from "./choices.mjs";

const local = { id: "local", label: "Local", models: ["base"] };
const remote = { id: "remote", label: "Remote", models: ["other"] };

function setup() {
    const directory = mkdtempSync(join(tmpdir(), "hub-models-"));
    let choices;
    function close() {
        choices?.close();
        choices = null;
    }
    onTestFinished(() => {
        close();
        rmSync(directory, { recursive: true });
    });
    function open(defaultModel = "local:base", providers = [local, remote]) {
        close();
        const model = vi.fn((spec, session) => ({ spec, session }));
        choices = openChoices(directory, {
            defaultModel, model, canWake: () => true,
            providers: providers.map(p => ({ ...p, apiKey: "private" })),
            supports: spec => providers.some(p => spec.startsWith(p.id + ":")),
        });
        return { ...choices, model };
    }
    return { open, close, file: join(directory, "models.sqlite") };
}

it("keeps choices per chat and passes the actual conversation to the adapter", () => {
    const { open } = setup();
    const { modelFor, chooseModel, modelOptions } = open();
    const original = modelOptions("a");
    expect(original).toEqual({
        providers: [local, remote], defaultModel: "local:base",
        folding: { defaultBudget: 0, override: null, window: null, effective: 0 },
        current: "local:base", inherited: true, revision: expect.any(String), available: true,
    });
    const other = modelOptions("b");
    expect(() => chooseModel("b", "remote:other", original.revision)).toThrow(/changed/);
    const selected = chooseModel("a", "remote:custom:free", original.revision);
    expect(selected.current).toBe("remote:custom:free");
    expect(modelOptions("b")).toEqual(other);
    expect(modelFor("b")).toEqual({ spec: "local:base", session: "b" });
    expect(modelFor("a", "a.worker")).toEqual({ spec: selected.current, session: "a.worker" });
    expect(() => modelOptions("a.worker")).toThrow(/top-level/);
    expect(() => modelOptions("")).toThrow(/top-level/);

    const next = open();
    expect(next.modelOptions("a")).toEqual(selected);
    expect(() => next.chooseModel("a", "local:base", original.revision)).toThrow(/changed/);
    expect(() => next.chooseModel("a", "missing:test", selected.revision)).toThrow(/unavailable/);
    expect(next.modelOptions("a")).toEqual(selected);
});

it("pins an explicit default and invalidates stale views when the Hub default changes", () => {
    const { open } = setup();
    const { modelOptions, chooseModel } = open();
    const pin = modelOptions("a");
    expect(chooseModel("a", pin.current, pin.revision).revision).not.toBe(pin.revision);
    const unpinned = modelOptions("b");
    const next = open("remote:other");
    expect(next.modelOptions("a").current).toBe(pin.current);
    expect(next.modelOptions("b").current).toBe("remote:other");
    expect(() => next.chooseModel("b", "local:base", unpinned.revision)).toThrow(/changed/);
    expect(open().modelOptions("b").revision).not.toBe(unpinned.revision);
});

it("requires an explicit replacement for an unavailable provider, including for delegates", () => {
    const { open } = setup();
    const { chooseModel, modelOptions } = open();
    chooseModel("a", "remote:other", modelOptions("a").revision);
    const next = open("local:base", [local]);
    const unavailable = next.modelOptions("a");
    expect(unavailable).toMatchObject({ current: "remote:other", available: false, providers: [local] });
    expect(() => next.modelFor("a", "a.worker")).toThrow(/unavailable/);
    expect(next.modelReady("a")).toBe(false);
    expect(next.modelReady("b")).toBe(true);
    expect(next.model).not.toHaveBeenCalled();
    expect(next.chooseModel("a", "local:base", unavailable.revision).available).toBe(true);
    expect(next.modelFor("a").spec).toBe("local:base");
});

it("uses a private database and refuses to reset a damaged one", () => {
    const { open, close, file } = setup();
    open();
    if (process.getuid) expect(statSync(file).mode & 0o777).toBe(0o600);
    close();
    writeFileSync(file, "");
    expect(() => open()).toThrow();
});

it("resets without reviving an earlier revision and forks keep their own choices", () => {
    const { open } = setup();
    const hub = open();
    const initial = hub.modelOptions("a");
    const pin = hub.chooseModel("a", initial.current, initial.revision);
    expect(pin.inherited).toBe(false);
    hub.copyChoice("a", "pinned");
    const reset = hub.chooseModel("a", null, pin.revision);
    expect(reset.inherited).toBe(true);
    hub.copyChoice("a", "following");
    for (const stale of [initial, pin]) expect(() => hub.chooseModel("a", null, stale.revision)).toThrow(/changed/);
    const next = open("remote:other");
    expect(next.modelOptions("pinned")).toMatchObject({ inherited: false, current: initial.current });
    for (const name of ["a", "following"]) expect(next.modelOptions(name)).toMatchObject({ inherited: true, current: "remote:other" });
});

it("keeps a fork’s threshold independent of its model and rejects stale edits", () => {
    const { open } = setup();
    const hub = open();
    const initial = hub.modelOptions("a");
    const pin = hub.chooseFold("a", 50000, initial.revision);
    expect(pin.inherited).toBe(true);
    expect(() => hub.chooseModel("a", null, initial.revision)).toThrow(/changed/);
    expect(() => hub.chooseFold("a", 9999, pin.revision)).toThrow(/Invalid/);
    hub.copyChoice("a", "fork");
    const changed = hub.chooseModel("a", "remote:other", pin.revision);
    expect(changed.folding.effective).toBe(50000);
    expect(() => hub.chooseFold("a", null, pin.revision)).toThrow(/changed/);
    hub.chooseFold("a", null, changed.revision);
    const next = open();
    expect(next.compactionFor("fork").budget).toBe(50000);
    expect(next.compactionFor("a")).toBeNull();
    next.forgetChoice("fork");
    expect(next.modelOptions("fork").folding.override).toBeNull();
});

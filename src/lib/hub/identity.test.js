import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { beforeEach, expect, it, vi } from "vitest";
import { hubIdentity, renameHub } from "./identity.js";

let store, kv;
vi.mock("../store.js", () => ({ openStore: async () => store }));

beforeEach(async () => {
    kv = new Memory();
    store = await Store.open(kv);
});

it("concurrent first opens agree on one ID, even alongside a rename", async () => {
    const initial = await Promise.all([hubIdentity(), hubIdentity(), renameHub("Office"), hubIdentity()]);
    expect(new Set(initial.map((hub) => hub.id)).size).toBe(1);
    expect(initial[0].id).toMatch(/^[a-f0-9-]{36}$/);
    expect(await hubIdentity()).toEqual({ id: initial[0].id, name: "Office" });
    expect(await store.sessions()).toEqual([]);
});

it("keeps the same ID through renames and a reopened store, isolated from other stores", async () => {
    const { id } = await hubIdentity();
    const renamed = await renameHub("  Kitchen laptop  ");
    expect(renamed).toEqual({ id, name: "Kitchen laptop" });
    renamed.name = "mutated";
    store = await Store.open(new Memory());
    expect((await hubIdentity()).id).not.toBe(id);
    store = await Store.open(kv);
    expect(await hubIdentity()).toEqual({ id, name: "Kitchen laptop" });
});

it("rejects invalid names without changing the stored identity", async () => {
    const first = await hubIdentity();
    for (const name of [" ", "one\ntwo", "x".repeat(81), null, 1]) {
        await expect(renameHub(name)).rejects.toThrow(/Enter a name/);
    }
    expect(await hubIdentity()).toEqual(first);
});

it("does not silently replace a damaged identity", async () => {
    const damaged = new TextEncoder().encode('{"name":"missing ID"}');
    await store.repo.store.set("studio/hub-identity", damaged);
    await expect(hubIdentity()).rejects.toThrow(/identity/);
    await expect(renameHub("Office")).rejects.toThrow(/identity/);
    expect(await store.repo.store.get("studio/hub-identity")).toEqual(damaged);
});

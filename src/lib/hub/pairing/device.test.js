import { Memory } from "@agex-ts/kvgit/backends/memory";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { APP_ORIGINS } from "../../apps-origin.js";
import { FakeLocks, installLocks } from "../../fake-locks.js";
import { forgetDevice, loadDevice, newDevice, saveDevice, updateToken } from "./device.js";

let kv, notes, uninstall, profile;
vi.mock("@agex-ts/kvgit/backends/idb", () => ({ IndexedDB: { open: async () => kv } }));

beforeEach(async () => {
    kv = new Memory();
    kv.close = vi.fn();
    uninstall = installLocks(new FakeLocks());
    notes = new Map();
    vi.stubGlobal("localStorage", {
        getItem: key => notes.get(key) ?? null,
        setItem: (key, value) => notes.set(key, value),
        removeItem: key => notes.delete(key),
    });
    vi.stubGlobal("window", { location: { origin: "https://agex.studio" } });
    profile = {
        identity: await newDevice(), repo: "owner/private", name: "Tablet", token: "github_pat_fixture",
        hubId: crypto.randomUUID(), pinned: (await newDevice()).publicKey,
    };
});
afterEach(() => {
    uninstall();
    vi.unstubAllGlobals();
});

it("keeps enrollment in memory until approved and restores a non-extractable signer", async () => {
    expect(await loadDevice()).toBeNull();
    expect(profile.identity.publicKey).toMatch(/^[\w-]{87}$/);
    expect(profile.identity.privateKey.extractable).toBe(false);
    await saveDevice(profile);
    const { identity, ...rest } = await loadDevice();
    expect({ ...rest, identity: profile.identity }).toEqual(profile);
    expect(identity.publicKey).toBe(profile.identity.publicKey);
    expect(identity.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("pkcs8", identity.privateKey)).rejects.toThrow();
    const bytes = Buffer.from(profile.identity.publicKey, "base64url");
    expect(bytes.length).toBe(65);
    const key = await crypto.subtle.importKey("raw", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const algorithm = { name: "ECDSA", hash: "SHA-256" };
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const signature = await crypto.subtle.sign(algorithm, identity.privateKey, challenge);
    expect(await crypto.subtle.verify(algorithm, key, signature, challenge)).toBe(true);
});

it("keeps credentials and trust out of worker-readable storage and refuses damaged copies", async () => {
    await saveDevice(profile);
    const bytes = await kv.get("profile");
    const stored = new TextDecoder().decode(bytes);
    for (const value of [profile.token, profile.pinned, profile.identity.publicKey, ...notes.values()]) {
        expect(stored).not.toContain(value);
    }
    expect([...notes.values()].join("")).not.toContain(profile.token);
    bytes[30] ^= 1;
    await kv.set("profile", bytes);
    await expect(loadDevice()).rejects.toThrow(/Forget/);
    await expect(saveDevice(profile)).rejects.toThrow(/already/);
    await forgetDevice();
    expect(await loadDevice()).toBeNull();
    expect(notes.size).toBe(0);
    expect(await kv.get("profile")).toBeNull();
});

it("fails closed when either store disappears and permits explicit cleanup", async () => {
    await saveDevice(profile);
    const secret = [...notes.entries()][0];
    notes.clear();
    await expect(loadDevice()).rejects.toThrow(/Forget/);
    notes.set(...secret);
    await kv.remove("profile");
    await expect(loadDevice()).rejects.toThrow(/Forget/);
    await forgetDevice();
    expect(await loadDevice()).toBeNull();
});

it("rejects enrollment where generated code could read window storage", async () => {
    window.location.origin = new URL(APP_ORIGINS[0]).origin;
    await expect(saveDevice(profile)).rejects.toThrow(/separate origins/);
    vi.stubGlobal("window", undefined);
    await expect(loadDevice()).rejects.toThrow(/separate origins/);
    expect(notes.size).toBe(0);
});

it("serializes pairing, rotates only the token and refuses edits from stale tabs", async () => {
    const other = { ...profile, identity: await newDevice(), pinned: (await newDevice()).publicKey };
    const results = await Promise.allSettled([saveDevice(profile), saveDevice(other)]);
    expect(results.map(r => r.status)).toEqual(["fulfilled", "rejected"]);
    const saved = await loadDevice();
    await updateToken(saved, "replacement");
    expect(await loadDevice()).toMatchObject({
        token: "replacement", pinned: saved.pinned, identity: { publicKey: saved.identity.publicKey },
    });
    await expect(updateToken(saved, "stale")).rejects.toThrow(/changed/);
    await forgetDevice();
    await expect(saveDevice(saved)).rejects.toThrow(/Invalid/);
    await saveDevice(other);
    await expect(updateToken(profile, "stale")).rejects.toThrow(/changed/);
    expect((await loadDevice()).pinned).toEqual(other.pinned);
});

it("does not publish a partial pairing when IndexedDB rejects the write", async () => {
    vi.spyOn(kv, "set").mockRejectedValueOnce(new Error("quota"));
    await expect(saveDevice(profile)).rejects.toThrow("quota");
    expect(await loadDevice()).toBeNull();
    await saveDevice(profile);
    expect((await loadDevice()).pinned).toBe(profile.pinned);
});

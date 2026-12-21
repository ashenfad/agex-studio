import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, onTestFinished, vi } from "vitest";
import { openPairing } from "./owner.mjs";

function setup() {
    const dir = mkdtempSync(join(tmpdir(), "hub-owner-"));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    return dir;
}

async function launch(dir = setup()) {
    const owner = await openPairing(dir);
    const input = new PassThrough();
    const output = new PassThrough();
    let log = "";
    output.on("data", (chunk) => log += chunk);
    owner.terminal(input, output);
    onTestFinished(owner.close);
    return { owner, input, log: () => log, send: (line) => input.write(line + "\n") };
}

function peer(code = "01234567", name = "Phone") {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { x, y } = publicKey.export({ format: "jwk" });
    const raw = Buffer.concat([Buffer.of(4), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
    return { publicKey: raw.toString("base64url"), name, code };
}

const signal = new AbortController().signal;

it("reopens the same nonextractable signing key and fails closed on storage damage", async () => {
    const dir = setup();
    const path = join(dir, "pairing.sqlite");
    const first = await openPairing(dir);
    const { privateKey, publicKey } = first.identity;
    first.close();
    if (process.getuid) expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(privateKey.extractable).toBe(false);
    expect(publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    const second = await openPairing(dir);
    expect(second.identity.publicKey).toBe(publicKey);
    const algorithm = { name: "ECDSA", hash: "SHA-256" };
    const data = crypto.getRandomValues(new Uint8Array(32));
    const signature = await crypto.subtle.sign(algorithm, second.identity.privateKey, data);
    const pub = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"),
        { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    expect(await crypto.subtle.verify(algorithm, pub, signature, data)).toBe(true);
    second.close();
    writeFileSync(path, "");
    await expect(openPairing(dir)).rejects.toThrow();
});

it("requires the matching request and code, independent of labels, and cancels duplicate prompts", async () => {
    const { owner, log, send } = await launch();
    const first = peer("01234567", "Phone\n\x1b[2J\u202e");
    const second = peer("87654321", first.name);
    const waiting = owner.approve(first, signal);
    expect(log()).toContain('Pair request 1 for "Phone??[2J?". Compare code 01234567 with the Spoke.');
    expect(log()).not.toContain("\x1b");
    expect(() => owner.track(first.publicKey, vi.fn())).toThrow("Untrusted");
    await expect(owner.approve({ ...first, code: "12345678" }, signal)).resolves.toBe(false);
    await expect(owner.approve(peer("01234567"), signal)).resolves.toBe(false);
    const other = owner.approve(second, signal);
    send("approve 1 87654321");
    send("approve 2 87654321");
    send("approve 1 01234567");
    await expect(waiting).resolves.toBe(false);
    await expect(other).resolves.toBe(true);
    expect(() => owner.track(first.publicKey, vi.fn())).toThrow("Untrusted");
    expect(log()).toContain("Approved device 1.");
    const retry = owner.approve(first, signal);
    send("deny 3");
    await expect(retry).resolves.toBe(false);
});

it("tracks all live links for each device and persists approvals and revocation across restarts", async () => {
    const dir = setup();
    const one = await launch(dir);
    const phone = peer();
    const tablet = peer("12345678", "Tablet");
    const pending = [one.owner.approve(phone, signal), one.owner.approve(tablet, signal)];
    one.send("approve 1 01234567");
    one.send("approve 2 12345678");
    expect(await Promise.all(pending)).toEqual([true, true]);
    one.owner.close();

    const { owner, send, log } = await launch(dir);
    expect(await owner.approve({ ...phone, name: "Changed" }, signal)).toBe(true);
    expect(log()).not.toContain("Pair request");
    send("devices");
    expect(log()).toContain('Device 1 "Phone"');
    expect(log()).toContain('Device 2 "Tablet"');
    const callbacks = Array.from({ length: 4 }, () => vi.fn());
    owner.track(phone.publicKey, callbacks[0]);
    owner.track(phone.publicKey, callbacks[1]);
    owner.track(phone.publicKey, callbacks[2])();
    owner.track(tablet.publicKey, callbacks[3]);
    send("revoke 1");
    expect(log()).toContain("Revoked device 1.");
    expect(callbacks.map((fn) => fn.mock.calls.length)).toEqual([1, 1, 0, 0]);
    expect(() => owner.track(phone.publicKey, vi.fn())).toThrow("Untrusted");
    expect(await owner.approve(phone, signal)).toBe(false);
    owner.close();
    expect(callbacks.map((fn) => fn.mock.calls.length)).toEqual([1, 1, 0, 1]);
    const unattended = await openPairing(dir);
    expect(await unattended.approve(phone, signal)).toBe(false);
    expect(await unattended.approve(tablet, signal)).toBe(true);
    expect(await unattended.approve(peer(), signal)).toBe(false);
    unattended.close();
});

it("retires stale requests on abort, expiry, terminal EOF and shutdown", async () => {
    const { owner, input, send } = await launch();
    const phone = peer();
    const controller = new AbortController();
    const waiting = owner.approve(phone, controller.signal);
    controller.abort();
    send("approve 1 01234567");
    expect(await waiting).toBe(false);
    expect(await owner.approve(phone, controller.signal)).toBe(false);
    vi.useFakeTimers();
    try {
        const expiring = owner.approve(phone, signal);
        vi.advanceTimersByTime(120_000);
        send("approve 2 01234567");
        expect(await expiring).toBe(false);
    } finally {
        vi.useRealTimers();
    }
    const next = owner.approve(phone, signal);
    input.end();
    expect(await next).toBe(false);
    expect(await owner.approve(phone, signal)).toBe(false);
    const other = await launch();
    const last = other.owner.approve(phone, signal);
    other.owner.close();
    expect(await last).toBe(false);
});

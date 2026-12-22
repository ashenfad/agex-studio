import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SiteApprovals } from "./approvals.mjs";
import { AppKeys } from "./apps/keys.mjs";
import { HubKeys } from "./keys.mjs";

const STRIPE = "https://api.stripe.com";
const VALUE = "sk_test_fake_0123456789";
const want = { name: "STRIPE_KEY", origins: [STRIPE] };
const fresh = { label: "Stripe", value: VALUE, origins: [STRIPE] };

let root, keys;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "keys-"));
    keys = new HubKeys(root);
});
afterEach(() => {
    keys.close();
    rmSync(root, { recursive: true, force: true });
});

it("keeps keys in a file only this user reads, and shows none", () => {
    keys.give("home", "agent", [[want, fresh]]);
    const file = join(root, "keys.sqlite");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.stringify([keys.entries(), keys.overview()])).not.toContain(VALUE);
    expect(keys.overview()).toMatchObject([{ label: "Stripe", origins: [STRIPE], grants: [{ session: "home", who: "agent", name: "STRIPE_KEY" }] }]);

    keys.close();
    keys = new HubKeys(root);
    expect(keys.agentSecrets("home")).toEqual({ STRIPE_KEY: { value: VALUE, origins: [STRIPE] } });
    const [{ id }] = keys.entries();
    keys.remove(id);
    expect(keys.agentSecrets("home")).toEqual({});
    expect(readFileSync(file).includes(VALUE)).toBe(false);

    keys.close();
    chmodSync(file, 0o644);
    expect(() => new HubKeys(root)).toThrow("Expected a private Hub key database owned by this user");
    chmodSync(file, 0o600);
    keys = new HubKeys(root);
});

it("gives a delegate its session's, an app and an agent each their own, and a fork its parent's", () => {
    keys.give("home", "agent", [[want, fresh]]);
    const [{ id }] = keys.entries();
    expect(keys.agentSecrets("home.scout")).toEqual(keys.agentSecrets("home"));
    expect(keys.agentSecrets("other")).toEqual({});
    expect(keys.appKey("home", want)).toBeNull();
    keys.give("home", "app", [[want, { entry: id }]]);
    expect(keys.appKey("home", want).value).toBe(VALUE);

    keys.copy("home", "fork");
    keys.revoke("home", "app", "STRIPE_KEY");
    keys.forget("home");
    expect(keys.agentSecrets("home")).toEqual({});
    expect(keys.appKey("fork", want).value).toBe(VALUE);
});

it("holds a grant to the origins asked about, and refuses the rest whole", () => {
    const wide = { ...fresh, origins: [STRIPE, "https://files.stripe.com"] };
    keys.give("home", "app", [[want, wide]]);
    // Its own file can say more later, and that's asked about again.
    expect(keys.appKey("home", { ...want, origins: wide.origins })).toBeNull();
    const maps = { name: "MAPS_KEY", origins: ["https://maps.example"] };
    const [{ id }] = keys.entries();
    expect(() => keys.give("home", "app", [[maps, { label: "Maps", value: "m", origins: maps.origins }], [{ ...maps, name: "OTHER" }, { entry: id }]])).toThrow('"Stripe" may go to');
    expect(keys.entries()).toHaveLength(1);
    expect(keys.appKey("home", maps)).toBeNull();
    expect(() => keys.give("home", "agent", [[want, { ...fresh, label: "stripe" }]])).toThrow('another key is called "stripe"');
    expect(() => keys.give("home", "agent", [[want, { ...fresh, label: "Studio", origins: ["https://agex.studio"] }]])).toThrow("agex.studio");
});

it("asks the owner for an agent's key, and a bare yes gives none", async () => {
    const approvals = new SiteApprovals(keys);
    const { controls } = approvals;
    const asked = approvals.ask("home", { ...want, why: "to list prices" });
    const [question] = await controls.approvals("home");
    expect(question).toMatchObject({ kind: "key", hostOnly: false, secret: "STRIPE_KEY", origins: [STRIPE], why: "to list prices", entries: [] });
    await expect(approvals.ask("home", want)).rejects.toThrow("already pending");
    await expect(controls.answer("home", question.id, true)).rejects.toThrow("Choose a key");
    await expect(controls.giveKey("home", "another", fresh)).rejects.toThrow("No matching question");
    await expect(controls.giveKey("home", question.id, { ...fresh, origins: ["https://elsewhere.example"] })).rejects.toThrow("may go to");
    await controls.giveKey("home", question.id, fresh);
    expect(await asked).toBe(true);
    expect(keys.agentSecrets("home").STRIPE_KEY.value).toBe(VALUE);

    const again = approvals.ask("home", want);
    const [{ id }] = await controls.approvals("home");
    await controls.answer("home", id, false);
    expect(await again).toBe(false);

    const stopped = approvals.ask("home", want);
    approvals.cancel("home");
    await expect(stopped).rejects.toThrow("cancelled");
});

it("sends an app's request with a key it was given, asking once", async () => {
    const needs = { model: false, secrets: [{ ...want, header: "Authorization", why: "to list prices" }] };
    const network = vi.fn(async () => Response.json({ echoed: `Bearer ${VALUE}` }));
    const app = new AppKeys({ name: "home", keys, network, needs: async () => needs });
    const call = { url: STRIPE + "/v1/prices", method: "GET", headers: [["Authorization", "Bearer ${STRIPE_KEY}"]], body: null };
    const { signal } = new AbortController();
    const send = async (events = []) => ({ reply: await app.fetch(call, { signal, onEvent: event => events.push(event) }), events });

    const events = [];
    const first = send(events);
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toEqual({ type: "keys", question: { secrets: needs.secrets, entries: [], granted: {} } });
    app.answer(null);
    expect((await first).reply.error).toContain("the viewer hasn't granted one");
    expect(events[1]).toEqual({ type: "keys", question: null });
    // Turned down, so not asked again.
    expect((await send()).events).toEqual([]);
    expect(network).not.toHaveBeenCalled();

    const reopened = new AppKeys({ name: "home", keys, network, needs: async () => needs });
    const heard = [];
    const waiting = reopened.fetch(call, { signal, onEvent: event => heard.push(event) });
    await vi.waitFor(() => expect(heard).toHaveLength(1));
    expect(() => reopened.answer({ STRIPE_KEY: { ...fresh, value: "" } })).toThrow("paste the key");
    reopened.answer({ STRIPE_KEY: fresh });
    const reply = await waiting;
    expect(new Headers(network.mock.calls[0][1].headers).get("authorization")).toBe(`Bearer ${VALUE}`);
    expect(new TextDecoder().decode(reply.body)).toBe('{"echoed":"Bearer ${STRIPE_KEY}"}');
    expect((await reopened.fetch({ ...call, url: "https://elsewhere.example/" }, { signal, onEvent() {} })).error).toContain("may go to");
});

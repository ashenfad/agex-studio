import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHubStore, readConfig } from "./store.mjs";

test("one owner, stable identity and committed workspace after reopening", async (t) => {
    const base = await mkdtemp(join(tmpdir(), "studio-"));
    t.after(() => rm(base, { recursive: true, force: true }));
    const path = join(base, "home");
    await assert.rejects(openHubStore(path), { code: "ENOENT" });
    const first = await openHubStore(path, { init: true, name: "Home" });
    await assert.rejects(openHubStore(path), /already in use/);
    await assert.rejects(openHubStore(path, { init: true }), { code: "EEXIST" });
    const ws = await first.store.open("demo");
    await ws.files.write("calendar", "birthday");
    const head = ws.head;
    await ws.close();
    first.close();

    const second = await openHubStore(path, { name: "Office" });
    assert.deepEqual(second.identity, { ...first.identity, name: "Office" });
    const reopened = await second.store.open("demo");
    assert.equal(reopened.head, head);
    assert.equal(new TextDecoder().decode(await reopened.files.read("calendar")), "birthday");
    await reopened.close();
    await writeFile(join(path, ".env"), "HUB_MODEL=test\nOPENAI_API_KEY=secret\nHUB_SIGNAL_TOKEN=separate\nPHONIC_API_KEY=ph\nNUANCE_API_KEY=nk\nOTHER_SECRET=hidden\n");
    const config = await readConfig(path);
    assert.deepEqual(config.providers, { HUB_MODEL: "test", OPENAI_API_KEY: "secret" });
    assert.equal(config.signalToken, "separate");
    assert.deepEqual([config.phonicKey, config.nuanceKey], ["ph", "nk"]);
    assert.ok(!Object.values(config).includes("hidden"));
    second.close();
});

// CHROME=/usr/bin/chromium node scripts/check-offline.mjs
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offlineFixture } from "./offline.mjs";

const fixture = await offlineFixture({ entry: "scripts/offline-probe.js" });
const dir = await mkdtemp(join(tmpdir(), "studio-offline-"));
let ctx;
try {
    ctx = await fixture.persistent(dir);
    const warm = await fixture.open(ctx);
    await warm.evaluate(() => window.install());
    await ctx.close();
    await fixture.stopServing();

    ctx = await fixture.persistent(dir, { offline: true });
    const cold = await fixture.open(ctx);
    const boot = cold.waitForResponse(fixture.appsOrigin + "/installed/v1/");
    await cold.evaluate(() => window.launch());
    assert.equal((await boot).fromServiceWorker(), true);
    const body = cold.frameLocator("#app").locator("body");
    await cold.frameLocator("#app").getByText("Available offline", { exact: true }).waitFor();
    const origins = await body.evaluate(() => [location.origin, window.__AGEX_PARENT_ORIGIN]);
    assert.deepEqual(origins, [fixture.appsOrigin, fixture.origin]);
    assert.notEqual(...origins);
    console.log("Cold launch passed with both servers down.");
} finally {
    await ctx?.close();
    await fixture.close();
    await rm(dir, { recursive: true, force: true });
}

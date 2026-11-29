// The signed packages (`crx` in build.mjs), installed by Chromium itself:
// its update manifest fetched, the package downloaded and its signature
// checked, the extension's id taken from the key, and an update taken
// when the manifest offers a newer version. A browser that installs a
// `.crx` (Bare on Android) does the same with the studio's, from a
// download and then from its `update_url`. The site-filter extension's
// package (`extensions/filters/build.mjs --crx`) is installed too, as its
// own extension.
//
// Chromium installs it here as an external extension, from a file in
// the profile's `External Extensions` folder that names the update
// manifest. Only Chromium on macOS reads that folder from the profile
// (elsewhere it is the system's), so the tests are skipped elsewhere.
// Chromium checks for updates as it starts and then every few hours, so
// the update is checked across a restart. The tests sign with a key of
// their own: what they check is the package's format, not the studio's
// key.
//
//     pnpm extension:test

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { crx, idOf, updateManifest } from "../build.mjs";
import { build, chromiumPath } from "./harness.mjs";

const ext = fileURLToPath(new URL("..", import.meta.url));
const filters = fileURLToPath(new URL("../../extensions/filters", import.meta.url));
/** The Chromium the tests start, found before the first. */
let chrome = "";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const id = idOf(key);

/** @param {number} ms */
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Stop Chromium and its helpers, its process group. @param {import("node:child_process").ChildProcess} browser */
function kill(browser) {
    try {
        process.kill(-(/** @type {number} */ (browser.pid)), "SIGKILL");
    } catch {
        browser.kill("SIGKILL"); // gone already, or no group to signal
    }
}

/**
 * A Chromium whose profile installs the test's extension from a local
 * update manifest, offering whatever package `offer` was last given,
 * made from the crx build in `source`.
 *
 * @param {string} source
 */
async function chromium(source) {
    const scratch = mkdtempSync(join(tmpdir(), "agex-crx-test-"));
    /** @type {{ version: string, bytes: Buffer } | null} */
    let offered = null;
    /** Every request served, each its path and query. @type {URL[]} */
    const served = [];
    const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        const path = url.pathname;
        served.push(url);
        if (offered && path === "/updates.xml") {
            res.setHeader("content-type", "text/xml");
            res.end(updateManifest({ id, version: offered.version, codebase: `${origin}/${offered.version}.crx`, bytes: offered.bytes }));
        } else if (offered && path === `/${offered.version}.crx`) {
            res.setHeader("content-type", "application/x-chrome-extension");
            res.end(offered.bytes);
        } else {
            res.statusCode = 404;
            res.end();
        }
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`;

    const profile = join(scratch, "profile");
    mkdirSync(join(profile, "External Extensions"), { recursive: true });
    writeFileSync(join(profile, "External Extensions", `${id}.json`), JSON.stringify({ external_update_url: `${origin}/updates.xml` }));
    /** @type {import("node:child_process").ChildProcess | null} */
    let browser = null;

    return {
        /** The paths served, in order. */
        served: () => served.map((u) => u.pathname),
        /** The versions of the extension each update check said was installed. */
        checked: () =>
            served
                .filter((u) => u.pathname === "/updates.xml")
                .map((u) => new URLSearchParams(u.searchParams.get("x") ?? "").get("v")),
        /**
         * Offer the crx build at `version`, its manifest naming this
         * server's update manifest, signed with the test's key; `tamper`
         * changes a byte of its zip after signing.
         *
         * @param {string} version @param {{ tamper?: boolean }} [opts]
         */
        offer(version, { tamper = false } = {}) {
            const dir = mkdtempSync(join(scratch, "build-"));
            cpSync(source, dir, { recursive: true });
            const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
            Object.assign(manifest, { version, key, update_url: `${origin}/updates.xml` });
            writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
            const bytes = crx(dir, privateKey);
            // past the magic number, the format's version, the header's length and the header
            if (tamper) bytes[12 + bytes.readUInt32LE(8) + 100] ^= 0xff;
            offered = { version, bytes };
        },
        start() {
            browser = spawn(chrome, [`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--headless=new", "about:blank"], {
                stdio: "ignore",
                detached: true,
            });
        },
        /** Quit Chromium as a person would, so the profile keeps what it installed. */
        async stop() {
            const running = browser;
            if (running?.pid === undefined || running.exitCode !== null) return;
            const exited = new Promise((ok) => running.once("exit", ok));
            running.kill("SIGTERM");
            const timer = setTimeout(() => kill(running), 10_000);
            await exited;
            clearTimeout(timer);
        },
        /** The installed extension's manifest at `version`, or null. @param {string} version */
        installed(version) {
            const path = join(profile, "Default", "Extensions", id, `${version}_0`, "manifest.json");
            return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
        },
        /** Wait up to `ms` for `version` to be installed. @param {string} version @param {number} ms */
        async waitFor(version, ms) {
            for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
                const manifest = this.installed(version);
                if (manifest) return manifest;
            }
            return null;
        },
        async close() {
            const running = browser;
            if (running?.pid !== undefined && running.exitCode === null) {
                const exited = new Promise((ok) => running.once("exit", ok));
                kill(running);
                await exited;
            }
            server.close();
            try {
                rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
            } catch (e) {
                console.warn(`couldn't remove the test's folder ${scratch}: ${e}`);
            }
        },
    };
}

describe("the signed package", { skip: process.platform !== "darwin" && "only Chromium on macOS installs an external extension from the profile" }, () => {
    before(async () => {
        build("--crx");
        execFileSync(process.execPath, [join(filters, "build.mjs"), "--crx"], { stdio: "ignore" });
        chrome = await chromiumPath();
    });

    describe("from its update manifest", () => {
        /** @type {Awaited<ReturnType<typeof chromium>>} */
        let browser;
        before(async () => {
            browser = await chromium(join(ext, "dist", "crx"));
            browser.offer("0.1.0");
            browser.start();
        });
        after(() => browser?.close());

        it("is installed under the id its key gives", async () => {
            const manifest = await browser.waitFor("0.1.0", 30_000);
            assert.ok(manifest, `not installed; served ${browser.served().join(", ")}`);
            assert.equal(manifest.name, "Agex Studio");
            assert.equal(manifest.key, key);
        });

        it("is updated when the manifest offers a newer version", async () => {
            await browser.stop();
            browser.offer("0.1.1");
            browser.start();
            const manifest = await browser.waitFor("0.1.1", 30_000);
            assert.ok(manifest, `not updated; served ${browser.served().join(", ")}`);
            // the first check, for an extension not yet installed, then one that says 0.1.0 is
            assert.deepEqual(browser.checked(), ["0.0.0.0", "0.1.0"]);
        });
    });

    describe("changed after signing", () => {
        /** @type {Awaited<ReturnType<typeof chromium>>} */
        let browser;
        before(async () => {
            browser = await chromium(join(ext, "dist", "crx"));
            browser.offer("0.1.0", { tamper: true });
            browser.start();
        });
        after(() => browser?.close());

        it("is downloaded and refused", async () => {
            for (const end = Date.now() + 30_000; Date.now() < end && !browser.served().includes("/0.1.0.crx"); ) await sleep(250);
            assert.ok(browser.served().includes("/0.1.0.crx"), `never downloaded; served ${browser.served().join(", ")}`);
            assert.equal(await browser.waitFor("0.1.0", 8_000), null);
        });
    });

    describe("the site-filter extension's", () => {
        /** @type {Awaited<ReturnType<typeof chromium>>} */
        let browser;
        before(async () => {
            browser = await chromium(join(filters, "dist", "crx"));
            browser.offer("0.1.0");
            browser.start();
        });
        after(() => browser?.close());

        it("is installed, bundle and pages and all", async () => {
            const manifest = await browser.waitFor("0.1.0", 30_000);
            assert.ok(manifest, `not installed; served ${browser.served().join(", ")}`);
            assert.equal(manifest.name, "Agex Site Filters");
            assert.deepEqual(manifest.sandbox, { pages: ["sandbox.html"] });
        });
    });
});

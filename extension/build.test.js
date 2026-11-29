import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { CRX_FILTERS_ID, FILTERS_UPDATES } from "../extensions/filters/src/ids.js";
import { PACKAGES, SITE, build, crx, idOf, pack, updateManifest, zip } from "./build.mjs";
import { CRX_EXTENSION_ID, EXTENSION_UPDATES } from "./src/protocol.js";

const repo = fileURLToPath(new URL("..", import.meta.url));

/** The names in a zip's central directory, in order. @param {Buffer} z */
function names(z) {
    const end = z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const count = z.readUInt16LE(end + 10);
    let at = z.readUInt32LE(end + 16);
    const out = [];
    for (let i = 0; i < count; i++) {
        const nameLength = z.readUInt16LE(at + 28);
        const extra = z.readUInt16LE(at + 30) + z.readUInt16LE(at + 32);
        out.push(z.subarray(at + 46, at + 46 + nameLength).toString());
        at += 46 + nameLength + extra;
    }
    return out;
}

/** A protobuf message's length-delimited fields, by field number. @param {Buffer} b */
function fields(b) {
    /** @type {Map<number, Buffer[]>} */
    const out = new Map();
    let at = 0;
    const varint = () => {
        let n = 0;
        for (let shift = 1; ; shift *= 128) {
            const byte = b[at++];
            n += (byte & 0x7f) * shift;
            if (byte < 0x80) return n;
        }
    };
    while (at < b.length) {
        const tag = varint();
        expect(tag % 8).toBe(2); // length-delimited, the only kind a package's header has
        const length = varint();
        const field = Math.floor(tag / 8);
        out.set(field, [...(out.get(field) ?? []), b.subarray(at, at + length)]);
        at += length;
    }
    return out;
}

/** A package's parts, read as Chromium's verifier reads them. @param {Buffer} pkg */
function read(pkg) {
    const headerLength = pkg.readUInt32LE(8);
    const header = fields(pkg.subarray(12, 12 + headerLength));
    const [proof] = header.get(2) ?? [];
    const { 1: [publicKey], 2: [signature] } = Object.fromEntries(fields(proof));
    const [signedData] = header.get(10000) ?? [];
    return {
        magic: pkg.subarray(0, 4).toString(),
        version: pkg.readUInt32LE(4),
        publicKey,
        signature,
        signedData,
        crxId: fields(signedData).get(1)?.[0],
        archive: pkg.subarray(12 + headerLength),
    };
}

describe("the signed package", () => {
    /** @type {string} */
    let dir;
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const spki = publicKey.export({ type: "spki", format: "der" });

    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), "agex-crx-unit-"));
        writeFileSync(join(dir, "manifest.json"), '{"name":"x","version":"1.0","manifest_version":3}');
        mkdirSync(join(dir, "icons"));
        writeFileSync(join(dir, "icons", "16.png"), "not really a png");
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("puts the files at the zip's top, with no folder", () => {
        expect(names(zip(dir))).toEqual(["icons/16.png", "manifest.json"]);
        expect(names(zip(dir, "agex-studio"))).toEqual(["agex-studio/icons/16.png", "agex-studio/manifest.json"]);
    });

    it("is a CRX3 file whose header signs its id and its zip", () => {
        const pkg = crx(dir, privateKey);
        const { magic, version, publicKey: key, signature, signedData, crxId, archive } = read(pkg);
        expect(magic).toBe("Cr24");
        expect(version).toBe(3);
        expect(key.equals(spki)).toBe(true);
        expect(archive.equals(zip(dir))).toBe(true);
        // the id: the key's SHA-256 cut to 16 bytes, which spelled a to p is the extension's id
        expect(crxId?.equals(createHash("sha256").update(spki).digest().subarray(0, 16))).toBe(true);
        expect([...(crxId?.toString("hex") ?? "")].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("")).toBe(idOf(spki.toString("base64")));
        const length = Buffer.alloc(4);
        length.writeUInt32LE(signedData.length);
        const signed = Buffer.concat([Buffer.from("CRX3 SignedData\0"), length, signedData, archive]);
        expect(verify("sha256", signed, createPublicKey({ key, format: "der", type: "spki" }), signature)).toBe(true);
    });

    it("signs a PEM key as it does a key object, the same files to the same bytes", () => {
        const pem = privateKey.export({ type: "pkcs8", format: "pem" });
        expect(crx(dir, pem).equals(crx(dir, privateKey))).toBe(true);
    });

    it("refuses a key that isn't RSA", () => {
        const { privateKey: ec } = generateKeyPairSync("ec", { namedCurve: "P-256" });
        expect(() => crx(dir, ec)).toThrow(/RSA key, not ec/);
    });

    it("has an update manifest naming its version, where it's served and its SHA-256", () => {
        const bytes = crx(dir, privateKey);
        const xml = updateManifest({ id: "abc", version: "1.2.3", codebase: "https://example.test/x.crx", bytes });
        expect(xml).toContain("<app appid='abc'>");
        expect(xml).toContain(
            `<updatecheck codebase='https://example.test/x.crx' version='1.2.3' hash_sha256='${createHash("sha256").update(bytes).digest("hex")}' />`,
        );
    });

    it("packs a build of its package with the package's key: the package and its update manifest, where the site serves them", () => {
        const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        const pub = join(dir, "..", `${dir.split("/").pop()}.pub`);
        writeFileSync(pub, spki.toString("base64"));
        try {
            const pkg = { pub, id: idOf(spki.toString("base64")), crx: "/x/y.crx", updates: "/x/y.xml", env: "Y_KEY" };
            writeFileSync(join(dir, "manifest.json"), JSON.stringify({ name: "x", version: "1.2", manifest_version: 3, key: spki.toString("base64"), update_url: `${SITE}/x/y.xml` }));
            const [[crxAt, bytes], [updatesAt, xml]] = pack({ dir, pkg, privateKey: pem });
            expect([crxAt, updatesAt]).toEqual(["/x/y.crx", "/x/y.xml"]);
            expect(/** @type {Buffer} */ (bytes).equals(crx(dir, pem))).toBe(true);
            expect(xml).toContain(`<app appid='${pkg.id}'>`);
            expect(xml).toContain(`codebase='${SITE}/x/y.crx' version='1.2'`);
            // a build whose manifest names another update manifest isn't this package's
            writeFileSync(join(dir, "manifest.json"), JSON.stringify({ name: "x", version: "1.2", manifest_version: 3, key: spki.toString("base64"), update_url: `${SITE}/elsewhere.xml` }));
            expect(() => pack({ dir, pkg, privateKey: pem })).toThrow(/names .*elsewhere\.xml for its updates/);
        } finally {
            rmSync(pub, { force: true });
            writeFileSync(join(dir, "manifest.json"), '{"name":"x","version":"1.0","manifest_version":3}');
        }
    });

    it("refuses a build that isn't the package's, and a key that isn't the package's", () => {
        const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        expect(() => pack({ dir, pkg: PACKAGES.browsing, privateKey: pem })).toThrow(/isn't the package's build/);
        expect(() => pack({ dir: build("crx"), pkg: PACKAGES.browsing, privateKey: pem })).toThrow(/isn't the private half of extension\/crx-key\.pub/);
    });
});

describe("the packages", () => {
    it("each have the id their public key gives, and a place of their own", () => {
        for (const pkg of Object.values(PACKAGES)) expect(idOf(readFileSync(join(repo, pkg.pub), "utf8").trim())).toBe(pkg.id);
        expect(PACKAGES.browsing.id).toBe(CRX_EXTENSION_ID);
        expect(PACKAGES.filters.id).toBe(CRX_FILTERS_ID);
        const paths = Object.values(PACKAGES).flatMap((p) => [p.crx, p.updates, p.pub, p.env]);
        expect(new Set(paths).size).toBe(paths.length);
    });
});

describe("the crx builds", () => {
    it("has the id the studio looks for, and names the studio's update manifest", () => {
        const manifest = JSON.parse(readFileSync(join(build("crx"), "manifest.json"), "utf8"));
        expect(idOf(manifest.key)).toBe(CRX_EXTENSION_ID);
        expect(manifest.update_url).toBe(SITE + EXTENSION_UPDATES);
        expect(manifest.externally_connectable.matches).toEqual(["https://agex.studio/*"]);
    });

    it("of the site-filter extension has its own id, and names its own update manifest", { timeout: 60_000 }, () => {
        execFileSync(process.execPath, [join(repo, "extensions", "filters", "build.mjs"), "--crx"], { stdio: "ignore" });
        const manifest = JSON.parse(readFileSync(join(repo, "extensions", "filters", "dist", "crx", "manifest.json"), "utf8"));
        expect(idOf(manifest.key)).toBe(CRX_FILTERS_ID);
        expect(manifest.update_url).toBe(SITE + FILTERS_UPDATES);
    });
});

#!/usr/bin/env node
/**
 * Build the extension into `extension/dist/<mode>/`, ready to load
 * unpacked or to zip for the store:
 *
 *     node extension/build.mjs          # the store's: agex.studio only
 *     node extension/build.mjs --site   # the studio's download: a fixed id, agex.studio only
 *     node extension/build.mjs --crx    # the studio's signed package, unpacked: a fixed id, agex.studio only
 *     node extension/build.mjs --dev    # a fixed id, and local dev servers
 *     node extension/build.mjs --sign dist   # the signed package and its update manifest, into the built site
 *     node extension/build.mjs --sign dist --filters <dir>   # and the site-filter extension's, from its crx build
 *
 * The sources are plain modules and pages, copied as they are (tests left out),
 * with the icons (`icons.mjs` draws them); only the manifest differs. The site and dev builds each carry a public
 * key (`site-key.pub`, `dev-key.pub`), which fixes the id an unpacked
 * copy has (`SITE_EXTENSION_ID`, `DEV_EXTENSION_ID`); no private key is
 * needed for either, nor kept. The dev build also answers
 * `http://localhost` and `http://127.0.0.1` on any port beside
 * agex.studio (`DEV_MATCHES`), and has the dev-only ops. A manifest that
 * names a page outside the worker's own list fails the build.
 *
 * The crx build is the one the studio offers as a signed package, for a
 * browser that installs a `.crx` from a download (Bare on Android): its
 * id (`CRX_EXTENSION_ID`) comes from `crx-key.pub`, and its manifest names
 * the update manifest the studio serves beside it. `--sign` packs it with
 * the private half of that key, read from `EXTENSION_CRX_KEY` (PEM) and
 * kept nowhere in the repository. With `--filters`, it also signs the
 * site-filter extension's crx build (`extensions/filters/build.mjs
 * --crx`, built where its packages are installed) with that extension's
 * own key, from `FILTERS_CRX_KEY`. The studio's deploy runs it in a job
 * of its own, from a fresh checkout with nothing installed, so the keys
 * meet this script and no package. It imports only Node's own modules
 * and the extensions' own source files (no package), and must go on
 * doing so.
 *
 * The studio's own build zips the site build into its download
 * (`zip`, from `vite.config.js`).
 */

import { KeyObject, createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { originMatcher, untrusted } from "./src/origins.js";
import { CRX_FILTERS_ID, FILTERS_CRX, FILTERS_UPDATES } from "../extensions/filters/src/ids.js";
import { CRX_EXTENSION_ID, DEV_EXTENSION_ID, DEV_MATCHES, EXTENSION_CRX, EXTENSION_UPDATES, SITE_EXTENSION_ID, STUDIO_MATCHES } from "./src/protocol.js";

const here = dirname(fileURLToPath(import.meta.url));

/** The studio's site, which serves the signed package and its update
 *  manifest (`EXTENSION_CRX`, `EXTENSION_UPDATES`). */
export const SITE = "https://agex.studio";

/** What each build adds to the manifest: its key's file and the id that
 *  key must give, and its name's suffix. @type {Record<string, { key: string, id: string, suffix: string } | null>} */
const MODES = {
    prod: null,
    site: { key: "site-key.pub", id: SITE_EXTENSION_ID, suffix: "" },
    crx: { key: "crx-key.pub", id: CRX_EXTENSION_ID, suffix: "" },
    dev: { key: "dev-key.pub", id: DEV_EXTENSION_ID, suffix: " (dev)" },
};

/**
 * Build `mode` into `extension/dist/<mode>/`: the directory built.
 *
 * @param {"prod" | "site" | "crx" | "dev"} mode
 * @returns {string}
 */
export function build(mode) {
    const dev = mode === "dev";
    const out = join(here, "dist", mode);
    const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
    const fixed = MODES[mode];
    if (fixed) {
        const key = readFileSync(join(here, fixed.key), "utf8").trim();
        if (idOf(key) !== fixed.id) throw new Error(`${fixed.key} gives id ${idOf(key)}, not ${fixed.id}`);
        manifest.key = key;
        manifest.name += fixed.suffix;
    }
    // a package keeps itself up to date from the studio's update manifest
    if (mode === "crx") manifest.update_url = SITE + EXTENSION_UPDATES;
    if (dev) manifest.externally_connectable.matches.push(...DEV_MATCHES);
    const trusted = dev ? [...STUDIO_MATCHES, ...DEV_MATCHES] : STUDIO_MATCHES;
    const extra = untrusted(manifest.externally_connectable.matches, trusted);
    if (extra.length > 0) throw new Error(`manifest.json's externally_connectable names ${extra.join(", ")}, which the worker's list (STUDIO_MATCHES in src/protocol.js) doesn't`);
    originMatcher(trusted); // every pattern one the worker can read

    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    for (const file of readdirSync(join(here, "src"))) {
        if ((file.endsWith(".js") && !file.endsWith(".test.js")) || file.endsWith(".html")) cpSync(join(here, "src", file), join(out, file));
    }
    cpSync(join(here, "icons"), join(out, "icons"), { recursive: true });
    writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    if (dev) writeFileSync(join(out, "build-info.js"), readFileSync(join(here, "src", "build-info.js"), "utf8").replace("DEV = false", "DEV = true"));
    return out;
}

/**
 * The files under `dir` as a zip: each under a folder named `folder`, so
 * that unzipping it gives the one folder to load unpacked, or with no
 * folder, `manifest.json` at the top, as a signed package (`crx`) holds
 * them. The same files make the same bytes: every entry has the zip
 * format's earliest date.
 *
 * @param {string} dir @param {string} [folder]
 * @returns {Buffer}
 */
export function zip(dir, folder = "") {
    /** @type {Buffer[]} */
    const local = [];
    /** @type {Buffer[]} */
    const central = [];
    let offset = 0;
    for (const path of files(dir)) {
        const inside = relative(dir, path).split("\\").join("/");
        const name = Buffer.from(folder === "" ? inside : `${folder}/${inside}`);
        const data = readFileSync(path);
        const packed = deflateRawSync(data);
        // version 2.0, UTF-8 names, deflated, 1980-01-01 00:00, then crc and sizes
        /** @type {[number, number][]} */
        const common = [[20, 2], [0x0800, 2], [8, 2], [0, 2], [33, 2], [crc32(data), 4], [packed.length, 4], [data.length, 4], [name.length, 2], [0, 2]];
        const head = fields([[0x04034b50, 4], ...common]);
        local.push(head, name, packed);
        central.push(fields([[0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]), name);
        offset += head.length + name.length + packed.length;
    }
    const size = central.reduce((n, b) => n + b.length, 0);
    const count = central.length / 2;
    const end = fields([[0x06054b50, 4], [0, 2], [0, 2], [count, 2], [count, 2], [size, 4], [offset, 4], [0, 2]]);
    return Buffer.concat([...local, ...central, end]);
}

/**
 * The files under `dir` as a signed package, a CRX3 file: a header
 * holding the key's public half, the id it gives, and an RSA signature
 * over that id and the zip that follows (`zip`, with no folder). A
 * browser that installs packages checks the signature and takes the
 * extension's id from the key, and takes an update only when the same
 * key signed it. The same files and key make the same bytes.
 *
 * @param {string} dir @param {string | KeyObject} privateKey  an RSA key: PEM, or a key object
 * @returns {Buffer}
 */
export function crx(dir, privateKey) {
    const key = privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey);
    if (key.asymmetricKeyType !== "rsa") throw new Error(`a package is signed with an RSA key, not ${key.asymmetricKeyType}`);
    const publicKey = createPublicKey(key).export({ type: "spki", format: "der" });
    const archive = zip(dir);
    // SignedData { crx_id = 1 }: the id as bytes, the first 16 of the key's SHA-256
    const signedData = proto(1, createHash("sha256").update(publicKey).digest().subarray(0, 16));
    const signature = sign("sha256", Buffer.concat([Buffer.from("CRX3 SignedData\0"), u32(signedData.length), signedData, archive]), key);
    // CrxFileHeader { sha256_with_rsa = 2: AsymmetricKeyProof { public_key = 1, signature = 2 }, signed_header_data = 10000 }
    const header = Buffer.concat([proto(2, Buffer.concat([proto(1, publicKey), proto(2, signature)])), proto(10000, signedData)]);
    return Buffer.concat([Buffer.from("Cr24"), u32(3), u32(header.length), header, archive]);
}

/**
 * The update manifest a package's `update_url` names: the version the
 * studio offers and where it's served, with its SHA-256, which the
 * browser checks against what it downloads before installing it.
 *
 * @param {{ id: string, version: string, codebase: string, bytes: Buffer }} pkg
 * @returns {string}
 */
export function updateManifest({ id, version, codebase, bytes }) {
    const hash = createHash("sha256").update(bytes).digest("hex");
    return [
        "<?xml version='1.0' encoding='UTF-8'?>",
        "<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>",
        `  <app appid='${id}'>`,
        `    <updatecheck codebase='${codebase}' version='${version}' hash_sha256='${hash}' />`,
        "  </app>",
        "</gupdate>",
        "",
    ].join("\n");
}

/**
 * @typedef {{ pub: string, id: string, crx: string, updates: string, env: string }} Package
 *   `pub`: the public half of its key, a path from the repository's top
 *   (or an absolute one);
 *   `id`: the id that key gives; `crx`, `updates`: where the site serves
 *   the package and its update manifest; `env`: the variable `--sign`
 *   reads the private half from (PEM).
 */

/** The packages the studio's site serves, each its own extension, signed
 *  with a key of its own. @type {{ browsing: Package, filters: Package }} */
export const PACKAGES = {
    browsing: { pub: "extension/crx-key.pub", id: CRX_EXTENSION_ID, crx: EXTENSION_CRX, updates: EXTENSION_UPDATES, env: "EXTENSION_CRX_KEY" },
    filters: { pub: "extensions/filters/crx-key.pub", id: CRX_FILTERS_ID, crx: FILTERS_CRX, updates: FILTERS_UPDATES, env: "FILTERS_CRX_KEY" },
};

/**
 * `dir`, a crx build of `pkg`'s extension, signed with `privateKey`, and
 * its update manifest: each file's path in the site (`pkg.crx`,
 * `pkg.updates`) and its contents. The build must carry the package's
 * public key and name its update manifest, and the key must be that
 * public key's private half, so what is signed is the build the studio
 * offers, under the id it says.
 *
 * @param {{ dir: string, pkg: Package, privateKey: string }} opts
 * @returns {[string, Buffer | string][]}
 */
export function pack({ dir, pkg, privateKey }) {
    const expected = readFileSync(resolve(here, "..", pkg.pub), "utf8").trim();
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    if (manifest.key !== expected) throw new Error(`${dir} isn't the package's build: its manifest's key isn't ${pkg.pub}`);
    if (manifest.update_url !== SITE + pkg.updates) throw new Error(`${dir} names ${manifest.update_url} for its updates, not ${SITE + pkg.updates}`);
    const given = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
    if (given !== expected) throw new Error(`the signing key isn't the private half of ${pkg.pub}: it gives id ${idOf(given)}, not ${pkg.id}`);
    const bytes = crx(dir, privateKey);
    return [
        [pkg.crx, bytes],
        [pkg.updates, updateManifest({ id: pkg.id, version: manifest.version, codebase: SITE + pkg.crx, bytes })],
    ];
}

/** A protobuf field of bytes: its tag, its length, then `bytes`. @param {number} field @param {Buffer} bytes */
function proto(field, bytes) {
    return Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes]);
}

/** @param {number} n */
function varint(n) {
    const out = [];
    for (; n > 0x7f; n = Math.floor(n / 128)) out.push((n % 128) | 0x80);
    out.push(n);
    return Buffer.from(out);
}

/** @param {number} n */
function u32(n) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
}

/** Little-endian fields, each `[value, bytes]`. @param {[number, number][]} list */
function fields(list) {
    const b = Buffer.alloc(list.reduce((n, [, size]) => n + size, 0));
    let at = 0;
    for (const [value, size] of list) at = size === 2 ? b.writeUInt16LE(value, at) : b.writeUInt32LE(value >>> 0, at);
    return b;
}

/** Every file under `dir`, sorted. @param {string} dir @returns {string[]} */
function files(dir) {
    return readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

/** An unpacked extension's id from its manifest key: the first 128 bits
 *  of the key's SHA-256, each hex digit spelled a to p. @param {string} key */
export function idOf(key) {
    const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
    return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    /** The value after `flag`, a directory, or null without the flag. @param {string} flag @param {string} example */
    const dirAfter = (flag, example) => {
        const at = args.indexOf(flag);
        if (at < 0) return null;
        const dir = args[at + 1];
        if (!dir || dir.startsWith("--")) throw new Error(`${flag} takes a directory: ${flag} ${example}`);
        return dir;
    };
    /** @param {Package} pkg */
    const keyOf = (pkg) => {
        const key = process.env[pkg.env];
        if (!key) throw new Error(`signing ${pkg.id} needs its key, as PEM, in ${pkg.env}`);
        return key;
    };
    const site = dirAfter("--sign", "dist");
    const filters = dirAfter("--filters", "extensions/filters/dist/crx");
    if (filters !== null && site === null) throw new Error("--filters names a build for --sign to sign: --sign dist --filters <dir>");
    if (site !== null) {
        /** @type {[Package, string][]} */
        const signing = [[PACKAGES.browsing, build("crx")]];
        if (filters !== null) signing.push([PACKAGES.filters, filters]);
        // every package signed before anything is written
        const files = signing.flatMap(([pkg, dir]) => pack({ dir, pkg, privateKey: keyOf(pkg) }));
        for (const [at, data] of files) {
            const path = join(site, at.slice(1));
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, data);
            console.log(`wrote ${path}`);
        }
    } else {
        const mode = args.includes("--dev") ? "dev" : args.includes("--site") ? "site" : args.includes("--crx") ? "crx" : "prod";
        const out = build(mode);
        console.log(`built ${out}${MODES[mode] ? ` (id ${MODES[mode].id})` : ""}`);
    }
}

import { isBinaryAppFile } from "../app-assets.js";
import { bareImports, buildAppPage } from "../app-html.js";
import { PLOTLY_URL } from "../cdn.js";

/**
 * @typedef {{ hubId: string, appId: string, databaseId: string, title: string }} AppIdentity
 * @typedef {AppIdentity & { revision: string }} AppRevision
 * @typedef {AppRevision & { page: import("../app-html.js").AppPage, liveDependencies: string[] }} AppPackage
 */

/** @param {string} path */
function checkPath(path) {
    if (typeof path !== "string" || !path.startsWith("app/") || /[\\\0]/.test(path)
        || path.split("/").some((part) => !part || part === "." || part === "..")) {
        throw new Error("Expected a file under app/");
    }
}

/**
 * Advisory, not a proof of offline availability. Check the author's
 * sources, since every generated page includes the full CDN import map
 * and the Hub bridge, even when the app never uses either.
 * @param {Record<string, string>} files
 * @param {import("../app-html.js").AppPage} page
 */
function liveDependencies(files, page) {
    const source = Object.entries(files).filter(([path]) => /\.(js|html|css)$/.test(path)).map(([, text]) => text).join("\n");
    const live = [];
    if (bareImports(source).size || /\bimport\s*\(\s*[^\s'"]/.test(source)) live.push("External modules");
    if (page.html.includes(PLOTLY_URL)) live.push("Plotly");
    if (/(?:https?:|wss?:)\/\/|['"]\/\/|\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/i.test(source)) live.push("Network");
    if (page.needs.model || /\bagex\s*\.\s*model\b/.test(source)) live.push("Hub model");
    if (/\bagex\s*\.\s*task\b/.test(source)) live.push("Hub tasks");
    if (page.needs.secrets.length) live.push("Hub secrets");
    if (/\bgetCacheValue\s*\(/.test(source)) live.push("Hub cache");
    return live;
}

/**
 * Build from approved inputs only. Copy just the installation fields and
 * visible asset bytes (a subarray can share a larger backing buffer).
 * No preview options such as variables, storage seeds or grants pass through.
 * @param {AppRevision} identity
 * @param {{ files: Record<string, string>, binaries?: Record<string, Uint8Array> }} approved
 * @returns {Promise<AppPackage>}
 */
export async function buildAppPackage({ hubId, appId, databaseId, revision, title }, { files, binaries = {} }) {
    if (![hubId, appId, databaseId, revision, title].every((s) => typeof s === "string" && s.trim())) {
        throw new Error("Missing app identity, revision or title");
    }
    const text = { ...files };
    for (const [path, value] of Object.entries(text)) {
        checkPath(path);
        if (typeof value !== "string" || isBinaryAppFile(path)) throw new Error("Invalid app text file");
    }
    if (!text["app/index.html"] && !text["app/main.js"]) throw new Error("Missing approved app entry point");
    /** @type {Record<string, Uint8Array>} */
    const appBinaries = {};
    for (const [path, bytes] of Object.entries(binaries)) {
        checkPath(path);
        if (!(bytes instanceof Uint8Array) || !isBinaryAppFile(path)) throw new Error("Invalid app binary");
        appBinaries[path] = new Uint8Array(bytes);
    }
    const page = await buildAppPage(text, { appBinaries });
    return { hubId, appId, databaseId, revision, title, page, liveDependencies: liveDependencies(text, page) };
}

/**
 * Read exactly the approved paths at one commit. The caller owns the
 * frozen view. Its temporary mounts aren't part of the approved revision.
 * @param {import("@agex-ts/world").Workspace} view
 * @param {AppIdentity} identity
 * @param {readonly string[]} approved
 */
export async function packageApp(view, identity, approved) {
    if (!view.frozen || Object.keys(view.files.attachments()).length) throw new Error("Expected a pinned app view without mounts");
    if (!Array.isArray(approved)) throw new Error("Expected approved app paths");
    const paths = new Set(approved);
    for (const path of paths) checkPath(path);
    /** @type {import("../app-files.js").AppFiles} */
    const { files, binaries } = { files: {}, binaries: {} };
    const decoder = new TextDecoder();
    for (const path of paths) {
        const bytes = await view.files.read(`/workspace/${path}`);
        if (isBinaryAppFile(path)) binaries[path] = bytes;
        else files[path] = decoder.decode(bytes);
    }
    return buildAppPackage({ ...identity, revision: view.head }, { files, binaries });
}

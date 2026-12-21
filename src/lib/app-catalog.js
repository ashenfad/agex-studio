/**
 * A Spoke's installed apps. Opening one reads only this device's catalog.
 * Keep the small listing separate from the page so a list never loads
 * every app's assets. A single conditional batch replaces both together.
 */
import { cborCodec, jsonCodec } from "@agex-ts/kvgit";
import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { z } from "zod";
import { reseedAppPage } from "./app-html.js";
import { checkBag } from "./app-storage.js";

const id = z.string().min(1).refine((value) => value === value.trim());
const summary = z.object({
    hubId: id, appId: id, databaseId: id, revision: id,
    title: z.string(),
    schemaVersion: z.number().int().nonnegative().optional(),
    liveDependencies: z.array(z.string()),
});

// Accept only the compiled app, including its binary assets. The declared
// need for a secret is metadata. A credential is never part of an install.
const built = z.object({
    html: z.string().min(1),
    storageShim: z.string().min(1),
    assets: z.array(z.object({ type: z.string(), bytes: z.instanceof(Uint8Array) })),
    needs: z.object({
        model: z.boolean(),
        secrets: z.array(z.object({
            name: z.string(), origins: z.array(z.string()), header: z.string(), why: z.string(),
        })),
    }),
});

/** @typedef {z.infer<typeof summary>} AppSummary */
/** @typedef {AppSummary & { page: import("./app-html.js").AppPage }} AppPackage */
/** @typedef {Record<string, string>} Preferences */
/** @typedef {import("@agex-ts/kvgit").KVStore} KVStore */

/** @param {string} hubId @param {string} appId */
function key(hubId, appId) {
    return JSON.stringify([id.parse(hubId), id.parse(appId)]);
}

/** @param {unknown} value */
function checked(value) {
    const bag = checkBag(value);
    if (!bag) throw new Error("Invalid app preferences");
    return bag;
}

/** Check the whole offer before touching a device database.
 * @param {AppPackage} pkg */
export function validateAppPackage(pkg) {
    const row = summary.parse(pkg);
    const page = built.parse(pkg.page);
    if (!page.html.includes(page.storageShim)) throw new Error("App page is missing its storage shim");
    return { row, page };
}

/** @param {() => Promise<KVStore>} connect */
export function appCatalog(connect) {
    return {
        /**
         * The caller finishes downloading and preparing the database before
         * calling install. Omit expectedRevision only for a first install.
         * Upgrades keep the database and every preference, even an empty bag.
         *
         * @param {AppPackage} pkg
         * @param {{ expectedRevision?: string, seed?: Preferences }} [options]
         * @returns {Promise<AppSummary>}
         */
        async install(pkg, { expectedRevision, seed = {} } = {}) {
            const { row, page } = validateAppPackage(pkg);
            const k = key(row.hubId, row.appId);
            const pin = "app:" + k;
            // Keep a tiny marker for each revision. Reusing an old revision
            // could let a stale tab replace an update the person just accepted.
            const marker = "seen:" + JSON.stringify([row.hubId, row.appId, row.revision]);
            const writes = new Map([
                [pin, cborCodec.encode(row)],
                ["page:" + k, cborCodec.encode(reseedAppPage(page, {}))],
                [marker, new Uint8Array([1])],
            ]);
            if (expectedRevision === undefined) writes.set("prefs:" + k, jsonCodec.encode(checked(seed)));

            const store = await connect();
            const before = await store.get(pin);
            const current = before ? summary.parse(cborCodec.decode(before)) : null;
            if (current?.revision !== expectedRevision) throw new Error("Installed app changed. Check its revision.");
            if (current && current.databaseId !== row.databaseId) throw new Error("An upgrade cannot change the app database.");
            const expected = new Map([[pin, before], [marker, null]]);
            if (!await store.casMany(expected, writes)) throw new Error("App changed or revision already installed.");
            return row;
        },

        /** @returns {Promise<AppSummary[]>} */
        async list() {
            const rows = [];
            for await (const [, value] of (await connect()).items("app:")) rows.push(summary.parse(cborCodec.decode(value)));
            return rows;
        },

        /** @param {string} hubId @param {string} appId @returns {Promise<AppPackage | null>} */
        async open(hubId, appId) {
            const k = key(hubId, appId);
            const pair = await (await connect()).getMany(["app:" + k, "page:" + k]);
            const pin = pair.get("app:" + k);
            if (!pin) return null;
            const page = pair.get("page:" + k);
            if (!page) throw new Error("Installed app page missing");
            return { ...summary.parse(cborCodec.decode(pin)), page: built.parse(cborCodec.decode(page)) };
        },

        /** @param {string} hubId @param {string} appId @returns {Promise<Preferences>} */
        async preferences(hubId, appId) {
            const bytes = await (await connect()).get("prefs:" + key(hubId, appId));
            return bytes ? checked(jsonCodec.decode(bytes)) : {};
        },

        /** @param {string} hubId @param {string} appId @param {Preferences} bag */
        async savePreferences(hubId, appId, bag) {
            const k = key(hubId, appId);
            const bytes = jsonCodec.encode(checked(bag));
            const store = await connect();
            if (!await store.has("app:" + k)) throw new Error("App is not installed");
            await store.set("prefs:" + k, bytes);
        },
    };
}

/** @type {Promise<IndexedDB> | undefined} */
let opening;
export const installedApps = appCatalog(() => opening ??= IndexedDB.open({ dbName: "agex-installed-apps" }).catch((error) => {
    opening = undefined;
    throw error;
}));

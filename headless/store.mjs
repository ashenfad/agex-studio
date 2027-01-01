import { lstat, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseEnv } from "node:util";
import { Sqlite } from "@agex-ts/kvgit/backends/sqlite";
import { Store } from "@agex-ts/world";
import { storeIdentity } from "../src/lib/hub/identity.js";

// A separate database holds the writer lock. SQLite releases it even
// after SIGKILL, without stale PID files or a timer that can expire.
/** @param {string} directory */
function lock(directory) {
    const db = new DatabaseSync(join(directory, "owner.sqlite"));
    try {
        db.exec("BEGIN IMMEDIATE");
        return db;
    } catch (error) {
        db.close();
        if (error.errcode === 5) throw new Error("Hub directory is already in use");
        throw error;
    }
}

/** @param {string} directory */
export async function readConfig(directory) {
    // Do not load arbitrary .env values into the process, browsers or workers.
    /** @type {NodeJS.Dict<string>} */
    let env;
    try {
        env = parseEnv(await readFile(join(directory, ".env"), "utf8"));
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        env = {};
    }
    return {
        providers: Object.fromEntries([
            "HUB_MODEL", "HUB_MODELS", "OPENAI_API_KEY", "OPENAI_BASE_URL",
            "COMPATIBLE_API_KEY", "COMPATIBLE_BASE_URL", "OPENROUTER_API_KEY",
            "ANTHROPIC_API_KEY", "MERIDIAN_BASE_URL", "MERIDIAN_API_KEY", "CHATGPT_ENABLED",
            "HUB_FOLD_BUDGET",
        ].filter(key => Object.hasOwn(env, key)).map(key => [key, env[key]])),
        phonicKey: env.PHONIC_API_KEY,
        nuanceKey: env.NUANCE_API_KEY,
        gistToken: env.HUB_GIST_TOKEN,
        historyDays: env.HUB_HISTORY_DAYS,
        signalRepo: env.HUB_SIGNAL_REPO,
        signalToken: env.HUB_SIGNAL_TOKEN,
    };
}

/** Validate the directory even for a read-only status check. @param {string} path */
export async function privateDirectory(path) {
    const directory = resolve(path);
    const stat = await lstat(directory);
    if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
        throw new Error("Expected a private Hub directory owned by this user (0700)");
    }
    return directory;
}

/** The Hub's directory, held so that no other process opens it.
 *  @param {string} path */
export async function holdHub(path) {
    const directory = await privateDirectory(path);
    const owner = lock(directory);
    return { directory, release: () => owner.close() };
}

// Init creates a new, private directory. Serve must never silently start
// with an empty store on a typo or a missing volume.
/** @typedef {Awaited<ReturnType<typeof openHubStore>>} HubStore */
/** @param {string} path @param {{ init?: boolean, name?: string }} [options] */
export async function openHubStore(path, { init = false, name } = {}) {
    if (init) await mkdir(resolve(path), { mode: 0o700 });
    const { directory, release } = await holdHub(path);
    const file = join(directory, "workspace.sqlite");
    /** @type {Sqlite | undefined} */
    let kv;
    function close() {
        try { kv?.close(); } finally { release(); }
    }
    try {
        if (!init && !(await lstat(file)).isFile()) throw new Error("Invalid Hub database");
        kv = await Sqlite.open({ path: file });
        const store = await Store.open(kv);
        if (!init && !await kv.has("studio/hub-identity")) throw new Error("Missing Hub identity");
        const identity = await storeIdentity(store, name);
        return { directory, store, identity, close };
    } catch (error) {
        close();
        throw error;
    }
}

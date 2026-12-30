// The Hub's own Python and its libraries, in `python/` of the Hub's folder:
// `cli.mjs python install` puts them there, and without it there's no Python.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LOCK = fileURLToPath(new URL("requirements.lock", import.meta.url));
const VERSION = "3.13";
const READY = "ready";
const INSTALL = "node headless/cli.mjs python install";

/** Where the Hub in `directory` keeps the libraries of this list. */
function places(/** @type {string} */ directory) {
    const root = join(directory, "python");
    const env = join(root, `libraries-${createHash("sha256").update(readFileSync(LOCK)).digest("hex").slice(0, 12)}`);
    return { root, env, home: join(root, "home"), python: join(env, "bin", "python") };
}

/** The Python that's installed, null without it. Libraries of an older list
 *  are removed once this one's are here, and aren't used until then.
 *  @param {string} directory the Hub's
 *  @returns {Promise<{ python: string, home: string } | null>} */
export async function findPython(directory) {
    const { root, env, home, python } = places(directory);
    const found = (await readdir(root).catch(() => [])).filter((name) => name.startsWith("libraries-"));
    if (!existsSync(join(env, READY))) {
        if (found.some((name) => existsSync(join(root, name, READY)))) console.warn(`Python is off: its libraries have changed. Run ${INSTALL}`);
        return null;
    }
    await Promise.all(found.map((name) => join(root, name)).filter((path) => path !== env).map((path) => rm(path, { recursive: true, force: true })));
    return { python, home };
}

/** @param {string} command @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
function run(command, args, env) {
    return new Promise((/** @type {(value?: void) => void} */ resolve, reject) => {
        const child = spawn(command, args, { stdio: "inherit", env });
        child.on("error", reject);
        child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} ${args[0]} failed`)));
    });
}

/** @param {string} directory the Hub's @param {{ uv?: string }} [options] */
export async function installPython(directory, { uv = "uv" } = {}) {
    if (!existsSync(directory)) throw new Error(`There's no Hub in ${directory}`);
    const { env, home, python } = places(directory);
    if (existsSync(join(env, READY))) return console.log("Python is already installed.");
    console.log("Agents on this Hub will run Python on this computer as you. Their code is checked, but the operating system doesn't limit it.");
    await rm(env, { recursive: true, force: true });
    await mkdir(home, { recursive: true });
    try {
        await run(uv, ["venv", "--quiet", "--managed-python", "--python", VERSION, env]);
        await run(uv, ["pip", "sync", "--require-hashes", "--compile-bytecode", "--python", python, LOCK]);
        // Also makes matplotlib's list of fonts, which takes a while once.
        await run(python, ["-I", "-c", "from nontainer import presets; presets.dataframes(); presets.plotting()"], { PATH: "/usr/bin:/bin", HOME: home, MPLCONFIGDIR: home });
        await writeFile(join(env, READY), "");
    } catch (error) {
        await rm(env, { recursive: true, force: true });
        if (error.code === "ENOENT") throw new Error("This needs uv: https://docs.astral.sh/uv/getting-started/installation/");
        throw error;
    }
    console.log("Python is installed. Restart the Hub to use it.");
}

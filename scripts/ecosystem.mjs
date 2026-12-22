// The packages the studio is built from, read from disk: a package's
// `exports` don't offer its README or its list of subpaths to an import.
// For Studio's build (`vite.config.js`) and the Hub.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const NAMES = ["agex-ts", "@agex-ts/world", "@agex-ts/kvgit", "@agex-ts/termish", "@agex-ts/kvsql"];

/** @returns {{ version: string, exports?: Record<string, unknown> }} */
const manifest = (/** @type {string} */ dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const packages = () => NAMES.map((name) => [name, join(root, "node_modules", name)]);

/** The studio's README and each package's, with its version, for the
 *  agex-ecosystem skill. */
export function packageReadmes() {
    return Object.fromEntries([["agex-studio", root], ...packages()].map(([name, dir]) =>
        [name, { version: manifest(dir).version, readme: readFileSync(join(dir, "README.md"), "utf8") }]));
}

/** Each package's version and the subpaths its `exports` offer, for the
 *  import map that gives an app these same versions. */
export function ecosystemPackages() {
    return Object.fromEntries(packages().map(([name, dir]) => {
        const { version, exports = {} } = manifest(dir);
        const subpaths = Object.keys(exports)
            .filter((key) => key !== "." && key !== "./package.json" && !key.includes("*"))
            .map((key) => key.slice(2));
        return [name, { version, subpaths }];
    }));
}

/** A Vite plugin: `read()`'s value as the default export of module `id`.
 *  @param {string} id @param {() => unknown} read */
export function dataModule(id, read) {
    return {
        name: id,
        resolveId: (/** @type {string} */ source) => (source === id ? `\0${id}` : null),
        load: (/** @type {string} */ loaded) => (loaded === `\0${id}` ? `export default ${JSON.stringify(read())}` : null),
    };
}

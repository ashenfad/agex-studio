// Run integration tests or the Hub with an adjacent built agex-ts checkout.
// Use package self references so Node applies the actual package exports,
// including subpaths. Never rewrite the installed browser dependencies.
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

if (import.meta.main) {
    const [, , root, ...args] = process.argv;
    if (!root || !args.length) throw new Error("Expected an agex-ts checkout and a Node command");
    const child = spawnSync(process.execPath, ["--import", import.meta.url, ...args], {
        stdio: "inherit", env: { ...process.env, HUB_LIB_ROOT: resolve(root) },
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
} else {
    const packages = new Map(["agex-ts", "@agex-ts/world", "@agex-ts/kvsql"].map(name => [
        name, pathToFileURL(resolve(process.env.HUB_LIB_ROOT, "packages", name.split("/").at(-1), "package.json")).href,
    ]));
    // Share one kvgit instance across both builds, including error classes.
    packages.set("@agex-ts/kvgit", new URL("../package.json", import.meta.url).href);
    registerHooks({
        resolve(specifier, context, nextResolve) {
            for (const [name, parentURL] of packages) {
                if (specifier === name || specifier.startsWith(name + "/")) return nextResolve(specifier, { ...context, parentURL });
            }
            return nextResolve(specifier, context);
        },
    });
}

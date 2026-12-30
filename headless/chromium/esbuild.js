// The agent's `esbuild` command: local Studio's own bridge, with the same
// esbuild-wasm, on source the agent wrote. It gets the files it's given
// and nothing of this machine's.
import { ESBUILD_URL, ESBUILD_WASM_URL } from "../../src/lib/cdn.js";
import { lib, openPage } from "./page.js";

const { origin } = new URL(ESBUILD_URL);
// It compiles in a worker of its own, made from a blob.
const POLICY = `default-src 'none'; script-src 'self' ${origin} 'wasm-unsafe-eval'; worker-src blob:; connect-src ${origin}`;
const OWN = ["esbuild-bridge.js", "bytes.js", "cdn.js"];
/** What esbuild's module may bring with it: its own parts, and the CDN's
 *  stand-ins for Node's. */
const PARTS = [ESBUILD_URL, `${origin}/node/`];

/** @type {(browser: import("../browser-pool.mjs").Contexts, packages: import("./packages.js").Packages, args: Parameters<typeof import("../../src/lib/esbuild-bridge.js").runEsbuild>[0]) => ReturnType<typeof import("../../src/lib/esbuild-bridge.js").runEsbuild>} */
export async function bundle(browser, packages, args) {
    // Before a page waits on them, and says less of what's wrong.
    for (const url of [ESBUILD_URL, ESBUILD_WASM_URL]) {
        if ((await packages(url).catch(() => null))?.status !== 200) throw new Error("the Hub couldn't download esbuild; try again");
    }
    const { step, close } = await openPage(browser, {
        policy: POLICY,
        serve: (at) => OWN.includes(at.slice(1)) ? lib(at.slice(1)) : PARTS.some((part) => at.startsWith(part)) ? packages(at) : null,
    });
    try {
        return await step(async (args) => (await import("/esbuild-bridge.js")).runEsbuild(args), args);
    } finally {
        await close();
    }
}

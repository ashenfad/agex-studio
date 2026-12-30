// Run by `test-app.mjs`: builds the test's page from the source local
// Studio is, and prints it. In a process of its own, since a build takes
// over a gigabyte, and the Hub would keep a good part of that.
import { build } from "vite";
import { fileURLToPath } from "node:url";
import { dataModule, ecosystemPackages } from "../../scripts/ecosystem.mjs";

// One output, which isn't watched.
const { output } = /** @type {import("vite").Rollup.RollupOutput} */ (await build({
    configFile: false, envDir: false, logLevel: "error",
    root: fileURLToPath(new URL("../..", import.meta.url)),
    plugins: [dataModule("virtual:ecosystem-packages", ecosystemPackages)],
    build: {
        write: false, target: "esnext", modulePreload: false,
        rollupOptions: {
            input: fileURLToPath(new URL("../../src/lib/hub/test-page.js", import.meta.url)),
            output: { format: "es", entryFileNames: "page.js", inlineDynamicImports: true },
        },
    },
}));
process.stdout.write(/** @type {import("vite").Rollup.OutputChunk} */ (output.find(({ fileName }) => fileName === "page.js")).code);

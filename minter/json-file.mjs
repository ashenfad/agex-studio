import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * A JSON file in `dir`: read whole, written atomically (a temporary
 * file renamed over it), readable by this account only (0600, in a
 * 0700 directory).
 *
 * @param {string} dir @param {string} name
 */
export function jsonFile(dir, name) {
    const file = join(dir, name);
    return {
        async read() {
            try {
                return JSON.parse(await readFile(file, "utf8"));
            } catch (error) {
                if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
                throw error;
            }
        },
        /** @param {any} value */
        async write(value) {
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await chmod(dir, 0o700);
            const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
            await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
            await rename(temp, file);
        },
    };
}

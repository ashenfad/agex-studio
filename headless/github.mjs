import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** The token `gh` is signed in with on this computer, or null. */
export async function ghToken() {
    try {
        const { stdout } = await promisify(execFile)("gh", ["auth", "token", "--hostname", "github.com"], {
            timeout: 10000, maxBuffer: 8192,
        });
        return stdout.trim() || null;
    } catch {
        // Don't surface child output.
        return null;
    }
}

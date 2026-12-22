import { closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * A SQLite file of the Hub's own in `directory`, readable by this user
 * only. The caller holds openHubStore's private directory lock. Keep what
 * goes in it out of workspace history, replica exports and app storage.
 *
 * An existing file without its tables is damaged: only a new one gets
 * `schema`, so that what it held is never silently taken as empty.
 *
 * @param {string} directory @param {string} name
 * @param {string} what for the error, like "model"
 * @param {string} schema
 */
export function openPrivateDb(directory, name, what, schema) {
    const file = join(directory, name);
    let fresh = false;
    try {
        closeSync(openSync(file, "wx", 0o600));
        fresh = true;
    } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const stat = lstatSync(file);
        if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
            throw new Error(`Expected a private Hub ${what} database owned by this user`);
        }
    }
    const db = new DatabaseSync(file);
    try {
        if (fresh) db.exec(schema);
        return db;
    } catch (error) {
        db.close();
        throw error;
    }
}

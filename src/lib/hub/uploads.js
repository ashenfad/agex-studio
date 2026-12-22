import { formatBytes } from "../bytes.js";

/** The bytes one call carries. A connection ends when a message is too long. */
const PART = 1024 * 1024;
/** The most added at a time. The Hub holds it all until the last part is
 *  in, and every device with the session downloads it. */
export const UPLOAD_LIMIT = 50 * 1024 * 1024;
const MOST_FILES = 500;
/** Uploads one connection may have under way. */
const AT_ONCE = 4;

/** @typedef {{ name: string, size: number }} UploadFile */

/** Why these can't be added, or empty. @param {readonly UploadFile[]} files */
export function uploadProblem(files) {
    if (files.length > MOST_FILES) return `That’s ${files.length} files. A Hub takes up to ${MOST_FILES} at a time.`;
    const long = files.find(({ name }) => name.length > 255);
    if (long) return `“${long.name.slice(0, 40)}…” has too long a name.`;
    const size = files.reduce((sum, file) => sum + file.size, 0);
    if (size <= UPLOAD_LIMIT) return "";
    const what = files.length === 1 ? `“${files[0].name}” is` : "These files come to";
    return `${what} ${formatBytes(size)}. A Hub takes up to ${UPLOAD_LIMIT / 1024 / 1024} MB at a time.`;
}

/** @param {unknown} files @returns {files is UploadFile[]} */
export function isUpload(files) {
    return Array.isArray(files) && files.length > 0 && files.every((file) => file && typeof file === "object"
        && Object.keys(file).length === 2 && typeof file.name === "string" && !file.name.includes("\0") && Number.isSafeInteger(file.size) && file.size >= 0)
        && !uploadProblem(files);
}

/** @param {unknown} bytes @returns {bytes is Uint8Array} */
export function isUploadPart(bytes) {
    return bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= PART;
}

/** The files' bytes in order, as the calls carry them.
 *  @param {readonly { bytes: Uint8Array }[]} files */
export function* uploadParts(files) {
    for (const { bytes } of files) {
        // A copy: a view would send all it's a view of.
        for (let at = 0; at < bytes.length; at += PART) yield bytes.slice(at, at + PART);
    }
}

/** What one connection has sent and not yet added. It goes with the
 *  connection, so one cut off leaves nothing behind. */
export function stagedUploads() {
    /** @type {Map<string, { parts: Uint8Array[], size: number }>} */
    const staged = new Map();
    /** @param {string} name @param {string} id */
    const keyOf = (name, id) => JSON.stringify([name, id]);
    return {
        /** @param {string} name  the session's @param {string} id @param {Uint8Array} bytes */
        add(name, id, bytes) {
            const key = keyOf(name, id);
            const upload = staged.get(key) ?? { parts: [], size: 0 };
            if (!staged.has(key) && staged.size >= AT_ONCE) throw new Error("Too many uploads at once. Try again when one is done.");
            staged.set(key, upload);
            upload.parts.push(bytes);
            upload.size += bytes.length;
            if (upload.size > UPLOAD_LIMIT) {
                staged.delete(key);
                throw new Error("The upload is too large.");
            }
        },
        /** The whole of it, as its files.
         *  @param {string} name @param {string} id @param {readonly UploadFile[]} files */
        async take(name, id, files) {
            const key = keyOf(name, id);
            const { parts, size } = staged.get(key) ?? { parts: [], size: 0 };
            staged.delete(key);
            if (size !== files.reduce((sum, file) => sum + file.size, 0)) throw new Error("The upload is incomplete. Try again.");
            const all = new Blob(/** @type {BlobPart[]} */ (parts));
            const taken = [];
            let at = 0;
            for (const file of files) {
                taken.push({ name: file.name, bytes: new Uint8Array(await all.slice(at, at + file.size).arrayBuffer()) });
                at += file.size;
            }
            return taken;
        },
        close: () => staged.clear(),
    };
}

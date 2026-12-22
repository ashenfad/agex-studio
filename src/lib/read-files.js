/**
 * The bytes of files the browser handed over (picked, dropped, pasted).
 * Any the session won't take are refused before they're read.
 *
 * @param {Pick<import("./session-view.js").SessionView, "refuses">} session
 * @param {Iterable<File>} list
 * @param {(f: File, i: number) => string} [nameOf]
 */
export async function readFiles(session, list, nameOf = (f) => f.name) {
    const files = [...list].map((file, i) => ({ file, name: nameOf(file, i), size: file.size }));
    const problem = session.refuses?.(files.map(({ name, size }) => ({ name, size })));
    if (problem) throw new Error(problem);
    return Promise.all(files.map(async ({ file, name }) => ({ name, bytes: new Uint8Array(await file.arrayBuffer()) })));
}

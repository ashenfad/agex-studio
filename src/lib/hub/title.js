/** A name made for a session (`newName`): `sleepy-otter`, or the
 *  `s-<time>-<random>` that sessions were given before. */
const MADE = /^([a-z]+(-[a-z]+){1,2}|s-[a-z0-9]+-[a-z0-9]+)$/;

/** A session's name for the person. One not titled yet goes by its own
 *  name, like the `home` a new Hub starts with, unless that was made for
 *  it.
 *  @param {{ name: string, title?: string }} session */
export function titleOf({ name, title }) {
    return title || (MADE.test(name) ? "New session" : name);
}

/** A title from a session's first prompt: its first line, cut short.
 *  @param {string} prompt */
export function titleFrom(prompt) {
    const line = prompt.trim().split("\n")[0] ?? "";
    return line.length > 60 ? `${line.slice(0, 57)}…` : line || "Untitled";
}

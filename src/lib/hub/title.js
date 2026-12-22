/** A session's name for the person. One not titled yet goes by its own
 *  name, like the `home` a new Hub starts with, unless that's an ID made
 *  for it (`newName`).
 *  @param {{ name: string, title?: string }} session */
export function titleOf({ name, title }) {
    return title || (/^s-[a-z0-9]+-[a-z0-9]+$/.test(name) ? "New session" : name);
}

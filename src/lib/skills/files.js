/** Skills from their files, for local Studio (`index.js`) and the Hub
 *  (`headless/agent.mjs`), which read them differently. */

/** @typedef {{ name: string, files: Record<string, string> }} Skill */

/**
 * The agex-ecosystem skill's references: the studio's README and each
 * package's, as `references/<name>.md` (a scoped name without its
 * scope), each opening with the name and version it was taken from.
 *
 * @param {Record<string, { version: string, readme: string }>} packages
 * @returns {Record<string, string>}
 */
export function readmeFiles(packages) {
    /** @type {Record<string, string>} */
    const out = {};
    for (const [name, { version, readme }] of Object.entries(packages)) {
        out[`./agex-ecosystem/references/${name.split("/").at(-1)}.md`] = `<!-- ${name} ${version} -->\n${readme}`;
    }
    return out;
}

/** Where an agent works: local Studio's browser tab, or the Hub.
 *  @typedef {"tab" | "hub"} Place */

/**
 * A skill's text for `place`: what stands between `<!--tab-->` and
 * `<!--/tab-->` only in local Studio, and between `<!--hub-->` and
 * `<!--/hub-->` only on the Hub.
 *
 * @param {string} text @param {Place} place
 */
const textFor = (text, place) =>
    text.replace(/<!--(tab|hub)-->\n?([\s\S]*?)<!--\/\1-->\n?/g, (_, only, inner) => (only === place ? inner : ""));

/**
 * Skills from files by path (`./<name>/<rel>`), one per directory, in
 * name order, their guidance as `place` has it. One with none for `place`
 * is left out: its whole `SKILL.md` is marked for the other.
 *
 * @param {Record<string, string>} sources
 * @param {Place} [place]
 * @returns {Skill[]}
 */
export function skillsFrom(sources, place = "tab") {
    /** @type {Map<string, Record<string, string>>} */
    const byName = new Map();
    for (const path of Object.keys(sources).sort()) {
        const [, name, ...rest] = path.split("/");
        if (name === undefined || rest.length === 0) continue;
        const files = byName.get(name) ?? {};
        const text = /** @type {string} */ (sources[path]);
        files[rest.join("/")] = rest.length === 1 && rest[0] === "SKILL.md" ? textFor(text, place) : text;
        byName.set(name, files);
    }
    return [...byName].filter(([, files]) => files["SKILL.md"] !== "").map(([name, files]) => ({ name, files }));
}

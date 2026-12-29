/**
 * What a session takes up in the store, and what leaving its history
 * behind would give back.
 *
 * Read from kvgit's trees, which name each value by its content and
 * record its size, so no value is read. Content is stored once however
 * many commits and sessions have it: what another session or a published
 * app has too isn't given back when this one goes. What only expired
 * commits had is gone, its nodes too, so none of it is counted.
 */

import { STORAGE_VERSION, ancestryDelta } from "@agex-ts/kvgit";
import { kept } from "../src/lib/snapshot.js";

/** The layout this reads. */
const LAYOUT = 4;
/** Tree nodes read before others get a turn. */
const PIECE = 200;

const decoder = new TextDecoder();
/** @param {Uint8Array} bytes */
const parsed = (bytes) => JSON.parse(decoder.decode(bytes));

/** Values by content: what each takes. @typedef {Map<string, number>} Contents */

/**
 * @param {import("@agex-ts/world").Store} store
 * @param {string} name
 * @returns {Promise<import("../src/lib/hub/port-host.js").SessionSize>}
 */
export async function sessionSize({ repo }, name) {
    if (STORAGE_VERSION !== LAYOUT) throw new Error("This store’s layout isn’t one sizes are read from.");
    const kv = repo.store;
    const head = await repo.branches.get(name);
    // Its delegates and its own tags go when it does.
    const its = (/** @type {string} */ ref, /** @type {string} */ mark) => ref === name || ref.startsWith(name + mark);
    /** @type {string[]} */
    const own = [];
    /** @type {string[]} */
    const others = [];
    for (const branch of await repo.branches.list()) (its(branch, ".") ? own : others).push(await repo.branches.get(branch));
    for (const [tag, commit] of await repo.tags.entries()) (its(tag, "/") ? own : others).push(commit);

    /** What the commits of `tips` have. @param {string[]} tips @param {string[]} [without] those of these left out */
    const contents = async (tips, without = []) => {
        const [commits, walked] = [new Set(), [...without]];
        for (const tip of new Set(tips)) {
            for (const commit of (await ancestryDelta(kv, tip, walked)).keys()) commits.add(commit);
            walked.push(tip);
        }
        return below(kv, [...commits]);
    };
    const [now, copied] = [await below(kv, [head]), await below(kv, [head], kept)];
    const mine = await contents(own, others);
    const theirs = await contents(others);

    let [history, freed] = [0, 0];
    for (const [content, size] of await contents([head])) if (!now.has(content)) history += size;
    for (const [content, size] of mine) if (!theirs.has(content) && !copied.has(content)) freed += size;
    return { current: total(now), history, freed };
}

/** @param {Contents} contents */
const total = (contents) => [...contents.values()].reduce((sum, size) => sum + size, 0);

/**
 * The values `commits` have, of the keys `wanted`. Trees share most of
 * their nodes, and each is read once.
 *
 * @param {import("@agex-ts/kvgit").KVStore} kv
 * @param {string[]} commits
 * @param {(key: string) => boolean} [wanted]
 */
async function below(kv, commits, wanted = () => true) {
    /** @type {Contents} */
    const found = new Map();
    const roots = await kv.getMany(commits.map((commit) => `__commit_root__${commit}`));
    let next = new Set([...roots.values()].map((root) => String(parsed(root))));
    /** @type {Set<string>} */
    const seen = new Set();
    while (next.size > 0) {
        const level = [...next].filter((node) => !seen.has(node));
        next = new Set();
        for (let i = 0; i < level.length; i += PIECE) {
            const nodes = level.slice(i, i + PIECE);
            for (const node of nodes) seen.add(node);
            for (const bytes of (await kv.getMany(nodes.map((node) => `kvgit:keyset:${node}`))).values()) {
                const { items = {}, children = {} } = parsed(bytes);
                for (const child of Object.values(children)) next.add(child);
                for (const [key, entry] of Object.entries(items)) {
                    if (!wanted(key)) continue;
                    const [content, { size }] = JSON.parse(atob(entry));
                    found.set(content, size ?? 0);
                }
            }
            await new Promise((resolve) => setImmediate(resolve));
        }
    }
    return found;
}

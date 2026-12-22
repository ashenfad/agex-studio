// Which sessions are in the trash. A session there keeps its branch, app
// data, schedule holds and model choice, so restoring it only takes this
// record away. Kept beside the sessions, outside every one, so undo and
// forks don't carry it. The Hub's directory lock makes this the only writer.
const prefix = "studio/trash/";
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const decode = bytes => JSON.parse(new TextDecoder().decode(bytes));

export class Trash {
    #store;
    /** By name: `at`, and `gone` once deleted for good. Devices drop their
     *  copy of a name listed here, never of one that's merely missing. */
    #rows = new Map();

    static async open(store) {
        const trash = new Trash();
        trash.#store = store;
        for await (const [key, bytes] of store.repo.store.items(prefix)) {
            trash.#rows.set(key.slice(prefix.length), decode(bytes));
        }
        // Stopped between deleting a session and recording it.
        for (const [name, row] of trash.#rows) {
            if (!row.gone && !await store.exists(name)) await trash.bury(name);
        }
        return trash;
    }

    /** Read synchronously wherever a session could open or run. */
    has = name => {
        const row = this.#rows.get(name);
        return !!row && !row.gone;
    };

    names() { return [...this.#rows.keys()].filter(this.has); }

    /** Deleted for good. An import can bring a name back. */
    async gone() {
        const names = [...this.#rows.keys()].filter(name => !this.has(name));
        const back = await Promise.all(names.map(name => this.#store.exists(name)));
        return names.filter((_, i) => !back[i]);
    }

    at(name) { return this.#rows.get(name)?.at ?? 0; }

    async #set(name, row) {
        await this.#store.repo.store.set(prefix + name, encode(row));
        this.#rows.set(name, row);
    }

    put(name) { return this.#set(name, { at: Date.now() }); }
    bury(name) { return this.#set(name, { at: Date.now(), gone: true }); }

    async restore(name) {
        await this.#store.repo.store.remove(prefix + name);
        this.#rows.delete(name);
    }
}

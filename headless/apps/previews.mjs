// What a session's app reaches from a device showing it. The device keeps
// its own copy of the database, so what comes here is what the copy can't
// do: change the tables, read the session's cache and call the model.
import { answerDb } from "../../src/lib/app-db-bridge.js";
import { serveAppPort } from "../../src/lib/hub/app-port.js";

export class HubPreviews {
    #apps;
    #agent;
    #studio;
    #store;
    #hubId;
    /** Each open app's connection, and the session it's for. */
    #open = new Map();
    /** Calls still winding down after their app closed. */
    #running = new Set();
    #closed = false;

    constructor({ apps, agent, studio, store, identity }) {
        this.#apps = apps;
        this.#agent = agent;
        this.#studio = studio;
        this.#store = store;
        this.#hubId = identity.id;
    }

    /** Serve session `name`'s app on `port`: the exchange with a device's
     *  copy of `databaseId`, or without one, the app's calls. */
    async open(port, name, databaseId) {
        let lost = false;
        const gone = () => { lost = true; };
        port.addEventListener("close", gone, { once: true });
        await this.#studio.known(name);
        if (databaseId) return void await this.#apps.serve(port, { hubId: this.#hubId, session: name, databaseId });
        if (lost || this.#closed) throw new Error("App disconnected");
        const database = () => this.#apps.database(name);
        const tracked = work => (args, options) => {
            const done = work(args, options);
            const settled = done.catch(() => {}).finally(() => this.#running.delete(settled));
            this.#running.add(settled);
            return done;
        };
        let unwatch = () => {};
        const served = serveAppPort(port, {
            // Made on first use, as in local Studio.
            database: tracked(async () => (await database()).databaseId),
            db: tracked(({ op, args }) => answerDb({ op, args }, database)),
            cache: tracked(({ key }) => this.#read(name, view => view.cache.get(String(key)))),
            task: tracked((args, options) => this.#agent.task(name, args, options)),
            model: tracked((args, options) => this.#agent.model(name, args, options)),
            answer: tracked(async ({ yes }) => this.#agent.answer(name, yes === true)),
        }, { onClose: () => {
            this.#open.delete(served);
            unwatch();
        } });
        this.#open.set(served, name);
        unwatch = this.#agent.watch(name, served.ask);
    }

    // As it stands in a running turn, like local Studio's.
    async #read(name, work) {
        const { ws } = this.#studio.opened(name) ?? {};
        if (ws) return work(ws);
        const view = await this.#store.resolve(name);
        try { return await work(view); }
        finally { await view.close(); }
    }

    /** Session `name` is going to the trash. */
    disconnect(name) {
        for (const [served, session] of [...this.#open]) if (session === name) served.close();
        this.#agent.forget(name);
    }

    async close() {
        this.#closed = true;
        for (const served of [...this.#open.keys()]) served.close();
        await Promise.all(this.#running);
    }
}

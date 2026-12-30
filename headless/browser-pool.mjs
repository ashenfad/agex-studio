// A Chromium for pages that keep nothing: started for the first, closed a
// while after the last, and replaced once it has grown too large. It keeps
// some of what its pages held even when they're gone, the graphics memory
// above all, and only ending it gives that back.
import { heldBy } from "./memory.mjs";

/** How long it stays with no page open. */
const IDLE_MS = 5 * 60_000;
/** What it may hold beside its pages' own processes, with none open and
 *  with some: a 3D app's graphics memory is in there too, 2 GB for one. */
const LARGE = 1_000_000_000;
const LARGE_OPEN = 3_000_000_000;
/** How long after a page it takes to let go of what it will. */
const SETTLE_MS = 3000;
/** Growth of its graphics memory worth asking it about, and how often at most. */
const GROWTH = 200_000_000;
const BREAKDOWNS = 5;

/** @typedef {import("playwright").Browser} Browser */
/** @typedef {import("playwright").BrowserContext} BrowserContext */
/** A context's maker. @typedef {Pick<Browser, "newContext">} Contexts */
/**
 * One browser, from its start to its end. `open` counts its contexts,
 * those being made too, and `held` is what it last had.
 * @typedef {{
 *   browser: Promise<Browser>, session?: import("playwright").CDPSession, began: number,
 *   pid?: number, open: number, pages: number, held: Reading | null, gpuSeen: number, breakdowns: number, over: boolean,
 *   idle?: NodeJS.Timeout, settling?: NodeJS.Timeout, ending?: Promise<void>,
 * }} Life
 */
/** What a browser holds beside its pages, `kept`, of it in its graphics
 *  process, `gpu`, and the most that ever held.
 * @typedef {{ kept: number, gpu: number, peak: number }} Reading */

/** @typedef {(before: Reading | null, after: Reading | null) => void} Then */

export class BrowserPool {
    #name;
    #launch;
    #log;
    #each;
    #read;
    #limits;
    /** The one new pages go to. @type {Life | null} */
    #life = null;
    /** All that haven't ended. @type {Set<Life>} */
    #lives = new Set();
    #closed = false;
    /** The browsers' names, by pid, for `watchMemory`. @type {Map<number, string>} */
    pids = new Map();

    /**
     * `each`: whether every context is logged, with what `newContext` is
     * told `about` it.
     *
     * @param {string} name @param {() => Promise<Browser>} launch
     * @param {{ log?: Pick<import("./memory.mjs").MemoryLog, "write">, each?: boolean, idle?: number, settle?: number, large?: number, largeOpen?: number, read?: typeof heldBy }} [options]
     */
    constructor(name, launch, { log, each = false, idle = IDLE_MS, settle = SETTLE_MS, large = LARGE, largeOpen = LARGE_OPEN, read = heldBy } = {}) {
        this.#name = name;
        this.#launch = launch;
        this.#log = log;
        this.#each = each;
        this.#read = read;
        this.#limits = { idle, settle, large, largeOpen };
    }

    /** Started, if it can be. */
    async ready() {
        const life = this.#use();
        try { await life.browser; } finally { this.#left(life); }
    }

    /** @param {Parameters<Browser["newContext"]>[0]} [options] @param {Record<string, unknown>} [about] kept, not copied: it may be added to until the context closes
     *  @returns {Promise<BrowserContext>} */
    async newContext(options, about = {}) {
        const life = this.#use();
        /** @type {BrowserContext} */
        let context;
        try {
            const browser = await life.browser;
            if (this.#each && this.#log && !life.held) await this.#reading(life);
            context = await browser.newContext(options);
        } catch (error) {
            this.#left(life);
            throw error;
        }
        const began = Date.now();
        life.pages++;
        context.once("close", () => {
            const seconds = Math.round((Date.now() - began) / 1000);
            this.#left(life, this.#each && this.#log && ((before, after) => {
                // Its peak is known only when it was a new one.
                const peak = before && after && after.peak > before.peak ? after.peak : null;
                this.#log.write("test", { ...about, seconds, open: life.open, before: before?.gpu ?? null, peak, after: after?.gpu ?? null });
            }));
        });
        if (this.#closed) {
            await context.close();
            throw new Error(`the ${this.#name} browser is closed`);
        }
        return context;
    }

    async close() {
        this.#closed = true;
        this.#life = null;
        await Promise.all([...this.#lives].map((life) => this.#end(life, "stopping")));
    }

    /** The browser for one more page, which `#left` ends. */
    #use() {
        if (this.#closed) throw new Error(`the ${this.#name} browser is closed`);
        const life = this.#life ??= this.#start();
        life.open++;
        clearTimeout(life.idle);
        return life;
    }

    #start() {
        /** @type {Life} */
        const life = { browser: this.#launch(), began: Date.now(), open: 0, pages: 0, held: null, gpuSeen: 0, breakdowns: 0, over: false };
        this.#lives.add(life);
        life.browser = life.browser.then(async (browser) => {
            browser.once("disconnected", () => {
                this.#over(life);
                // It ended without being told to.
                if (!life.ending) this.#ended(life, "ended");
            });
            life.session = await browser.newBrowserCDPSession().catch(() => undefined);
            for (const { type, id } of await this.#processes(life)) if (type === "browser") this.pids.set(life.pid = id, this.#name);
            return browser;
        });
        life.browser.catch(() => this.#over(life));
        return life;
    }

    /** @param {Life} life */
    #over(life) {
        life.over = true;
        this.#lives.delete(life);
        this.pids.delete(life.pid);
        if (this.#life === life) this.#life = null;
        clearTimeout(life.idle);
        clearTimeout(life.settling);
    }

    /** One page fewer. `then` gets what the browser holds once it has let
     *  go of the page, and what it did at the look before: what grows in
     *  between is told of once, however the pages overlap.
     *  @param {Life} life @param {Then | false} [then] */
    #left(life, then) {
        life.open--;
        if (!life.over && !life.ending && !life.open) {
            if (this.#life !== life) return void this.#settle(life, then).then(() => this.#end(life, "large"));
            life.idle = setTimeout(() => {
                if (this.#life === life) this.#life = null;
                void this.#end(life, "idle");
            }, this.#limits.idle);
            life.idle.unref();
        }
        void this.#settle(life, then);
    }

    /** @param {Life} life @param {Then | false} [then] */
    async #settle(life, then) {
        // Many pages in a row are looked at once, but each logged one by itself.
        await /** @type {Promise<void>} */ (new Promise((resolve) => {
            const timer = setTimeout(resolve, this.#limits.settle);
            timer.unref();
            if (then) return;
            clearTimeout(life.settling);
            life.settling = timer;
        }));
        const before = life.held;
        const held = life.over || life.ending ? null : await this.#reading(life);
        if (then) then(before, held);
        if (!held || life.over || life.ending) return;
        await this.#ask(life, held);
        // Pages it has open stay in it, and it ends with the last.
        if (held.kept <= (life.open ? this.#limits.largeOpen : this.#limits.large) || this.#life !== life) return;
        this.#life = null;
        clearTimeout(life.idle);
        if (!life.open) await this.#end(life, "large");
    }

    /** @param {Life} life @param {string} why */
    #end(life, why) {
        return life.ending ??= (async () => {
            const browser = await life.browser.catch(() => null);
            if (!browser || life.over) return;
            if (why !== "stopping") life.held = await this.#reading(life) ?? life.held;
            await browser.close().catch((error) => console.warn(`Hub: the ${this.#name} browser didn't close:`, error.message));
            this.#ended(life, why);
        })();
    }

    /** @param {Life} life @param {string} why */
    #ended({ began, pages, held }, why) {
        this.#log?.write("closed", { name: this.#name, why, freed: held?.kept ?? null, pages, minutes: Math.round((Date.now() - began) / 60_000) });
    }

    /** @param {Life} life @returns {Promise<{ type: string, id: number }[]>} */
    async #processes(life) {
        const { processInfo = [] } = await life.session?.send("SystemInfo.getProcessInfo").catch(() => null) ?? {};
        return processInfo;
    }

    /** @param {Life} life @returns {Promise<Reading | null>} */
    async #reading(life) {
        // A page's own process ends with it.
        const lasting = (await this.#processes(life)).filter(({ type }) => type !== "renderer");
        const held = await this.#read(lasting.map(({ id }) => id)).catch(() => new Map());
        if (!held.size) return null;
        const gpu = held.get(lasting.find(({ type }) => type === "GPU")?.id);
        return life.held = { kept: [...held.values()].reduce((sum, { now }) => sum + now, 0), gpu: gpu?.now ?? 0, peak: gpu?.peak ?? 0 };
    }

    /** Its own account of its graphics memory, when that has grown.
     *  @param {Life} life @param {Reading} held */
    async #ask(life, { gpu }) {
        if (!this.#log || gpu - life.gpuSeen < GROWTH || life.breakdowns >= BREAKDOWNS) return;
        life.gpuSeen = gpu;
        life.breakdowns++;
        const process = (await this.#processes(life)).find(({ type }) => type === "GPU");
        const parts = process && life.session && await breakdown(life.session, process.id).catch(() => null);
        if (parts?.length) this.#log.write("breakdown", { name: this.#name, gpu, parts });
    }
}

const TRACE_MS = 15_000;
const TRACE_MAX = 50_000_000;

/** What process `pid` says it holds, largest first: the names of its
 *  allocators, and nothing a page wrote.
 *  @param {import("playwright").CDPSession} session @param {number} pid @returns {Promise<[string, number][]>} */
export async function breakdown(session, pid) {
    const complete = /** @type {Promise<{ stream?: string }>} */ (new Promise((resolve, reject) => {
        session.once("Tracing.tracingComplete", resolve);
        setTimeout(() => reject(new Error("no answer")), TRACE_MS).unref();
    }));
    complete.catch(() => {});
    await session.send("Tracing.start", {
        transferMode: "ReturnAsStream",
        traceConfig: { recordMode: "recordUntilFull", includedCategories: ["disabled-by-default-memory-infra"], excludedCategories: ["*"], memoryDumpConfig: {} },
    });
    try {
        await session.send("Tracing.requestMemoryDump", { levelOfDetail: "detailed" });
    } finally {
        await session.send("Tracing.end");
    }
    const { stream } = await complete;
    let text = "";
    try {
        for (let done = false; !done;) {
            const { data, eof, base64Encoded } = await session.send("IO.read", { handle: stream, size: 1 << 20 });
            text += base64Encoded ? Buffer.from(data, "base64") : data;
            done = eof;
            if (text.length > TRACE_MAX) throw new Error("too much to read");
        }
    } finally {
        await session.send("IO.close", { handle: stream }).catch(() => {});
    }
    /** @type {Map<string, number>} */
    const sizes = new Map();
    for (const { ph, pid: from, args } of JSON.parse(text).traceEvents) {
        if (ph !== "v" || from !== pid) continue;
        for (const [name, { attrs }] of Object.entries(args.dumps?.allocators ?? {})) {
            // Two levels of its names say enough: below are single buffers.
            const bytes = parseInt(/** @type {any} */ (attrs)?.size?.value ?? "0", 16);
            if (name.split("/").length <= 2 && bytes > 5e6 && !name.startsWith("shared_memory/")) sizes.set(name, bytes);
        }
    }
    return [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 15);
}

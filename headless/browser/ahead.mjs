// The page set up ahead for a session's next test, while its agent works.
// It's what the next call would have started itself: the app as it is then,
// the same setup, and nothing done to it since. One that isn't is dropped,
// and the call starts its own.
import { appDigest } from "../../src/lib/app-files.js";

/** How often to look for a change. Two looks alike, and it's over. */
const LOOK_MS = 1000;
/** How long a page waits for a call. */
const IDLE_MS = 5 * 60_000;
/** Pages set up ahead at once, for all sessions. */
const AT_ONCE = 2;

/** @typedef {import("./test-app.mjs").Test} Test */
/** What a test runs on: `head` is the session's last commit, from before the rest was read.
 * @typedef {{ head: unknown, app: import("../../src/lib/app-files.js").AppFiles, variables: Record<string, string> }} Given */
/**
 * `running` is whether the agent is still at work, and `data` where the
 * session's database stands.
 * @typedef {{
 *   start(wanted: Record<string, unknown>, given: Given): Test,
 *   read(): Promise<Given>, head(): unknown, data(): Promise<unknown>, running(): boolean,
 * }} Host
 * @typedef {{
 *   wanted: Record<string, unknown>, key: string, head: unknown, test: Test | null,
 *   until: number, timer?: NodeJS.Timeout,
 * }} Next
 */

/** What decides the page a call starts with. @param {Record<string, unknown>} wanted @param {Given} given */
const keyOf = (wanted, { app, variables }) => JSON.stringify([wanted, appDigest(app), variables]);

/** Counts the pages of every session's `Ahead`. */
export class Pages { open = 0; }

export class Ahead {
    #host;
    #pages;
    #lookMs;
    /** @type {Next | null} */
    #next = null;

    /** @param {Host} host @param {Pages} pages @param {{ lookMs?: number }} [options] for tests */
    constructor(host, pages, { lookMs = LOOK_MS } = {}) {
        this.#host = host;
        this.#pages = pages;
        this.#lookMs = lookMs;
    }

    /** Set a page up for a call like the last. @param {Record<string, unknown>} wanted @param {Given} given */
    prepare(wanted, given) {
        this.drop();
        if (!this.#host.running() || this.#pages.open >= AT_ONCE) return;
        this.#pages.open++;
        /** @type {Next} */
        const next = { wanted, key: keyOf(wanted, given), head: given.head, test: null, until: Date.now() + IDLE_MS };
        this.#next = next;
        this.#start(next, given);
        next.timer = setInterval(() => void look(), this.#lookMs);
        next.timer.unref();
        let looking = false;
        /** The head at the last look, when it had moved. @type {unknown} */
        let moved;
        const look = async () => {
            if (looking) return;
            if (!this.#host.running() || Date.now() > next.until) return this.drop();
            looking = true;
            try {
                const head = this.#host.head();
                const wrote = !await this.#sameData(next.test);
                if (this.#next !== next || (head === next.head && !wrote)) return;
                // Once it has settled, as an agent edits one file after another.
                if (head !== next.head && head !== moved) return void (moved = head);
                const now = await this.#host.read();
                if (this.#next !== next) return;
                const key = keyOf(wanted, now);
                const same = key === next.key && !wrote && !next.test?.cached;
                Object.assign(next, { key, head: now.head });
                if (!same) this.#start(next, now);
            } catch {
                if (this.#next === next) this.drop();
            } finally { looking = false; }
        };
    }

    /** @param {Next} next @param {Given} given */
    #start(next, given) {
        void next.test?.close();
        const test = next.test = this.#host.start(next.wanted, given);
        test.settled.then((up) => {
            if (this.#next !== next || next.test !== test) return;
            // It did more than read, so not again unasked.
            if (test.acted) return this.drop();
            // One whose setup failed is no use. The next change may mend it.
            if (up) return;
            next.test = null;
            void test.close();
        });
    }

    /** Whether `test` has the database as it is, if it has it.
     *  @param {Test | null} test */
    async #sameData(test) {
        if (!test?.data) return true;
        const [then, now] = await Promise.all([test.data, this.#host.data()]);
        return then === now;
    }

    /** The page for a call that wants `wanted` of the app as it is, or null.
     *  It may still be setting up. Any other is dropped.
     *  @param {Record<string, unknown>} wanted @param {Given} given @returns {Promise<Test | null>} */
    async take(wanted, given) {
        const next = this.#next;
        const test = next?.test;
        if (next) next.test = null;
        this.drop();
        if (!next || !test) return null;
        const same = next.key === keyOf(wanted, given) && !(test.cached && next.head !== given.head)
            && await this.#sameData(test).catch(() => false);
        if (same && !test.closed) return test;
        void test.close();
        return null;
    }

    drop() {
        const next = this.#next;
        if (!next) return;
        this.#next = null;
        this.#pages.open--;
        clearInterval(next.timer);
        void next.test?.close();
    }
}

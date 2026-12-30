// What a session hands to other agents: `agex.task` from its code, and
// its delegates (`ws-sessions`). The runner, its limits and what each is
// told are local Studio's (`src/lib/delegates.js`). The Hub keeps their
// turns, for a device to look in on, and says when an answer has landed.
import { AGEX_STUB, Agent, AgentTasks, aiSdk, isLanguageModel, readRuns } from "agex-ts";
import { hostFactory, withCall, withStub } from "@agex-ts/world";
import { CollectingSessions, DelegateRunner, cancelRunning, doingOf, keepEvent, listed, unreadOf } from "../src/lib/delegates.js";
import { workspacePath } from "../src/lib/hub/workspace.js";
import { mounted } from "./expiry.mjs";

/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** @typedef {import("../src/lib/hub/contract.js").Observation} Observation */
/** @typedef {{ doing: string, live: { prompt: string, events: import("@agex-ts/world").TurnEvent[] } | null, opening: string | undefined }} DelegateTurn */

/** How long an answer may take to reach the inbox once its run is over. */
const LANDS_MS = 10_000;
/** How much of a task its card's title shows. */
const TASK_MAX = 300;

const NOT_SCHEDULED = "agex.task doesn't run in a schedule's own command here. Have the command ask a delegate instead: ws-sessions ask --wait 'task'.";
const NOT_NESTED = "A helper can't define tasks of its own. Do this one yourself.";

/**
 * `agex` in a session's code: helpers on scratch worlds, on the model
 * `modelNow` gives as each request goes, since the owner may choose
 * another meanwhile. A schedule runs unattended, and its model use is
 * counted by its delegates and wakes, so its own command can't call this.
 *
 * @param {() => import("agex-ts").AgentOptions["model"]} modelNow
 */
export function codeTasks(modelNow) {
    const provider = () => {
        const model = modelNow();
        return isLanguageModel(model) ? aiSdk(model) : model;
    };
    const agent = new Agent({
        settings: { maxTokens: 16000 },
        model: {
            name: "agex-hub:current",
            stream: (...args) => provider().stream(...args),
            transient: error => provider().transient(error),
            describe: error => provider().describe?.(error) ?? null,
        },
    });
    return withStub(hostFactory(ws => {
        const tasks = new AgentTasks(agent, ws, { scratch: true });
        const { commands, hostObjects } = ws.settings.profile;
        // World gives `ws-wake` to a schedule's run only, and `task` to a helper.
        const refusal = commands?.["ws-wake"] ? NOT_SCHEDULED : hostObjects?.task ? NOT_NESTED : null;
        return {
            map: withCall((call, data, items) => {
                if (refusal) throw new Error(refusal);
                return tasks.map(call, data, items);
            }),
        };
    }), AGEX_STUB);
}

/** One session's delegates, for as long as its workspace is open. */
export class Delegates {
    #ws;
    #inbox;
    #calls;
    #onAnswer;
    #closing = new AbortController();
    /** The workspaces of those at work, their own delegates' too.
     *  @type {Set<Workspace>} */
    #running = new Set();
    /** The run of each delegate at work: its turn so far, if one is on.
     *  @type {Map<string, DelegateTurn>} */
    #turns = new Map();
    /** @type {Set<{ name: string, listener: (update: Observation) => void }>} */
    #watchers = new Set();

    /** `agent` and `tools` are what a delegate runs with, by its name and
     *  its workspace. `onCollect` hears of each answer the session reads
     *  through `ws-sessions`, `onAnswer` that one may be waiting, `onBusy`
     *  when `busy` may have changed.
     *  @param {{
     *    ws: Workspace, inbox: import("@agex-ts/world").Inbox, calls: import("@agex-ts/world").CallTable,
     *    agent: (name: string) => Agent, tools: (ws: Workspace) => import("@agex-ts/world").Tool[],
     *    toolOptions: ReturnType<import("../src/lib/delegates.js").DelegateHost["toolOptions"]>,
     *    media: import("agex-ts").MediaOptions,
     *    onCollect: CollectingSessions["onCollect"], onAnswer: () => unknown,
     *    onBusy?: () => void,
     *  }} options */
    constructor({ ws, inbox, calls, agent, tools, toolOptions, media, onCollect, onAnswer, onBusy }) {
        this.#ws = ws;
        this.#inbox = inbox;
        this.#calls = calls;
        this.#onAnswer = onAnswer;
        const runner = new DelegateRunner(ws, {
            agent: ({ session }) => agent(session), tools, toolOptions: () => toolOptions, media: () => ({ media }),
            follow: name => this.#follow(name),
            hold: child => {
                this.#running.add(child);
                onBusy?.();
                return () => {
                    this.#running.delete(child);
                    onBusy?.();
                };
            },
        });
        this.helper = new CollectingSessions(ws, runner, { inbox, calls });
        this.helper.onCollect = onCollect;
    }

    get busy() { return this.#running.size > 0; }

    /** The commits those at work have mounted. */
    mounted() { return [...this.#running].flatMap(mounted); }

    /** @param {string} name @param {Observation} update */
    #emit(name, update) {
        for (const watcher of this.#watchers) {
            if (watcher.name !== name) continue;
            try { watcher.listener(structuredClone(update)); }
            catch { this.#watchers.delete(watcher); }
        }
    }

    /** @param {string} name @returns {import("../src/lib/delegates.js").Follower} */
    #follow(name) {
        /** @type {DelegateTurn} */
        const turn = { doing: "starting", live: null, opening: undefined };
        this.#turns.set(name, turn);
        return {
            begin: prompt => {
                turn.live = { prompt, events: [] };
                this.#emit(name, { type: "started", prompt });
            },
            // Told with the next event.
            opened: text => {
                if (turn.live) turn.live.prompt = turn.opening = text;
            },
            event: event => {
                turn.doing = doingOf(event) ?? turn.doing;
                if (!turn.live) return;
                keepEvent(turn.live.events, event);
                const { opening } = turn;
                turn.opening = undefined;
                this.#emit(name, { type: "event", event, ...(opening !== undefined && { prompt: opening }) });
            },
            ended: ({ status, text, message }) => {
                turn.live = null;
                this.#emit(name, { type: "ended", status: /** @type {import("@agex-ts/world").RunStatus} */ (status), reply: text, error: message ?? null });
            },
            close: () => {
                if (this.#turns.get(name) === turn) this.#turns.delete(name);
                // World puts the answer in the inbox after this.
                this.#inbox.wait(LANDS_MS, { signal: this.#closing.signal }).then(() => this.#onAnswer()).catch(() => {});
            },
        };
    }

    /** Each delegate as the chat shows it, oldest first.
     *  @returns {Promise<import("../src/lib/hub/port-host.js").DelegateRow[]>} */
    async list() {
        const [jobs, pending, rows] = await Promise.all([listed(this.helper), this.#inbox.pending(), this.#calls.calls()]);
        const unread = new Set(unreadOf(jobs, pending, rows));
        return jobs.map(({ name, task, status, started, scheduled }) => ({
            name, task: task.slice(0, TASK_MAX), status, started, scheduled,
            unread: unread.has(name), doing: this.#turns.get(name)?.doing ?? null,
        }));
    }

    /** Only this session's own, never any session by its name.
     *  @template T @param {string} name @param {(view: Workspace) => T | Promise<T>} read */
    async #read(name, read) {
        const job = (await this.helper.list()).find(job => job.name === name);
        if (!job) throw new Error("No such delegate");
        if (job.status === "expired") throw new Error("This delegate was deleted after sitting idle.");
        const view = await this.#ws.store.resolve(name);
        try { return await read(view); }
        finally { await view.close(); }
    }

    /** @param {string} name */
    runs(name) { return this.#read(name, readRuns); }
    /** @param {string} name @param {string} path */
    readFile(name, path) { return this.#read(name, view => view.files.read(workspacePath(path))); }

    /** Its turns from now, the one running from its start.
     *  @param {string} name @param {(update: Observation) => void} listener */
    watch(name, listener) {
        const watcher = { name, listener };
        listener({ type: "snapshot", live: structuredClone(this.#turns.get(name)?.live ?? null) });
        this.#watchers.add(watcher);
        return () => this.#watchers.delete(watcher);
    }

    /** Stop the ones running, and wait for them. */
    async close() {
        this.#closing.abort();
        await cancelRunning(this.helper);
        await this.helper.close();
        this.#watchers.clear();
    }
}

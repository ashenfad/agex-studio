import { PLAN_OUTAGE } from "./contract.js";
import { errorText } from "../errors.js";
import { appendPart, contextFrom } from "../live-parts.js";
import { keepUnchanged } from "../runs.js";

/**
 * One view of an already opened chat. The host continues the turn
 * between views. Subscribe before reading history so a turn ending
 * during that read always requests a newer copy.
 */
export class Spoke {
    #hub;
    #name;
    #sync;
    #read = 0;
    #finishing = false;
    /** @type {string | null} */
    #runId = $state(null);
    /** @type {import("./contract.js").StoredRun[]} */
    runs = $state.raw([]);
    ready = $state(false);
    problem = $state("");
    recovery = $state("");
    busy = $state(false);
    /** Whether the Hub has said how the session stands. */
    heard = $state(false);
    prompt = $state("");
    /** @type {import("../live-parts.js").LivePart[]} */
    live = $state([]);
    /** The notes this turn has given the agent, by id.
     *  @type {readonly string[]} */
    delivered = $state.raw([]);
    /** How much the turn's latest request carried, in tokens, once it says.
     *  @type {number | null} */
    context = $state(null);
    /** Why a message can't go now: here, one always can. */
    hold = "";

    /** @param {Pick<import("./contract.js").Hub, "getRuns" | "watch" | "send" | "stop">} hub @param {string} name
     *  @param {() => Promise<void>} [sync] Refresh a parent-owned replica instead of fetching the full history. */
    constructor(hub, name, sync) {
        this.#hub = hub;
        this.#name = name;
        this.#sync = sync;
    }

    // A pull can finish before the last streaming event reaches us.
    // Render each turn once, even while replacing an interrupted run.
    /** @param {readonly import("./contract.js").StoredRun[]} stored */
    visible(stored) {
        return this.#runId ? stored.filter(run => run.runId !== this.#runId) : stored;
    }

    watch() {
        const leave = this.#hub.watch(this.#name, (update) => {
            this.heard = true;
            switch (update.type) {
                case "snapshot":
                    // The turn shown ended while nothing followed it.
                    if (!update.live && this.busy) {
                        this.#end();
                        break;
                    }
                    this.#start(update.live?.prompt ?? "");
                    this.busy = update.live !== null;
                    for (const event of update.live?.events ?? []) this.#apply(event);
                    break;
                case "started":
                    this.#start(update.prompt);
                    break;
                case "event":
                    if (update.prompt !== undefined) this.prompt = update.prompt;
                    this.#apply(update.event);
                    break;
                case "ended":
                    this.recovery = update.status === "interrupted" && update.error?.endsWith(PLAN_OUTAGE) ? PLAN_OUTAGE : "";
                    this.#end();
                    break;
            }
        }, (error) => {
            if (!error) return void this.refresh();
            this.clear();
            this.runs = [];
            this.problem = errorText(error);
        });
        return () => {
            leave();
            this.#read++;
            this.ready = this.heard = false;
        };
    }

    /** Forget the turn shown. Without this, one that was running stays as
     *  last seen while nothing watches, for the next watch to go on from. */
    clear() {
        this.#read++;
        this.#start("");
        this.busy = this.ready = this.heard = false;
    }

    /** Keep the last live frame until the stored reply replaces it. */
    #end() {
        this.#finishing = true;
        void this.refresh();
    }

    /** @param {string} prompt */
    #start(prompt) {
        this.recovery = "";
        this.#finishing = false;
        this.busy = true;
        this.#runId = null;
        this.prompt = prompt;
        this.live = [];
        this.delivered = [];
        this.context = null;
    }

    /** @param {import("./contract.js").TurnEvent} event */
    #apply(event) {
        if (event.kind === "RunStarted") this.#runId = event.runId;
        if (event.kind === "Delivered") this.delivered = [...this.delivered, ...event.notes.map((note) => note.id)];
        this.context = contextFrom(event) ?? this.context;
        appendPart(this.live, event);
    }

    /** The current branch may already contain the run being streamed. */
    async refresh() {
        const read = ++this.#read;
        try {
            if (this.#sync) {
                await this.#sync();
                if (read !== this.#read) return;
            } else {
                const runs = await this.#hub.getRuns(this.#name);
                if (read !== this.#read) return;
                const showing = this.#finishing ? null : this.#runId;
                this.runs = keepUnchanged(this.runs, runs.filter((r) => r.runId !== showing));
            }
            this.ready = true;
            this.problem = "";
        } catch (e) {
            if (read === this.#read) this.problem = errorText(e);
        } finally {
            if (read === this.#read && this.#finishing) {
                this.#finishing = false;
                this.busy = false;
                this.#runId = null;
                this.live = [];
                this.prompt = "";
            }
        }
    }

    /** @param {string} message */
    send(message) {
        return this.#hub.send(this.#name, message);
    }

    stop() {
        return this.#hub.stop(this.#name);
    }
}

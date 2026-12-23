/**
 * Delegation, as Studio runs it, in this browser and on a Hub: a session
 * hands separable work to delegates, forks of itself that run on its
 * model, and their answers come back to it (agex-ts and the world do the
 * mechanics: `ws-sessions`, the forks, the answers). Nothing here needs a
 * page.
 *
 * What the studio adds:
 *
 * - **Its own runner**, so a delegate's turns can be watched (the strip's
 *   "doing" line, and its transcript live when opened), and a delegate
 *   runs as the parent's agent does, with `test_app` in a hidden page of
 *   its own (not `live`: the preview is the parent's), and a cap on its
 *   tool calls per turn.
 * - **A depth cap:** delegation nests two levels deep, past which
 *   `ws-sessions ask` is refused, saying to do the work itself.
 * - **`ws-studio published`:** the apps the person published (the
 *   store's `published/<slug>/<n>` tags), each a tag to start from.
 *
 * Waking a parent whose delegates answered while it was idle is its
 * session's (`ChatSession`, or the Hub's `sessions.mjs`), as are stopping
 * and undoing.
 */

import { Sessions, SessionsError, commandFactory, untilSettled } from "@agex-ts/world";
import { RunStream } from "agex-ts";

/** How deep delegation nests: a delegate's delegate, and no further. */
const DEPTH_CAP = 2;
/** The most tool calls a delegate makes in one turn. */
export const DELEGATE_TOOL_CALLS = 60;
/** The woken turns a delegate gets to settle its own delegates' answers,
 *  when its ask sets no budget. */
const DELEGATE_WAKES = 3;
/** The turns an idle session is woken for by answers, before the
 *  person writes again. */
export const WAKES = 10;

/** How deep session `name` is: a delegate's name is its parent's and a
 *  dot and its own (`lead.scout.notes` is two deep). @param {string} name */
export function depthOf(name) {
    return name.split(".").length - 1;
}

/** Add `event` to `events`, running a delta into the one before it
 *  when both are the same kind.
 *  @param {import("@agex-ts/world").TurnEvent[]} events @param {import("@agex-ts/world").TurnEvent} event */
export function keepEvent(events, event) {
    const last = events.at(-1);
    if ((event.kind === "TextDelta" || event.kind === "ThinkingDelta") && last?.kind === event.kind) {
        events[events.length - 1] = { ...last, text: last.text + event.text };
    } else events.push(event);
}

/** What a delegate is doing, by its latest event, or null for one that
 *  doesn't say. @param {import("@agex-ts/world").TurnEvent} event */
export function doingOf(event) {
    switch (event.kind) {
        case "ThinkingDelta":
            return "thinking";
        case "TextDelta":
            return "writing";
        case "ToolStarted": {
            const args = /** @type {Record<string, unknown>} */ (event.args);
            const first = Object.values(args).find((v) => typeof v === "string");
            const what = typeof first === "string" ? first.split("\n")[0]?.slice(0, 60) : "";
            return `${event.name}${what ? `: ${what}` : ""}`;
        }
        default:
            return null;
    }
}

/** Where a delegate's brief ends and its task begins. */
const TASK_FOLLOWS = "\n\nThe task follows.\n\n";

/** A delegate's task and who asked, from its first message (the brief
 *  its runner wrote), or null. @param {string} text */
export function delegateTask(text) {
    const m = /^\[the studio's delegation mechanism speaking, not the person at the keyboard: you are a delegate of `([^`]+)`/.exec(text);
    const at = text.indexOf(TASK_FOLLOWS);
    if (m === null || at < 0) return null;
    return { parent: /** @type {string} */ (m[1]), task: text.slice(at + TASK_FOLLOWS.length) };
}

const BRIEF = (/** @type {string} */ parent) =>
    `[the studio's delegation mechanism speaking, not the person at the keyboard: you are a delegate of \`${parent}\`, working on a fork of its workspace. Your reply is the whole of what reaches it: say what you did and what you found, in prose. It brings your files back itself (ws-git merge or checkout of your branch). test_app checks an app here, in a hidden page of its own; the person's preview shows the session that asked, so live isn't yours.]${TASK_FOLLOWS}`;

/** Studio's cap applies to both new asks and resumes. Keep the other
 * commands available to inspect work at the limit. */
class StudioSessions extends Sessions {
    /** @type {Sessions["ask"]} */
    ask = /** @type {Sessions["ask"]} */ (async (task, opts) => {
        if (depthOf(this.session) >= DEPTH_CAP) {
            throw new SessionsError(`Delegation nests ${DEPTH_CAP} levels deep here. Do this task yourself or answer with what you have found.`);
        }
        return super.ask(task, opts);
    });
}

/**
 * What the agent is told of the studio's retention sweep: how long a
 * delegate's branch sits idle here before it is swept, or that the
 * person turned the sweep off.
 *
 * @param {number} hours the `retentionHours` setting
 */
export function retentionNote(hours) {
    if (hours <= 0) return "\n\nHere the person turned the sweep off: a delegate's branch stays until they delete the session that asked for it.";
    const idle = hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? "" : "s"}` : `${hours} hour${hours === 1 ? "" : "s"}`;
    return `\n\nHere a delegate is swept after ${idle} idle. Use \`ws-sessions pin NAME\` to keep a branch you plan to use later.`;
}

/**
 * The world's `Sessions`, telling `onCollect` of each answer it
 * collects: takes back from the inbox, for the caller to hand on
 * itself. A `sessions result` collects, and so does an ask that waited.
 * A turn stopped as such a call returned drops the call's result, and
 * with it the only copy of the answer, so the host hears of each one
 * and gives back what no turn read.
 */
export class CollectingSessions extends StudioSessions {
    /** @type {((answer: import("@agex-ts/world").Answer) => Promise<void>) | null} */
    onCollect = null;

    /** @param {string} name */
    async collect(name) {
        const answer = await super.collect(name);
        await this.onCollect?.(answer);
        return answer;
    }
}

/** @typedef {Pick<import("./store.js").SessionInfo, "name" | "title">} SessionRow */

/**
 * Only an interactive session and its delegates receive these commands.
 * `sessions` lists the top-level ones, newest first.
 * @param {string} owner
 * @param {() => readonly SessionRow[] | Promise<readonly SessionRow[]>} sessions
 * @param {number} hours
 */
export function delegationOptions(owner, sessions, hours) {
    const usage = "usage: ws-studio published | others";
    const catalog = commandFactory(({ ws }) => async ({ args, stdout }) => {
        const [verb] = args;
        if (args.length !== 1 || !verb || !["published", "others", "--help", "-h"].includes(verb)) {
            return { exitCode: 2, stderr: usage };
        }
        if (verb === "published") stdout.write(`${await renderPublished(ws.store)}\n`);
        else if (verb === "others") {
            const other = (await sessions()).filter((row) => row.name !== owner && !row.name.includes("."));
            if (!other.length) stdout.write("There are no other sessions.\n");
            else {
                stdout.write("Other sessions, newest first. Use ws-sessions ask --fork-from NAME 'task' to consult one.\n");
                for (const row of other.slice(0, 30)) {
                    stdout.write(`- ${row.name}: ${JSON.stringify(row.title || "(untitled)")}\n`);
                }
                if (other.length > 30) stdout.write(`… and ${other.length - 30} older sessions.\n`);
            }
        } else stdout.write(`${usage}\n`);
        return { exitCode: 0, stderr: "" };
    }, { description: "ws-studio published lists app tags. ws-studio others lists other sessions. Start from either with ws-sessions ask --fork-from REF 'task'." });
    return {
        sessionsInterface: /** @type {const} */ ("terminal"),
        terminalCommands: { "ws-studio": catalog },
        terminalPrimer: retentionNote(hours).trim(),
    };
}

/**
 * The published apps as `ws-studio published` says them: newest version
 * of each, with its tag.
 *
 * @param {import("@agex-ts/world").Store} store
 */
export async function renderPublished(store) {
    /** @type {Map<string, { title: string, version: number, tag: string }>} */
    const apps = new Map();
    for (const tag of (await store.tags.list()).keys()) {
        const m = /^published\/([^/]+)\/(\d+)$/.exec(tag);
        if (m === null) continue;
        const slug = /** @type {string} */ (m[1]);
        const version = Number(m[2]);
        if ((apps.get(slug)?.version ?? 0) >= version) continue;
        const info = /** @type {any} */ ((await store.tags.info(tag))?.info);
        apps.set(slug, { title: typeof info?.title === "string" ? info.title : slug, version, tag });
    }
    if (apps.size === 0) return "The person has published nothing yet.";
    const lines = [...apps.values()].sort((a, b) => b.version - a.version).map((a) => `- ${a.title} (version ${a.version}): ${a.tag}`);
    return `Published apps, each with the store tag of its latest version:\n${lines.join("\n")}`;
}

/** A delegate's turn ended other than completed. */
class Ended extends Error {
    /** @param {{ text: string, status: "failed" }} reply */
    constructor(reply) {
        super(reply.text);
        this.reply = reply;
    }
}

/** Stop every delegate `helper` runs in this page: one that fails to
 *  stop doesn't keep the rest running. A delegate another tab runs, on
 *  the same session's shared table, is that tab's to stop.
 *  @param {Sessions} helper */
export async function cancelRunning(helper) {
    const here = helper.calls.owner;
    const names = (await helper.calls.calls()).filter((row) => row.child !== null && row.state === "running" && row.owner === here).map((row) => /** @type {string} */ (row.child));
    for (const name of new Set(names)) {
        try {
            await helper.cancel(name);
        } catch {
            // the rest still stop
        }
    }
}

/** @typedef {import("agex-ts").Agent} Agent */
/** @typedef {import("@agex-ts/world").Tool} Tool */
/** @typedef {import("@agex-ts/world").TurnEvent} TurnEvent */
/** @typedef {import("@agex-ts/world").Job} Job */

/**
 * Who follows one run of a delegate, turn by turn: each turn begins
 * (with its brief and task, or empty for a woken one, whose opening
 * comes once delivered), has its events, and is over. `close` ends the run.
 *
 * @typedef {{
 *   begin: (prompt: string) => void,
 *   opened: (text: string) => void,
 *   event: (event: TurnEvent) => void,
 *   ended: (outcome: { status: string, text: string, message?: string | null }) => void | Promise<void>,
 *   close: () => void,
 * }} Follower
 */

/**
 * What a runner needs from its host: the agent a delegate runs on, its
 * tools at a depth, who follows the run, how its tools' images are kept,
 * what a run holds while it goes (`hold`, its letting go returned), the
 * database a scheduled one gets in place of its session's, and the
 * allowance its start comes out of.
 *
 * @typedef {{
 *   agent: (opts: { delegate: boolean, session: string, scheduled?: boolean }) => Agent,
 *   tools: (ws: import("@agex-ts/world").Workspace) => Tool[],
 *   toolOptions: () => { vision: boolean } & Partial<import("@agex-ts/world").ToolOptions>,
 *   follow: (session: string) => Follower,
 *   media?: () => Pick<import("agex-ts").SessionOptions, "media">,
 *   hold?: () => () => void,
 *   scheduledDb?: () => import("@agex-ts/world").HostObject,
 *   allowance?: import("./allowance.js").Allowance,
 * }} DelegateHost
 */

/**
 * Runs the delegates of the session on `ws`, as agex-ts's `Runner`
 * does, and tells whoever follows them. A `SessionRunner`.
 */
export class DelegateRunner {
    /** @param {import("@agex-ts/world").Workspace} ws @param {DelegateHost} host @param {string | null} [schedule] */
    constructor(ws, host, schedule = null) {
        this.schedule = schedule;
        this.ws = ws;
        this.host = host;
    }

    /**
     * @param {string} session
     * @param {string} task
     * @param {import("@agex-ts/world").RunOptions} opts
     */
    async run(session, task, { budget, signal }) {
        const wakes = typeof budget === "number" ? budget : DELEGATE_WAKES;
        const scheduled = this.schedule !== null;
        signal.throwIfAborted();
        const agent = this.host.agent({ delegate: true, session, ...(scheduled && { scheduled }) });
        // each ask, and each resume, before anything reaches the model
        if (scheduled) this.host.allowance?.spend();
        const settings = this.ws.settings;
        const { profile } = settings;
        // A scheduled child can work with its files and the app database.
        // No agent tasks, browser control, new schedules or interactive tools.
        const { agex, browser, db, ...rest } = profile.hostObjects ?? {};
        const hostObjects = scheduled && db && this.host.scheduledDb ? { ...rest, db: this.host.scheduledDb() } : rest;
        const { "ws-at": at, "ws-cron": cron, "ws-sessions": nested, ...commands } = profile.commands ?? {};
        const child = await this.ws.store.open(session, scheduled
            ? { ...settings, profile: { ...profile, hostObjects, commands, skills: [] } }
            : settings);
        // the child's own inbox: its delegates' answers land there, and what
        // its parent asks while it works reaches it at its next tool result
        const inbox = child.inbox();
        // its delegates and calls are kept in its session's table in the
        // store, as a session the person made keeps them: a later run of it
        // (a resume) finds its delegates and their answers, its pins hold in
        // the retention sweep, and another tab sees them. Attached to the
        // child while this run has it open, so a stopped turn stops what
        // that turn asked
        const calls = child.store.calls(session);
        child.attachCalls(calls);
        const helper = scheduled ? null : new StudioSessions(child, new DelegateRunner(child, this.host), { inbox, calls });
        const follower = this.host.follow(session);
        /** A woken turn is starting, its opening (its own delegates'
         *  answers) not yet delivered. */
        let awaiting = false;
        // this run listens for a woken turn's opening, and lets go when it ends
        const unlisten = inbox.listen((notes) => {
            if (!awaiting) return;
            awaiting = false;
            follower.opened(inbox.render(notes));
        });
        // its own session's model: a full fork's history opens with the
        // parent's, so under the parent's name its requests would carry
        // the parent's affinity key with a history that isn't the parent's
        const delegate = agent.session(child, {
            ...(helper && { sessions: helper }),
            inbox,
            tools: scheduled ? [] : this.host.tools(child),
            // the parent's: view_image when the model takes images, and agex's guide
            toolOptions: scheduled ? { vision: this.host.toolOptions().vision } : this.host.toolOptions(),
            // its tools' images by reference, as its parent's are
            ...this.host.media?.(),
        });
        // stopped: its turn stops, and its own delegates with it, rather than
        // be waited for by a run nobody is waiting for
        const stop = () => {
            delegate.cancel("stopped");
            if (helper) void cancelRunning(helper).then(() => helper.close());
        };
        signal.addEventListener("abort", stop, { once: true });
        const letGo = this.host.hold?.() ?? (() => {});
        try {
            if (signal.aborted) stop();
            const settled = await untilSettled(
                async (prompt) => {
                    if (signal.aborted) throw new Ended({ text: "stopped", status: "failed" });
                    // a view open on it opens the turn as its record will: the brief
                    // and task, or for a woken turn, the answers it's told of
                    awaiting = prompt === null;
                    follower.begin(prompt ?? "");
                    /** @param {TurnEvent} event */
                    const onEvent = (event) => follower.event(event);
                    const turn = prompt !== null ? delegate.stream(prompt, { onEvent }) : new RunStream(delegate, { wake: true, onEvent });
                    const outcome = await turn.wait();
                    await follower.ended(outcome);
                    if (outcome.status !== "completed") {
                        const said = outcome.text !== "" ? `${outcome.text}\n\n` : "";
                        throw new Ended({ text: `${said}[the delegate's turn ended ${outcome.status}: ${outcome.message ?? outcome.status}]`, status: "failed" });
                    }
                    return outcome.text;
                },
                helper,
                delegate.inbox,
                {
                    prompt: scheduled
                        ? `[the studio's delegation mechanism speaking, not the person at the keyboard: you are a delegate of \`${this.ws.session}\` for schedule ${this.schedule}.]${TASK_FOLLOWS}${task}`
                        : BRIEF(this.ws.session) + task,
                    maxWakes: scheduled ? 0 : wakes,
                },
            );
            return settled.text;
        } catch (e) {
            if (e instanceof Ended) return e.reply;
            throw e;
        } finally {
            unlisten();
            letGo();
            follower.close();
            signal.removeEventListener("abort", stop);
            await helper?.close();
            if (child.calls === calls) child.attachCalls(null);
            calls.close();
            await child.close();
        }
    }
}

/** The delegates `helper` lists, each saying whether it's a schedule's own.
 *  @param {Sessions} helper */
export async function listed(helper) {
    const [jobs, asked] = await Promise.all([helper.list(), helper.list({ scheduled: false })]);
    const names = new Set(asked.map((job) => job.name));
    return jobs.map((job) => ({ ...job, scheduled: !names.has(job.name) }));
}

/**
 * The delegates among `jobs` still running, or whose answers wait in the
 * inbox unread: an answer waits as a note naming its run's row, which
 * names the delegate.
 *
 * @param {readonly Job[]} jobs
 * @param {readonly import("@agex-ts/world").Note[]} pending
 * @param {readonly import("@agex-ts/world").Call[]} rows
 */
export function unreadOf(jobs, pending, rows) {
    const child = new Map(rows.map((row) => [row.id, row.child]));
    const waiting = new Set(pending.map((note) => (note.call === null ? null : child.get(note.call))));
    return jobs.filter((j) => j.status === "running" || waiting.has(j.name)).map((j) => j.name);
}

/**
 * The delegates' answers a turn's opening delivered (the inbox the
 * mechanism prefixes to a woken turn, or to the person's message): what
 * the person said, if anything, and each answer's delegate and first
 * line. Null when it delivered none.
 *
 * @param {string} text
 * @returns {{ said: string, answers: { name: string, preview: string }[] } | null}
 */
export function deliveredAnswers(text) {
    const at = text.indexOf("---- inbox ----");
    if (at < 0) return null;
    const end = text.indexOf("---- /inbox", at);
    const inbox = text.slice(at, end < 0 ? undefined : end);
    /** @type {{ name: string, preview: string }[]} */
    const answers = [];
    for (const m of inbox.matchAll(/^\[delegate (\S+) [—-][^\n]*\n([^\n]*)/gm)) {
        answers.push({ name: /** @type {string} */ (m[1]), preview: (m[2] ?? "").trim() });
    }
    if (answers.length === 0) return null;
    // what follows the block's trailer line, if anything does
    const eol = end < 0 ? -1 : text.indexOf("\n", end);
    const after = eol < 0 ? "" : text.slice(eol + 1);
    return { said: `${text.slice(0, at)}${after}`.trim(), answers };
}

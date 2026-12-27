/**
 * What the chat and the workbench ask of a session. `ChatSession` is one
 * this page runs. `HubSession` is one a Hub runs, read from the copy
 * on this device. The components take either, so both look and behave
 * alike, and `can` says where they differ.
 */

/**
 * What the person can do with a session from here. What it can't do has
 * no control, rather than one that fails.
 *
 * @typedef {object} Abilities
 * @property {boolean} undo        undo a turn, or edit its message
 * @property {boolean} attach      add files to it
 * @property {boolean} queue       send a note to the turn running
 * @property {boolean} deleteFiles
 * @property {boolean} fold        fold the conversation into a summary now
 */

/** A Hub's own browser beside the chat. `asked` counts the times it was
 *  asked to come forward.
 *  @typedef {{ asked: number, view: import("svelte").Snippet }} BrowserPane */

/** A session this page runs. @type {Readonly<Abilities>} */
export const EVERYTHING = Object.freeze({ undo: true, attach: true, queue: true, deleteFiles: true, fold: true });

/** @typedef {import("@agex-ts/world").ScheduleStatusSnapshot} Snapshot */
/** @typedef {Snapshot["schedules"] extends ReadonlyMap<string, infer Row> ? Row : never} LocalRow */

/**
 * A session's schedule as its panel shows it. A Hub sends its status, not
 * its command or output, so those may be missing.
 *
 * @typedef {Pick<LocalRow["spec"], "name" | "path" | "home" | "revision" | "when" | "tz" | "paused"> & { command?: string, until?: number | null }} ScheduleSpec
 * @typedef {object} ScheduleRow
 * @property {ScheduleSpec} spec
 * @property {string} state
 * @property {number | null} [nextDue]
 * @property {string | null} [hold]    why it can't run now
 * @property {boolean} [held]          whether the person paused it, when that isn't all `hold` can mean
 * @property {{ started?: number } | null} [running]
 * @property {{ state: string, due: number, started?: number, finished?: number, error?: string, outputTail?: string, manual?: boolean } | null} [last]
 *
 * @typedef {object} ScheduleReport
 * @property {string | null} commit
 * @property {string | null} issue    why none can run here
 * @property {string} note            where they run, and what limits them
 * @property {boolean} [unknown]      they can't be seen from here now
 * @property {ReadonlyMap<string, ScheduleRow>} schedules
 * @property {ReadonlyMap<string, { path: string, message: string }>} errors
 */

/**
 * A turn as the chat follows it. `hold` is why a message can't go now,
 * or empty.
 * @typedef {Pick<import("./hub/spoke.svelte.js").Spoke,
 *   "runs" | "ready" | "problem" | "busy" | "prompt" | "live" | "hold" | "watch" | "refresh" | "send" | "stop"
 * >} ChatView
 */

/**
 * What only a Hub's session has: `view` follows its turns, `replica` says
 * its record is a copy to render passively, `loaded` whether that has been read, `configured` whether its
 * model can be used, `interruption` what a turn cut short means there,
 * `refuses` why files can't be added to it, or empty, `foldBudget` what its context meter reads against,
 * `app` what its app's preview runs on, `offline` why the Hub can't be asked for anything, or empty,
 * `doing` what each delegate at work is doing, `openDelegate` shows one, `titleOf` gives another session's title, and `back` leaves a delegate's.
 * `context`, `foldNow` and `foldable` its meter, and `folds` those the chat marks, both have, but not a delegate's.
 * The rest of what goes on beside a turn (delegates, background calls, messages waiting) both have.
 *
 * @typedef {Pick<import("./session.svelte.js").ChatSession,
 *   "name" | "title" | "readonly" | "busy" | "folding" | "historyStamp" | "error" | "notice" |
 *   "draft" | "attached" | "attaching" | "sharedTabs" | "composerProblem" | "unsend" | "resume" | "abandon" |
 *   "files" | "appStamp" | "refreshFiles" | "importFiles" | "readFile" | "readPart" | "removeFile" |
 *   "readSchedules" | "readDefinition" | "redoHead" | "redo" |
 *   "unread" | "background" | "queued" | "notes" | "withdraw" | "stopCall"
 * > & {
 *   can: Readonly<Abilities>,
 *   jobs: readonly Pick<import("@agex-ts/world").Job, "name" | "task" | "status" | "started">[],
 *   doing?: Readonly<Record<string, string>>,
 *   openDelegate?(name: string): void,
 *   back?: { title: string, open(): void },
 *   titleOf?(name: string): string,
 *   undo(runId: string): Promise<unknown>,
 *   view?(): ChatView,
 *   replica?: boolean,
 *   loaded?: boolean,
 *   configured?: boolean,
 *   interruption?: string,
 *   offline?: string,
 *   context?: number | null,
 *   foldBudget?: number,
 *   runs?: readonly { status: string | null }[],
 *   working?: boolean | null,
 *   folds?: readonly import("@agex-ts/world").Fold[],
 *   foldable?: boolean,
 *   foldNow?(): Promise<void>,
 *   refuses?(files: readonly { name: string, size: number }[]): string,
 *   app?(): import("./app-host.js").AppHost,
 *   controlSchedule(spec: ScheduleSpec, action: "pause" | "resume" | "run"): Promise<{ error?: string } | null | undefined>,
 * }} SessionView
 */

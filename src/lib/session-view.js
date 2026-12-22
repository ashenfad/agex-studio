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
 * @property {boolean} grant       let a schedule use the model
 */

/** A session this page runs. @type {Readonly<Abilities>} */
export const EVERYTHING = Object.freeze({ undo: true, attach: true, queue: true, deleteFiles: true, grant: true });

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
 * @property {boolean} [delegates]     whether it may use the model, when this device doesn't keep that
 * @property {{ started?: number } | null} [running]
 * @property {{ state: string, due: number, started?: number, finished?: number, error?: string, outputTail?: string, manual?: boolean } | null} [last]
 *
 * @typedef {object} ScheduleReport
 * @property {string | null} commit
 * @property {string | null} issue    why none can run here
 * @property {string} note            where they run, and what limits them
 * @property {ReadonlyMap<string, ScheduleRow>} schedules
 * @property {ReadonlyMap<string, { path: string, message: string }>} errors
 */

/**
 * @typedef {Pick<import("./session.svelte.js").ChatSession,
 *   "name" | "title" | "readonly" | "busy" | "folding" | "historyStamp" | "error" | "notice" |
 *   "draft" | "attached" | "sharedTabs" | "composerProblem" | "unsend" | "resume" | "abandon" |
 *   "files" | "appStamp" | "refreshFiles" | "importFiles" | "readFile" | "removeFile" |
 *   "readSchedules" | "readDefinition"
 * > & {
 *   can: Readonly<Abilities>,
 *   replica?: boolean,
 *   configured?: boolean,
 *   interruption?: string,
 *   controlSchedule(spec: ScheduleSpec, action: "pause" | "resume" | "run" | "grant" | "revoke"): Promise<{ error?: string } | null | undefined>,
 * }} SessionView
 */

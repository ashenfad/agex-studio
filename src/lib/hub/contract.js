import { errorText } from "../errors.js";

/**
 * The local Studio Hub. Adapters pass detached data, including the nested
 * arguments in tool calls. Promises, listeners and disposers stay local.
 * No workspace, provider, credentials or reactive state cross this boundary.
 *
 * @typedef {Pick<import("../store.js").SessionInfo, "name" | "title" | "createdAt" | "updatedAt">} SessionSummary
 * @typedef {import("agex-ts").Run} StoredRun
 * @typedef {import("@agex-ts/world").TurnEvent} TurnEvent
 * @typedef {import("@agex-ts/world").RunStatus} RunStatus
 */

/**
 * Only a confirmed refusal before the prompt started a turn or joined
 * the inbox returns input to the composer. A turn can fail after admission.
 * The run's eventual outcome comes from observation, independent of send.
 *
 * @typedef {(
 *   | { type: "started", runId?: string }
 *   | { type: "queued", id: string }
 *   | { type: "not-sent", message: string }
 *   | { type: "error", message: string }
 * )} SendResult
 */

/**
 * The first observation describes the turn in progress (null when idle).
 * Its events are enough to draw the turn so far. Later events follow
 * without a gap or overlap. The prompt can be empty for an automatic wake.
 * After "ended", reload the stored runs and drop the live presentation.
 *
 * @typedef {{ prompt: string, events: readonly TurnEvent[] }} LiveTurn
 * @typedef {(
 *   | { type: "snapshot", live: LiveTurn | null }
 *   | { type: "started", prompt: string }
 *   | { type: "event", event: TurnEvent, prompt?: string }
 *   | { type: "ended", status: RunStatus, reply: string, error: string | null }
 * )} Observation
 */

/**
 * Opening keeps a session available independently of which view is selected.
 * A watch is scoped to that session. Its disposer only removes this observer.
 * On reconnect, resume requests fresh history after replay or a snapshot.
 * A subscription error retires only that watch.
 * Stop requests cancellation. Wait for "ended" to see how the turn settled.
 *
 * @typedef {object} Hub
 * @property {() => Promise<readonly SessionSummary[]>} listSessions
 * @property {(name: string) => Promise<SessionSummary>} openSession
 * @property {(name: string) => Promise<readonly StoredRun[]>} getRuns
 * @property {(name: string, listener: (update: Observation) => void, resume?: (error?: Error) => void) => () => void} watch
 * @property {(name: string, prompt: string) => Promise<SendResult>} send
 * @property {(name: string) => Promise<void>} stop
 */

/** @param {SessionSummary} info @returns {SessionSummary} */
export function sessionSummary({ name, title, createdAt, updatedAt }) {
    return { name, title, createdAt, updatedAt };
}

/**
 * The adapter knows whether it caught ChatSession's NotSent. Carry that
 * decision over as data, without passing an exception, stack or cause.
 *
 * @param {"not-sent" | "error"} type
 * @param {unknown} cause
 * @returns {SendResult}
 */
export function sendFailure(type, cause) {
    return { type, message: errorText(cause) };
}

// Only this fixed recovery hint is shown for a temporary ChatGPT outage.
// The live turn error may also contain a wrapper added by the agent.
export const PLAN_OUTAGE = "ChatGPT plan access is temporarily unavailable. Try again later.";

/** @typedef {{state: "disabled" | "sign-in" | "permission" | "limit" | "ready" | "unavailable", lastSuccess: number | null}} PlanStatus */

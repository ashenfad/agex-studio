/**
 * What the preview asks of whoever runs the session its app belongs to:
 * local Studio (`local-app.svelte.js`) or a Hub (`hub/hub-app.svelte.js`).
 */

/** A question about the app waiting on the person.
 *  @typedef {{ calls: number, model: boolean, kind?: "allow" | "pause" | "stopped", goOn: () => void, stop: () => void }} CallsQuestion */
/** What the app needs, waiting on the person: the secrets it declares,
 *  the keys saved, and which of them each has (`granted`, by its name).
 *  `model` is whether it asks for that too, and whether it has it.
 *  @typedef {{
 *   secrets: import("./app-needs.js").SecretNeed[], entries: import("./vault.svelte.js").VaultEntry[], granted: Record<string, string>,
 *   model?: "asked" | "met" | null, hub?: boolean,
 *   answer: (picks: import("./key-fields.js").KeyPicks) => unknown,
 * }} NeedsQuestion */
/** The app's data stopped syncing, and why.
 *  @typedef {{ detail: string, save: () => Promise<Uint8Array>, resume: () => Promise<void> }} DataProblem */

/**
 * @typedef {object} AppHost
 * @property {string} name               what its storage is kept under
 * @property {string} [frame]            the path at the apps origin its page loads
 * @property {() => unknown} watch       reads what a change to the app's files changes
 * @property {() => Promise<{ app: import("./app-files.js").AppFiles, variables: Record<string, string> } | null>} read
 * @property {number} dataStamp          past it, another device's saved data came
 * @property {(bag: Record<string, string>) => void} saved   its storage was written
 * @property {{ count: number, id: string | null, cause: import("./db-restore.svelte.js").DbChange }} changes  to app databases
 * @property {() => Promise<string | null>} databaseId
 * @property {(data: Record<string, any>) => Promise<Record<string, unknown> & { value: unknown, error: unknown }>} db
 * @property {(key: string) => Promise<unknown>} cache
 * @property {(call: { spec: unknown, inputs: unknown }, needs: import("./app-needs.js").AppNeeds, signal: AbortSignal) => Promise<unknown>} task
 * @property {(needs: import("./app-needs.js").AppNeeds) => import("./app-model.js").ModelRunner} model
 * @property {(needs: import("./app-needs.js").AppNeeds | null) => import("./app-fetch.js").FetchAnswer | null} fetch
 * @property {(data: Record<string, any>) => { shown: boolean, reason: string | null }} notify
 * @property {boolean} asking            whether a question waits on the person
 * @property {CallsQuestion | null} calls
 * @property {NeedsQuestion | null} needs
 * @property {DataProblem | null} [problem]
 * @property {() => () => void} [open]   the preview shows: returns what it does when it goes
 */

export {};

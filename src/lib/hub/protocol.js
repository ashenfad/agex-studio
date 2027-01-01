import { isFoldBudget } from "../folding.js";
import { isCallRecord } from "../call-record.js";
import { isMailChoice } from "./mail.js";
import { isUpload, isUploadPart } from "./uploads.js";

/**
 * A trusted test connection to one live Hub. Capabilities narrow the
 * operations the host offers on this port. They do not authenticate a
 * peer. Never accept a port from an arbitrary page or app preview.
 */
export const VERSION = 1;

/** What a Hub can offer. A capability is offered when the Hub has a service
 *  for each of its operations, and this one when `needs` is offered too.
 *  @type {Record<string, { needs?: string }>} */
export const capabilities = {
    sessions: {},
    turns: {},
    files: {},
    undo: {},
    approvals: {},
    schedules: {},
    background: {},
    replicas: {},
    recovery: { needs: "turns" },
    models: { needs: "sessions" },
    catalog: { needs: "models" },
    autoFold: { needs: "models" },
    chatgpt: { needs: "catalog" },
    manage: { needs: "sessions" },
    context: { needs: "sessions" },
    fold: { needs: "context" },
    activity: { needs: "turns" },
    calls: { needs: "turns" },
    voices: { needs: "calls" },
    apps: {},
    live: { needs: "apps" },
    config: {},
    edits: {},
    browser: { needs: "approvals" },
    publish: { needs: "sessions" },
    publishApp: { needs: "publish" },
    sizes: { needs: "manage" },
    news: { needs: "replicas" },
    mail: { needs: "background" },
};
export const CAPABILITIES = Object.freeze(Object.keys(capabilities));

/** What the first v1 Spokes know. They reject a welcome naming any other,
 *  so the rest are offered only to one that says it knows them. */
const FIRST = ["sessions", "turns", "files", "undo", "approvals", "schedules", "recovery", "background", "replicas"];
export const LATER = Object.freeze(CAPABILITIES.filter((name) => !FIRST.includes(name)));

/** @param {unknown} value @returns {value is string} */
export function identifier(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;
}

/** @param {unknown} value @returns {value is string[]} */
function features(value) {
    return Array.isArray(value) && value.every((item) => CAPABILITIES.includes(item));
}

/** Provider routing lives on the Hub. Only the first colon separates the
 * provider from a model ID, which can carry its own suffix (e.g. :free).
 * @param {unknown} value @returns {value is string} */
export function isModelSpec(value) {
    return identifier(value) && /^[a-z][a-z0-9-]*:[A-Za-z0-9_][A-Za-z0-9_./:+@-]*$/.test(value)
        && !value.includes("//") && !value.includes("..") && !value.endsWith("/");
}

/** @param {unknown} value @returns {value is string} */
export function isModelRevision(value) {
    return identifier(value) && /^[A-Za-z0-9_-]+$/.test(value);
}

/**
 * Both ends check the version, identity and required operations. The
 * caller may pin a known host on first connect, and must on reconnect.
 * @param {string} hubId
 * @param {readonly string[]} offered
 * @param {{version: number, hubId?: string, requires: readonly string[], supports?: readonly string[]}} hello
 */
export function negotiate(hubId, offered, hello) {
    if (hello.version !== VERSION) throw new Error("unsupported Hub protocol version");
    if (!identifier(hubId) || (hello.hubId !== undefined && hello.hubId !== hubId)) throw new Error("wrong Hub");
    if (!features(offered) || !features(hello.requires) || !hello.requires.every((name) => offered.includes(name))) {
        throw new Error("required Hub capability unavailable");
    }
    // Earlier Spokes omit supports, while earlier Hubs ignore that field.
    const known = [...hello.requires, ...(Array.isArray(hello.supports) ? hello.supports : [])];
    const capabilities = [...new Set(offered)].filter((name) => !LATER.includes(name) || known.includes(name));
    return { version: VERSION, hubId, capabilities };
}

/** @param {unknown} name @returns {name is string} */
const sessionName = (name) => identifier(name) && !/[.@/]/.test(name);

/**
 * What an argument may be, and what to call one that isn't.
 * @typedef {{ is: string, ok: (value: any, call: { hubId: string, name: string }) => boolean }} Argument
 */
/** @param {string} is @param {Argument["ok"]} ok @returns {Argument} */
const argument = (is, ok) => ({ is, ok });
const text = argument("arguments", (value) => typeof value === "string");
const flag = argument("arguments", (value) => typeof value === "boolean");
/** @param {string} is */
const id = (is) => argument(is, identifier);
const hash = argument("replica hash", (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value));
const hashOrNone = argument(hash.is, (value) => value === "" || hash.ok(value, { hubId: "", name: "" }));
const databaseOrNone = argument("database", (value) => value === "" || (typeof value === "string" && /^db-[a-f0-9]{16}$/.test(value)));
/** One of the session's own delegates, not a delegate's. */
const delegate = argument("delegate", (value, { name }) => identifier(value) && value.startsWith(name + ".") && sessionName(value.slice(name.length + 1)));
const cursor = argument("event cursor", (value, { hubId, name }) => value === null || (value?.hubId === hubId && value.name === name
    && identifier(value.runId) && Number.isSafeInteger(value.sequence) && value.sequence >= 0));
const changes = argument("variables", (value) => value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.values(value).every((each) => each === null || typeof each === "string"));
const sessionNames = argument("session name", (value) => Array.isArray(value) && value.every(sessionName));
const shape = argument("bundle shape", (value) => value === "everything" || value === "current" || value === "app");
const offer = argument("call offer", (value) => typeof value === "string" && value.startsWith("v=0") && value.length <= 65536);

/**
 * One thing a Spoke can ask of a Hub.
 *
 * `service`: which of the Hub's services answers it (`Services` in
 *   `port-host.js`), by the operation's own name.
 * `about`: the `hub`, a `session`, or an `open` one: open on this port.
 * `takes`: its arguments, after the session's name.
 * `changes`: it changes something. A repeat with the same request ID gets
 *   the first one's answer.
 * `tracked`: the service is given that ID too.
 * `own`: the ports see to it at each end (`port-host.js`, `remote.js`).
 *
 * @typedef {{
 *   capability: string, service: string, about: "hub" | "session" | "open", takes: readonly Argument[],
 *   changes?: true, tracked?: true, own?: true
 * }} Operation
 */

/** Everything there is to ask, and nothing else: no method is looked up on
 *  a host's objects unless it's here. A plain one needs only its line here
 *  and its service's method. */
export const operations = /** @type {const} @satisfies {Record<string, Operation>} */ ({
    listSessions: { capability: "sessions", service: "hub", about: "hub", takes: [] },
    openSession: { capability: "sessions", service: "hub", about: "session", takes: [], own: true },
    getRuns: { capability: "sessions", service: "hub", about: "open", takes: [] },
    head: { capability: "sessions", service: "workspace", about: "open", takes: [] },

    watch: { capability: "turns", service: "hub", about: "open", takes: [cursor], own: true },
    unwatch: { capability: "turns", service: "hub", about: "session", takes: [], own: true },
    send: { capability: "turns", service: "hub", about: "open", takes: [text], changes: true, own: true },
    stop: { capability: "turns", service: "hub", about: "open", takes: [text], changes: true, own: true },
    resume: { capability: "recovery", service: "hub", about: "open", takes: [id("interrupted run ID")], changes: true, tracked: true },
    abandon: { capability: "recovery", service: "hub", about: "open", takes: [id("interrupted run ID")], changes: true, tracked: true },
    context: { capability: "context", service: "hub", about: "open", takes: [] },
    foldNow: { capability: "fold", service: "hub", about: "open", takes: [], changes: true },
    stopFold: { capability: "fold", service: "hub", about: "open", takes: [], changes: true },

    files: { capability: "files", service: "workspace", about: "open", takes: [] },
    readFile: { capability: "files", service: "workspace", about: "open", takes: [text] },
    uploadPart: { capability: "edits", service: "workspace", about: "open", takes: [id("upload ID"), argument("upload part", isUploadPart)], own: true },
    importFiles: { capability: "edits", service: "workspace", about: "open", takes: [id("upload ID"), argument("upload", isUpload)], changes: true, own: true },
    removeFile: { capability: "edits", service: "workspace", about: "open", takes: [text], changes: true },
    undo: { capability: "undo", service: "workspace", about: "open", takes: [text, text], changes: true },
    redo: { capability: "manage", service: "manage", about: "open", takes: [text], changes: true },

    createSession: { capability: "manage", service: "manage", about: "hub", takes: [], changes: true },
    renameSession: { capability: "manage", service: "manage", about: "session", takes: [text], changes: true },
    forkSession: { capability: "manage", service: "manage", about: "session", takes: [text], changes: true },
    trash: { capability: "manage", service: "manage", about: "hub", takes: [] },
    trashSession: { capability: "manage", service: "manage", about: "session", takes: [], changes: true },
    restoreSession: { capability: "manage", service: "manage", about: "session", takes: [], changes: true },
    sessionSize: { capability: "sizes", service: "manage", about: "session", takes: [] },
    emptyTrash: { capability: "manage", service: "manage", about: "hub", takes: [sessionNames], changes: true },

    activity: { capability: "activity", service: "activity", about: "open", takes: [] },
    withdraw: { capability: "activity", service: "activity", about: "open", takes: [text], changes: true },
    stopCall: { capability: "activity", service: "activity", about: "open", takes: [text], changes: true },
    delegateRuns: { capability: "activity", service: "activity", about: "open", takes: [delegate] },
    delegateFile: { capability: "activity", service: "activity", about: "open", takes: [delegate, text] },
    watchDelegate: { capability: "activity", service: "activity", about: "open", takes: [delegate], own: true },

    approvals: { capability: "approvals", service: "controls", about: "open", takes: [] },
    answer: { capability: "approvals", service: "controls", about: "open", takes: [text, flag], changes: true },
    schedules: { capability: "schedules", service: "controls", about: "open", takes: [] },
    controlSchedule: { capability: "schedules", service: "controls", about: "open", takes: [text, text, text], changes: true },
    pauseBackground: { capability: "background", service: "controls", about: "open", takes: [flag], changes: true },
    mail: { capability: "mail", service: "controls", about: "hub", takes: [] },
    setMail: { capability: "mail", service: "controls", about: "hub", takes: [argument("mail setting", isMailChoice)], changes: true },

    modelOptions: { capability: "models", service: "models", about: "open", takes: [] },
    chooseModel: {
        capability: "models", service: "models", about: "open", changes: true,
        takes: [argument("model or revision", value => value === null || isModelSpec(value)), argument("model or revision", isModelRevision)],
    },
    chooseFold: {
        capability: "autoFold", service: "models", about: "open", changes: true,
        takes: [argument("auto-fold threshold", value => value === null || isFoldBudget(value)), argument("model revision", isModelRevision)],
    },
    chatgptStatus: { capability: "chatgpt", service: "models", about: "hub", takes: [] },
    modelList: { capability: "catalog", service: "models", about: "hub", takes: [id("provider")] },
    variables: { capability: "config", service: "config", about: "session", takes: [] },
    setVariables: { capability: "config", service: "config", about: "session", takes: [changes], changes: true },

    publisher: { capability: "publish", service: "publish", about: "hub", takes: [] },
    published: { capability: "publish", service: "publish", about: "session", takes: [] },
    publishedApp: { capability: "publishApp", service: "publish", about: "session", takes: [] },
    publishSession: { capability: "publish", service: "publish", about: "session", takes: [shape, flag], changes: true },

    // What starts a voice call stays out of the ledger, tokens above all,
    // and an offer sent twice would start two.
    callToken: { capability: "calls", service: "calls", about: "hub", takes: [] },
    callPort: { capability: "calls", service: "calls", about: "session", takes: [id("voice")], own: true },
    recap: { capability: "calls", service: "calls", about: "open", takes: [] },
    recordCall: { capability: "calls", service: "calls", about: "session", takes: [argument("call record", isCallRecord)], changes: true },
    callServices: { capability: "voices", service: "calls", about: "hub", takes: [] },
    phonicVoices: { capability: "voices", service: "calls", about: "hub", takes: [] },
    nuanceToken: { capability: "voices", service: "calls", about: "hub", takes: [id("voice")] },
    liveAnswer: { capability: "voices", service: "calls", about: "hub", takes: [id("voice"), id("voice"), offer] },

    // The device's own name for itself, so it finds the tabs it had taken over.
    browserPort: { capability: "browser", service: "browser", about: "hub", takes: [id("device")], own: true },
    appPort: { capability: "apps", service: "apps", about: "session", takes: [databaseOrNone], own: true },
    livePort: { capability: "live", service: "live", about: "session", takes: [], own: true },
    replicaRoster: { capability: "replicas", service: "replicas", about: "hub", takes: [], own: true },
    listen: { capability: "news", service: "news", about: "hub", takes: [], own: true },
    replicaStart: { capability: "replicas", service: "replicas", about: "session", takes: [hash, hashOrNone], own: true },
    replicaChanges: { capability: "replicas", service: "replicas", about: "session", takes: [hash, hashOrNone], own: true },
    replicaRead: { capability: "replicas", service: "replicas", about: "hub", takes: [id("replica cursor")], own: true },
    replicaCancel: { capability: "replicas", service: "replicas", about: "hub", takes: [id("replica cursor")], own: true },
});

/** @param {string} method @returns {Operation} */
export function operationOf(method) {
    if (typeof method !== "string" || !Object.hasOwn(operations, method)) throw new Error("unknown Hub operation");
    return operations[/** @type {keyof typeof operations} */ (method)];
}

/** A call ID routes a reply on this port. A request ID names a single
 *  mutation across ports. The session is scoped to the negotiated Hub.
 *  @typedef {{type: "call", id: string, hubId: string, method: string, name: string, args: any[], requestId?: string}} Call */

/** @param {ReturnType<typeof negotiate>} peer @param {Call} call */
export function checkCall(peer, call) {
    if (call.type !== "call" || !identifier(call.id) || call.hubId !== peer.hubId) throw new Error("invalid Hub call");
    const { method, name, args, requestId } = call;
    const { capability, about, takes, changes: mutation = false } = operationOf(method);
    if (!peer.capabilities.includes(capability)) throw new Error("Hub capability unavailable");
    if (about === "hub" ? name !== "" : !sessionName(name)) throw new Error("invalid session name");
    if (mutation ? !identifier(requestId) : requestId !== undefined) throw new Error("invalid mutation ID");
    if (!Array.isArray(args) || args.length !== takes.length) throw new Error("invalid arguments");
    for (const [i, { is, ok }] of takes.entries()) {
        if (!ok(args[i], call)) throw new Error("invalid " + is);
    }
    return { mutation };
}

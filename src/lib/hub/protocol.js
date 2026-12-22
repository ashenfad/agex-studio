import { isCallRecord } from "../call-record.js";
import { isKeyPick } from "../key-fields.js";
import { isUpload, isUploadPart } from "./uploads.js";

/**
 * A trusted test connection to one live Hub. Capabilities narrow the
 * operations the host offers on this port. They do not authenticate a
 * peer. Never accept a port from an arbitrary page or app preview.
 */
export const VERSION = 1;
export const CAPABILITIES = Object.freeze(["sessions", "turns", "files", "fork", "undo", "approvals", "schedules", "recovery", "background", "replicas", "models", "manage", "apps", "activity", "config", "edits", "context", "calls", "voices", "catalog"]);

/** Added since the first v1 Spokes, which reject a welcome naming any
 *  capability they don't know. Offered only to one that says it does. */
export const LATER = Object.freeze(["models", "manage", "apps", "activity", "config", "edits", "context", "calls", "voices", "catalog"]);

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

/** Explicit allowlist. No lookup of arbitrary methods on host objects.
 *  @type {Record<string, [capability: string, argumentsAfterName: number, mutation: boolean]>} */
const operations = {
    replicaRoster: ["replicas", 0, false],
    replicaStart: ["replicas", 2, false],
    replicaChanges: ["replicas", 2, false],
    replicaRead: ["replicas", 1, false],
    replicaCancel: ["replicas", 1, false],
    listSessions: ["sessions", 0, false],
    openSession: ["sessions", 0, false],
    getRuns: ["sessions", 0, false],
    modelOptions: ["models", 0, false],
    chooseModel: ["models", 2, true],
    modelList: ["catalog", 1, false],
    watch: ["turns", 1, false],
    unwatch: ["turns", 0, false],
    send: ["turns", 1, true],
    stop: ["turns", 1, true],
    resume: ["recovery", 1, true],
    abandon: ["recovery", 1, true],
    head: ["sessions", 0, false],
    files: ["files", 0, false],
    readFile: ["files", 1, false],
    fork: ["fork", 2, true],
    undo: ["undo", 2, true],
    approvals: ["approvals", 0, false],
    answer: ["approvals", 2, true],
    schedules: ["schedules", 0, false],
    controlSchedule: ["schedules", 3, true],
    pauseBackground: ["background", 1, true],
    redo: ["manage", 1, true],
    createSession: ["manage", 0, true],
    renameSession: ["manage", 1, true],
    forkSession: ["manage", 1, true],
    trash: ["manage", 0, false],
    trashSession: ["manage", 0, true],
    restoreSession: ["manage", 0, true],
    emptyTrash: ["manage", 1, true],
    appPort: ["apps", 1, false],
    activity: ["activity", 0, false],
    withdraw: ["activity", 1, true],
    stopCall: ["activity", 1, true],
    delegateRuns: ["activity", 1, false],
    delegateFile: ["activity", 2, false],
    watchDelegate: ["activity", 1, false],
    keys: ["config", 0, false],
    removeKey: ["config", 1, true],
    revokeKey: ["config", 2, true],
    // It can hold a key, which the request ledger mustn't, and a question
    // is answered once whether or not the reply is lost.
    giveKey: ["config", 2, false],
    variables: ["config", 0, false],
    setVariables: ["config", 1, true],
    uploadPart: ["edits", 2, false],
    importFiles: ["edits", 2, true],
    removeFile: ["edits", 1, true],
    context: ["context", 0, false],
    // For one voice call. The token must stay out of the request ledger.
    callToken: ["calls", 0, false],
    callPort: ["calls", 1, false],
    recap: ["calls", 0, false],
    recordCall: ["calls", 1, true],
    // Calls on more than Phonic. As with the token, what starts one stays
    // out of the ledger, and an offer sent twice would start two.
    callServices: ["voices", 0, false],
    phonicVoices: ["voices", 0, false],
    nuanceToken: ["voices", 1, false],
    liveAnswer: ["voices", 3, false],
};

/** About the Hub rather than one session. */
const GLOBAL = ["listSessions", "modelList", "replicaRoster", "replicaRead", "replicaCancel", "createSession", "trash", "emptyTrash", "keys", "removeKey", "callToken", "callServices", "phonicVoices", "nuanceToken", "liveAnswer"];

/** @param {unknown} name */
const sessionName = (name) => identifier(name) && !/[.@/]/.test(name);

/** One of session `name`'s own delegates, not a delegate's.
 *  @param {string} name @param {unknown} child */
const delegateOf = (name, child) => identifier(child) && child.startsWith(name + ".") && sessionName(child.slice(name.length + 1));

/** A call ID routes a reply on this port. A request ID names a single
 *  mutation across ports. The session is scoped to the negotiated Hub.
 *  @typedef {{type: "call", id: string, hubId: string, method: string, name: string, args: any[], requestId?: string}} Call */

/** @param {ReturnType<typeof negotiate>} peer @param {Call} call */
export function checkCall(peer, call) {
    if (call.type !== "call" || !identifier(call.id) || call.hubId !== peer.hubId) throw new Error("invalid Hub call");
    const { method, name, args, requestId } = call;
    if (typeof method !== "string" || !Object.hasOwn(operations, method)) throw new Error("unknown Hub operation");
    const [capability, count, mutation] = operations[method];
    if (!peer.capabilities.includes(capability)) throw new Error("Hub capability unavailable");
    if (GLOBAL.includes(method) ? name !== "" : !sessionName(name)) throw new Error("invalid session name");
    if (mutation ? !identifier(requestId) : requestId !== undefined) throw new Error("invalid mutation ID");
    if (!Array.isArray(args) || args.length !== count) throw new Error("invalid arguments");
    if (method === "chooseModel" && (!isModelSpec(args[0]) || !isModelRevision(args[1]))) throw new Error("invalid model or revision");
    if (method === "modelList" && !identifier(args[0])) throw new Error("invalid provider");
    if (capability === "recovery" && !identifier(args[0])) throw new Error("invalid interrupted run ID");
    if ((method === "replicaStart" || method === "replicaChanges") && args.some((arg, i) => !(i === 1 && arg === "") &&
        (typeof arg !== "string" || !/^[a-f0-9]{40}$/.test(arg)))) throw new Error("Invalid replica hash");
    if ((method === "replicaRead" || method === "replicaCancel") && !identifier(args[0])) throw new Error("Invalid replica cursor");
    if (method === "appPort" && args[0] !== "" && !/^db-[a-f0-9]{16}$/.test(args[0])) throw new Error("Invalid database");
    if (["delegateRuns", "delegateFile", "watchDelegate"].includes(method) && !delegateOf(name, args[0])) throw new Error("Invalid delegate");
    if ((method === "uploadPart" || method === "importFiles") && !identifier(args[0])) throw new Error("Invalid upload ID");
    if (method === "giveKey") {
        if (!identifier(args[0]) || !isKeyPick(args[1])) throw new Error("invalid choice of key");
    } else if (method === "setVariables") {
        if (args[0] === null || typeof args[0] !== "object" || Array.isArray(args[0])
            || !Object.values(args[0]).every((value) => value === null || typeof value === "string")) throw new Error("invalid variables");
    } else if (method === "uploadPart") {
        if (!isUploadPart(args[1])) throw new Error("Invalid upload part");
    } else if (method === "importFiles") {
        if (!isUpload(args[1])) throw new Error("Invalid upload");
    } else if (method === "callPort") {
        if (!identifier(args[0])) throw new Error("Invalid voice");
    } else if (capability === "voices") {
        const [offer, names] = [args[2], args.slice(0, 2)];
        if (!names.every(identifier)) throw new Error("Invalid voice");
        if (method === "liveAnswer" && !(typeof offer === "string" && offer.startsWith("v=0") && offer.length <= 65536)) throw new Error("Invalid call offer");
    } else if (method === "recordCall") {
        if (!isCallRecord(args[0])) throw new Error("Invalid call record");
    } else if (method === "emptyTrash") {
        if (!Array.isArray(args[0]) || !args[0].every(sessionName)) throw new Error("invalid session name");
    } else if (method === "watch") {
        const cursor = args[0];
        if (cursor !== null && (cursor?.hubId !== peer.hubId || cursor.name !== name || !identifier(cursor.runId)
            || !Number.isSafeInteger(cursor.sequence) || cursor.sequence < 0)) throw new Error("invalid event cursor");
    } else {
        for (const [i, arg] of args.entries()) {
            const boolean = method === "pauseBackground" || (method === "answer" && i === 1);
            const valid = typeof arg === (boolean ? "boolean" : "string");
            if (!valid) throw new Error("invalid arguments");
        }
    }
    return { mutation };
}

import { MemoryRemote, ancestryDelta, applyWire, pyDumps, pyLoads } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { DB_BRANCHES } from "../app-db.js";
import { errorText } from "../errors.js";
import { identifier } from "./protocol.js";

/** @typedef {import("@agex-ts/kvgit").WireCommit} WireCommit */
/** @typedef {import("@agex-ts/kvgit").RemoteRef} Tip */
/** @typedef {{hubId: string, dbId: string}} Grant */
/** @typedef {{prepare: () => Promise<Tip>, accept: (tip: Tip) => Promise<boolean>}} Acceptance */

/** Structured clone loses PyFloat, including floats nested in commit info.
 * Copy just the selected bytes of each value, never its backing buffer.
 * @param {WireCommit} commit */
function encode({ time, info, updates, ...rest }) {
    return {
        ...rest, metadata: pyDumps([time, info]),
        updates: new Map([...updates].map(([key, bytes]) => [key, new Uint8Array(bytes)])),
    };
}

/** @param {ReturnType<typeof encode>} packed @returns {WireCommit} */
function decode({ metadata, ...rest }) {
    const [time, info] = /** @type {[WireCommit["time"], unknown]} */ (pyLoads(metadata));
    return { ...rest, time, info };
}

/** @param {Grant} grant */
function scope({ hubId, dbId }) {
    if (!identifier(hubId) || !identifier(dbId) || dbId.includes("/")) throw new Error("invalid exchange grant");
    return JSON.stringify(["studio.db", hubId, dbId]);
}

/** @param {unknown} value @returns {value is string} */
function hash(value) {
    return typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
}

/**
 * Give a trusted Spoke one dedicated MessagePort to the Hub's exchange
 * KV, separate from its live database. The grant comes from the host.
 * Publishing an exchange ref only stages an upload. The driver must
 * separately accept the exact tip through the owning database worker.
 *
 * @param {MessagePort} port
 * @param {Grant & {kv: import("@agex-ts/kvgit").KVStore, onClose?: () => void} & Partial<Acceptance>} options
 */
export function serveExchange(port, { kv, hubId, dbId, prepare, accept, onClose }) {
    const id = scope({ hubId, dbId });
    const remote = new MemoryRemote(kv);
    const prefix = `${DB_BRANCHES}${dbId}/`;
    /** @param {string} branch */
    const granted = (branch) => typeof branch === "string" && branch.startsWith(prefix)
        && /^(0|[1-9][0-9]*)$/.test(branch.slice(prefix.length));
    const refs = async () => (await remote.listRefs()).filter((ref) => granted(ref.branch));

    /** @param {any} request */
    async function dispatch({ scope, method, branch, head, have, expected, commits }) {
        if (scope !== id) throw new Error("wrong exchange grant");
        if (method === "list") return refs();
        if (method === "prepare" && prepare) {
            const tip = await prepare();
            if (!granted(tip.branch) || !hash(tip.head)) throw new Error("invalid prepared tip");
            return { branch: tip.branch, head: tip.head };
        }
        if (!hash(head)) throw new Error("invalid commit");
        if (method === "fetch") {
            const reachable = new Set();
            for (const ref of await refs()) {
                for (const key of (await ancestryDelta(kv, ref.head, [])).keys()) reachable.add(key);
            }
            if (!reachable.has(head)) throw new Error("commit outside exchange grant");
            // Unknown or unrelated 'have' commits must not affect the delta.
            const known = have.filter((/** @type {string} */ h) => reachable.has(h));
            return Array.fromAsync(remote.fetch(head, known), encode);
        }
        if (!granted(branch)) throw new Error("branch outside exchange grant");
        if (method === "delete") return remote.deleteBranch(branch, head);

        const allowed = await refs();
        const current = allowed.find((ref) => ref.branch === branch)?.head ?? null;
        if (method === "accept" && accept) return current === head && accept({ branch, head });
        if (method !== "push") throw new Error("unsupported exchange operation");
        if (expected !== current) return false;

        // applyWire skips known hashes. Replaying directly on the host
        // would let a peer name a private commit as a head or parent (or
        // forge its wire record). Verify in isolation with only the
        // granted history, then publish just the verified head's delta.
        // An expired commit's record proves only that it exists, and a
        // database's log never has one.
        if (commits.some((/** @type {WireCommit} */ commit) => commit.expiredRoot !== undefined)) throw new Error("commit without its contents");
        const scratch = new Memory();
        for (const ref of allowed) await applyWire(scratch, remote.fetch(ref.head, []));
        const checked = new MemoryRemote(scratch);
        await checked.push(branch, null, head, commits.map(decode));
        const delta = checked.fetch(head, allowed.map((ref) => ref.head));
        return remote.push(branch, expected, head, delta);
    }

    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        port.onmessage = port.onmessageerror = null;
        port.postMessage({ closed: true });
        port.close();
        onClose?.();
    }
    port.addEventListener("close", close, { once: true });
    port.onmessageerror = close;
    // Serialize this port's exchanges, including prepare and acceptance.
    let tail = Promise.resolve();
    port.onmessage = ({ data }) => {
        if (data?.closed) return close();
        tail = tail.then(async () => {
            if (closed) return;
            const request = data?.request;
            try {
                const result = await dispatch(data);
                port.postMessage({ request, result });
            } catch (error) {
                port.postMessage({ request, error: errorText(error) });
            }
        });
    };
    return close;
}

/**
 * A test transport for one paired port. Both sides buffer a delta per
 * RPC. A dropped connection leaves acceptance uncertain. Reconnect and
 * compare heads before retrying.
 * @param {MessagePort} port @param {Grant} grant
 * @returns {import("@agex-ts/kvgit").Remote & Acceptance & {close: () => void}}
 */
export function exchangeRemote(port, grant) {
    const id = scope(grant);
    let closed = false;
    let next = 0;
    /** @type {Map<number, {resolve: (result: any) => void, reject: (error: Error) => void}>} */
    const pending = new Map();
    function close() {
        if (closed) return;
        closed = true;
        port.onmessage = port.onmessageerror = null;
        for (const call of pending.values()) call.reject(new Error("exchange disconnected"));
        pending.clear();
        port.postMessage({ closed: true });
        port.close();
    }
    port.addEventListener("close", close, { once: true });
    port.onmessageerror = close;
    port.onmessage = ({ data }) => {
        if (data.closed) return close();
        const { request, error, result } = data;
        const call = pending.get(request);
        if (!call) return;
        pending.delete(request);
        if (error !== undefined) call.reject(new Error(error));
        else call.resolve(result);
    };
    /** @param {string} method @param {object} [args] @returns {Promise<any>} */
    async function call(method, args = {}) {
        if (closed) throw new Error("exchange disconnected");
        const request = ++next;
        port.postMessage({ scope: id, request, method, ...args });
        return new Promise((resolve, reject) => pending.set(request, { resolve, reject }));
    }
    return {
        id, close,
        listRefs: () => call("list"),
        async *fetch(head, have) {
            for (const packed of await call("fetch", { head, have: [...have] })) yield decode(packed);
        },
        async push(branch, expected, head, commits) {
            return call("push", { branch, expected, head, commits: await Array.fromAsync(commits, encode) });
        },
        deleteBranch: (branch, head) => call("delete", { branch, head }),
        prepare: () => call("prepare"),
        accept: ({ branch, head }) => call("accept", { branch, head }),
    };
}

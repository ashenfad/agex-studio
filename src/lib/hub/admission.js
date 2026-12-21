import { errorText } from "../errors.js";

/** Parameter order is immaterial for JSON objects. A missing property and
 *  an explicit null must stay distinct. Reject lossy JSON conversions.
 *  @param {unknown} value
 *  @param {Set<object>} [parents]
 *  @returns {unknown} */
function canonical(value, parents = new Set()) {
    if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) {
        return value;
    }
    if (typeof value !== "object" || parents.has(value)) throw new Error("expected an acyclic JSON request");
    parents.add(value);
    const visit = (item) => canonical(item, parents);
    let result;
    if (Array.isArray(value)) {
        result = Array.from(value, visit);
    } else {
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) throw new Error("expected a JSON request");
        result = Object.fromEntries(Object.keys(value).sort().map((key) => [key, visit(value[key])]));
    }
    parents.delete(value);
    return result;
}

/** Canonical input used by both the in-memory and durable ledgers.
 * @param {string} requestId
 * @param {unknown} payload */
export function requestKey(requestId, payload) {
    if (typeof requestId !== "string" || !requestId.trim()) throw new Error("missing request ID");
    return JSON.stringify(canonical(payload));
}

/**
 * Share one ledger across connections to the same Hub incarnation. Include
 * the operation, target and arguments in the payload. A retry must still
 * find its entry even after the run has ended or the caller disconnected.
 */
export class RequestLedger {
    /** @type {Map<string, { key: string, result: Promise<unknown> }>} */
    #requests = new Map();

    /**
     * @template T
     * @param {string} requestId
     * @param {unknown} payload
     * @param {() => Promise<T> | T} execute
     * @returns {Promise<T>}
     */
    async run(requestId, payload, execute) {
        const key = requestKey(requestId, payload);
        let entry = this.#requests.get(requestId);
        if (entry) {
            if (entry.key !== key) throw new Error("request ID reused with a different payload");
        } else {
            // Publish before dispatch, including for reentrant calls. Keep
            // failures too, since a mutation may already have landed.
            const result = Promise.resolve().then(execute)
                .then((value) => structuredClone(value))
                .catch((error) => { throw new Error(errorText(error)); });
            entry = { key, result };
            this.#requests.set(requestId, entry);
        }
        try {
            return /** @type {T} */ (structuredClone(await entry.result));
        } catch (error) {
            throw new Error(errorText(error));
        }
    }
}

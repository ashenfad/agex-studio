// A cache value on its way to Python and back (`pack` and `unpack` in
// `program.py`). Text, booleans, null and numbers are themselves in JSON, and
// a list is one. Anything else is an object with one key, which says what it is:
//
//     {o: [[name, value]]}  an object      {i: "1"}      an integer past 2^53
//     {m: [[key, value]]}   a Map          {f: "NaN"}    NaN or an infinity
//     {s: [value]}          a Set          {d: 0}        a Date, in ms
//     {b: 3}                3 bytes        {a: ["f8", 3]} a typed array of 3
//
// The bytes follow, in the order they come up.

const ARRAYS = { i1: Int8Array, i2: Int16Array, u2: Uint16Array, i4: Int32Array, u4: Uint32Array, i8: BigInt64Array, u8: BigUint64Array, f4: Float32Array, f8: Float64Array };

/** @param {unknown} given @returns {{ tree: unknown, parts: Uint8Array[] }} */
export function toWire(given) {
    /** @type {Uint8Array[]} */
    const parts = [];
    /** @param {any} value @returns {unknown} */
    const wire = (value) => {
        if (value === undefined || value === null) return null;
        if (typeof value === "bigint") return { i: String(value) };
        if (typeof value === "number" && !Number.isFinite(value)) return { f: String(value) };
        if (typeof value !== "object") return value;
        if (Array.isArray(value)) return value.map(wire);
        if (value instanceof Map) return { m: [...value].map(([key, one]) => [wire(key), wire(one)]) };
        if (value instanceof Set) return { s: [...value].map(wire) };
        if (value instanceof Date) return { d: value.getTime() };
        if (ArrayBuffer.isView(value)) {
            parts.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            const kind = Object.entries(ARRAYS).find(([, type]) => value instanceof type)?.[0];
            return kind ? { a: [kind, /** @type {any} */ (value).length] } : { b: value.byteLength };
        }
        if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError(`it has a ${value.constructor?.name}, which Python has no match for`);
        return { o: Object.entries(value).map(([name, one]) => [name, wire(one)]) };
    };
    return { tree: wire(given), parts };
}

/** @param {any} given @param {Uint8Array} body */
export function fromWire(given, body) {
    let at = 0;
    // A copy: the message's bytes go with it, and an array's must be aligned.
    const take = (/** @type {number} */ size) => new Uint8Array(body.subarray(at, at += size));
    /** @param {any} value @returns {any} */
    const read = (value) => {
        if (typeof value !== "object" || value === null) return value;
        if (Array.isArray(value)) return value.map(read);
        const [[kind, held]] = Object.entries(value);
        switch (kind) {
            case "o": return Object.fromEntries(held.map((/** @type {any[]} */ [name, one]) => [name, read(one)]));
            case "m": return new Map(held.map((/** @type {any[]} */ [key, one]) => [read(key), read(one)]));
            case "s": return new Set(held.map(read));
            case "i": return BigInt(held);
            case "f": return Number(held);
            case "d": return new Date(held);
            case "b": return take(held);
            default: {
                const type = ARRAYS[/** @type {keyof typeof ARRAYS} */ (held[0])];
                return new type(take(held[1] * type.BYTES_PER_ELEMENT).buffer);
            }
        }
    };
    return read(given);
}

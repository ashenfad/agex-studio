/**
 * Pairing: how the helper tells the studio's page from code the agent
 * runs.
 *
 * Both are on the studio's origin. The agent's code runs in a worker
 * there, with the network's `fetch`, so the origin alone would let it
 * mint call tokens or spend a ChatGPT plan through the helper. So every
 * request from a browser carries a key, which the page keeps in
 * `localStorage`: a worker can't read it, and the agent's pages run in
 * iframes of an opaque origin, which can't either.
 *
 * The page gets its key by pairing. The helper prints a short code in
 * its terminal, the person types it into the studio's settings, and the
 * page trades it for a key. The code is never sent to a browser, so
 * nothing on the studio's origin can learn it: it has to come through
 * the person. A wrong guess counts against the code, and after a few a
 * new one is printed. A code that pairs is retired too.
 *
 * The helper keeps each key's digest, not the key, so a browser stays
 * paired across restarts.
 */

/** Crockford's base32, without the letters people misread for digits. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Wrong codes before the code is retired and a new one printed. */
const MAX_ATTEMPTS = 5;
/** The most keys kept; past it, the oldest goes. */
const MAX_KEYS = 32;

/**
 * Where the keys' digests live: `{ keys: [{ digest, pairedAt }] }`.
 *
 * @typedef {{ read(): Promise<{ keys: { digest: string, pairedAt: string }[] } | null>, write(value: { keys: { digest: string, pairedAt: string }[] }): Promise<void> }} KeyStore
 */

/** @param {Uint8Array} bytes */
function base64url(bytes) {
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** @param {string} text */
async function digestOf(text) {
    return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

/** A code as the person might type it: any case, dashes and spaces left out, O and I as 0 and 1.
 *  @param {string} code */
export function normalizeCode(code) {
    return code.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** @param {string} a @param {string} b */
function sameSecret(a, b) {
    if (a.length !== b.length) return false;
    let differ = 0;
    for (let i = 0; i < a.length; i++) differ |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return differ === 0;
}

/**
 * @param {object} options
 * @param {KeyStore} options.store
 * @param {(code: string) => void} options.show  prints the code where the person can read it: the helper's terminal
 * @param {() => number} [options.now]
 * @param {(line: string) => void} [options.log]
 */
export function createPairing(options) {
    const { store, show, now = Date.now, log = () => {} } = options;
    /** The code a browser pairs with now, as printed (`XXXX-XXXX`). */
    let code = "";
    let attempts = 0;
    /** @type {Set<string> | null} */
    let digests = null;

    /** A fresh code, printed. 40 bits: five guesses at one are worth nothing. */
    function renew() {
        const bytes = crypto.getRandomValues(new Uint8Array(8));
        const chars = [...bytes].map((b) => ALPHABET[b % 32]).join("");
        code = `${chars.slice(0, 4)}-${chars.slice(4)}`;
        attempts = 0;
        show(code);
    }

    async function known() {
        if (digests === null) digests = new Set(((await store.read())?.keys ?? []).map((k) => k.digest));
        return digests;
    }

    renew();

    return {
        /** The code now, for tests and the helper's own banner. */
        get code() {
            return code;
        },

        /**
         * A new key for the browser that sent the right code, or null.
         * Either way, the code is spent once it pairs or has been guessed
         * wrong too often.
         *
         * @param {unknown} given
         * @returns {Promise<string | null>}
         */
        async pair(given) {
            if (typeof given !== "string" || !sameSecret(normalizeCode(given), normalizeCode(code))) {
                attempts += 1;
                log(`pairing: a wrong code (${attempts} of ${MAX_ATTEMPTS})`);
                if (attempts >= MAX_ATTEMPTS) {
                    log("pairing: too many wrong codes; a new one:");
                    renew();
                }
                return null;
            }
            const key = base64url(crypto.getRandomValues(new Uint8Array(32)));
            const digest = await digestOf(key);
            const saved = (await store.read())?.keys ?? [];
            const keys = [...saved, { digest, pairedAt: new Date(now()).toISOString() }].slice(-MAX_KEYS);
            await store.write({ keys });
            digests = new Set(keys.map((k) => k.digest));
            log("pairing: a browser paired; the next one pairs with a new code:");
            renew();
            return key;
        },

        /** Whether `key` is one the helper gave a browser. @param {string | null} key */
        async valid(key) {
            if (typeof key !== "string" || key === "") return false;
            return (await known()).has(await digestOf(key));
        },

        /** Forgets `key`, as its browser unpairs. @param {string} key */
        async forget(key) {
            const digest = await digestOf(key);
            const saved = (await store.read())?.keys ?? [];
            const keys = saved.filter((k) => k.digest !== digest);
            if (keys.length === saved.length) return;
            await store.write({ keys });
            digests = new Set(keys.map((k) => k.digest));
        },
    };
}

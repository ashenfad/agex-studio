import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { APP_ORIGINS } from "../../apps-origin.js";

/**
 * Generated apps have their own origin. Local Studio's run_ts worker
 * shares this origin and can read or change IndexedDB, including any
 * CryptoKey stored there. Keep only authenticated ciphertext there.
 * The wrapping secret lives in window.localStorage, unavailable to
 * workers and outside the app-storage shim's namespace. This assumes
 * trusted Studio window code and a trusted browser profile.
 *
 * @typedef {{ privateKey: CryptoKey, publicKey: string }} Identity
 * @typedef {{ identity: Identity, repo: string, token: string, name: string, hubId: string, pinned: string }} Profile
 * @typedef {Omit<Profile, "identity"> & { publicKey: string, pkcs8: string }} Saved
 */

const dbName = "agex-hub-device-v1";
const curve = { name: "ECDSA", namedCurve: "P-256" };
const damaged = "Cannot read the paired device. Forget this pairing to start over.";

/** @param {ArrayBuffer} buffer */
function encode(buffer) {
    return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

/** @param {string} text */
function decode(text) {
    return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

/** @param {string} text */
function signingKey(text) {
    return crypto.subtle.importKey("pkcs8", decode(text), curve, false, ["sign"]);
}

// Only a freshly generated device can be enrolled. Never put key
// material on the identity object passed to the connection code.
/** @type {WeakMap<CryptoKey, {publicKey: string, pkcs8: string}>} */
const pending = new WeakMap();

/** @returns {Promise<Identity>} */
export async function newDevice() {
    const pair = await crypto.subtle.generateKey(curve, true, ["sign", "verify"]);
    const publicKey = encode(await crypto.subtle.exportKey("raw", pair.publicKey))
        .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const pkcs8 = encode(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const privateKey = await signingKey(pkcs8);
    pending.set(privateKey, { publicKey, pkcs8 });
    return { privateKey, publicKey };
}

/** @template T @param {(kv: IndexedDB) => Promise<T>} callback */
async function locked(callback) {
    return navigator.locks.request(dbName, async () => {
        if (typeof window === "undefined" || APP_ORIGINS.some(origin => new URL(origin).origin === window.location.origin)) {
            throw new Error("Pairing requires Studio and generated apps on separate origins.");
        }
        const kv = await IndexedDB.open({ dbName });
        try { return await callback(kv); }
        finally { kv.close(); }
    });
}

/** @param {string} secret */
function wrappingKey(secret) {
    return crypto.subtle.importKey("raw", decode(secret), "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** @param {Saved} profile @param {string} secret */
async function seal(profile, secret) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(profile));
    const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await wrappingKey(secret), plain);
    const bytes = new Uint8Array(iv.length + encrypted.byteLength);
    bytes.set(iv);
    bytes.set(new Uint8Array(encrypted), iv.length);
    return bytes;
}

/** @param {IndexedDB} kv @returns {Promise<Saved | null>} */
async function read(kv) {
    const secret = localStorage.getItem(dbName);
    const bytes = await kv.get("profile");
    if (secret === null && bytes === null) return null;
    if (!secret || !bytes || bytes.length > 16384) throw new Error(damaged);
    try {
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) },
            await wrappingKey(secret), bytes.slice(12));
        return JSON.parse(new TextDecoder().decode(plain));
    } catch {
        throw new Error(damaged);
    }
}

/** @returns {Promise<Profile | null>} */
export function loadDevice() {
    return locked(async kv => {
        const saved = await read(kv);
        if (!saved) return null;
        const { publicKey, pkcs8, ...profile } = saved;
        return { ...profile, identity: { publicKey, privateKey: await signingKey(pkcs8) } };
    });
}

/** @param {string} token */
function checkToken(token) {
    if (typeof token !== "string" || !/^[!-~]{1,1024}$/.test(token)) throw new Error("Enter a GitHub token.");
}

/** Call only after the Hub approves and authenticates this device.
 * @param {Profile} profile */
export function saveDevice({ identity, repo, token, name, hubId, pinned }) {
    return locked(async kv => {
        if (localStorage.getItem(dbName) !== null || await kv.has("profile")) {
            throw new Error("A device is already paired. Reload Studio.");
        }
        checkToken(token);
        const keys = pending.get(identity.privateKey);
        if (!keys || keys.publicKey !== identity.publicKey ||
            !/^[\w-]{1,39}\/[\w.-]{1,100}$/.test(repo) || !/^[a-f\d-]{36}$/i.test(hubId) ||
            !/^[\w-]{87}$/.test(pinned) || !name.trim() || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) {
            throw new Error("Invalid device pairing.");
        }
        const secret = encode(crypto.getRandomValues(new Uint8Array(32)).buffer);
        const bytes = await seal({ ...keys, repo, token, name, hubId, pinned }, secret);
        localStorage.setItem(dbName, secret);
        try { await kv.set("profile", bytes); }
        catch (error) {
            localStorage.removeItem(dbName);
            throw error;
        }
        pending.delete(identity.privateKey);
    });
}

/** Rotate only the credential for this particular pairing.
 * @param {Profile} profile @param {string} token */
export function updateToken(profile, token) {
    return locked(async kv => {
        checkToken(token);
        const saved = await read(kv);
        if (!saved || saved.publicKey !== profile.identity.publicKey || saved.pinned !== profile.pinned ||
            saved.hubId !== profile.hubId || saved.repo !== profile.repo || saved.token !== profile.token) {
            throw new Error("The pairing changed. Reload Studio.");
        }
        const secret = localStorage.getItem(dbName);
        if (!secret) throw new Error(damaged);
        await kv.set("profile", await seal({ ...saved, token }, secret));
    });
}

/** Forget this browser's credentials. The Hub owns revocation. */
export function forgetDevice() {
    return locked(async kv => {
        localStorage.removeItem(dbName);
        await kv.remove("profile");
    });
}

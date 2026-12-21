// Run on a fresh, reliable WebRTC channel before handing it to Studio.
// Each endpoint supplies its own *local* SDP and the exact remote SDP it
// applied. This binds the proofs to the DTLS fingerprints even if the
// signaling repository belongs to someone else. Never reuse certificates.
//
// The Spoke commits to its random challenge before the Hub chooses its
// challenge. The Hub proves its key before the Spoke opens the commitment.
// Both displays derive the same short code from the completed transcript.
// No code, approval command or private key goes through signaling.

/** @typedef {{send: (data: Uint8Array) => Promise<void>, receive: () => Promise<Uint8Array>, closed: Promise<void>, close: () => void}} Link */
/** @typedef {{identity: {privateKey: CryptoKey, publicKey: string}, hubId: string, offer: string, answer: string}} Channel */
/** @typedef {{publicKey: string, name: string, code: string}} Request */

const algorithm = { name: "ECDSA", hash: "SHA-256" };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function encode(bytes) {
    return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(text, size) {
    if (text.length !== Math.ceil(size * 4 / 3) || /[^A-Za-z0-9_-]/.test(text)) throw invalid();
    const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    if (encode(bytes) !== text) throw invalid();
    return bytes;
}

function random() {
    return encode(crypto.getRandomValues(new Uint8Array(32)));
}

function invalid() {
    return new Error("Invalid Studio pairing message.");
}

function checkName(name) {
    if (typeof name !== "string" || !name.trim() || name.length > 64 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)) {
        throw new Error("Enter a device name of 1 to 64 characters on one line.");
    }
}

async function key(text) {
    const bytes = decode(text, 65);
    if (bytes[0] !== 4) throw invalid();
    return crypto.subtle.importKey("raw", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

// Fixed-order tuples of strings. Distinct roles for proofs, approval and
// confirmation keep the signatures from being interchangeable.
function payload(role, fields) {
    return encoder.encode(JSON.stringify(["studio-pairing/v1", role, ...fields]));
}

async function digest(role, fields) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", payload(role, fields)));
}

async function code(fields) {
    const bytes = await digest("compare", fields);
    let number = 0;
    for (const byte of bytes.subarray(0, 6)) number = number * 256 + byte;
    return String(number % 100_000_000).padStart(8, "0");
}

async function sign(identity, role, fields) {
    return encode(new Uint8Array(await crypto.subtle.sign(algorithm, identity.privateKey, payload(role, fields))));
}

async function verify(peer, signature, role, fields) {
    if (!await crypto.subtle.verify(algorithm, peer, decode(signature, 64), payload(role, fields))) {
        throw new Error("Studio pairing proof failed.");
    }
}

function send(link, type, ...fields) {
    return link.send(encoder.encode(JSON.stringify([type, ...fields])));
}

/** @returns {Promise<string[]>} */
async function receive(link, type, count) {
    const packet = await link.receive();
    if (packet.byteLength > 1024) throw invalid();
    let message;
    try {
        message = JSON.parse(decoder.decode(packet));
    } catch {
        throw invalid();
    }
    if (!Array.isArray(message) || message.length !== count + 1 || message[0] !== type ||
        message.some(value => typeof value !== "string")) throw invalid();
    return message.slice(1);
}

async function confirm(link, decision) {
    if (await Promise.race([link.closed, decision]) !== true) throw new Error("Pairing declined or disconnected.");
}

/**
 * The Hub's local trust store decides who may connect, including on
 * reconnects. The caller rechecks trust when registering the live link.
 * @param {Link} link
 * @param {Channel & {approve: (request: Request) => Promise<boolean>}} options
 * @returns {Promise<string>} authenticated Spoke key
 */
export async function authenticateHub(link, { identity, offer, answer, hubId, approve }) {
    try {
        const [publicKey, name, commitment] = await receive(link, "commit", 3);
        checkName(name);
        decode(commitment, 32);
        const peer = await key(publicKey);
        const start = [hubId, offer, answer, publicKey, name];
        const nonce = random();
        const challenge = [...start, commitment, identity.publicKey, nonce];
        await send(link, "challenge", identity.publicKey, nonce, await sign(identity, "hub", challenge));

        const [opening, proof] = await receive(link, "open", 2);
        decode(opening, 32);
        if (encode(await digest("commit", [...start, opening])) !== commitment) throw invalid();
        const transcript = [...challenge, opening];
        await verify(peer, proof, "spoke", transcript);
        await confirm(link, approve({ publicKey, name, code: await code(transcript) }));
        await send(link, "approved", await sign(identity, "approved", transcript));
        const [accepted] = await receive(link, "accepted", 1);
        await verify(peer, accepted, "accepted", transcript);
        return publicKey;
    } catch (error) {
        link.close();
        throw error;
    }
}

/**
 * On first use the owner must compare the code at both ends. Pin only
 * the returned key. Never retry a failed pin as a first connection.
 * @param {Link} link
 * @param {Channel & {name: string, pinned: string|null, onCode: (code: string) => Promise<boolean>}} options
 * @returns {Promise<string>} authenticated Hub key
 */
export async function authenticateSpoke(link, { identity, offer, answer, hubId, name, pinned, onCode }) {
    try {
        checkName(name);
        const start = [hubId, offer, answer, identity.publicKey, name];
        const opening = random();
        const commitment = encode(await digest("commit", [...start, opening]));
        await send(link, "commit", identity.publicKey, name, commitment);

        const [publicKey, nonce, proof] = await receive(link, "challenge", 3);
        if (pinned !== null && pinned !== publicKey) throw new Error("Hub key changed. Pairing refused.");
        decode(nonce, 32);
        const peer = await key(publicKey);
        const challenge = [...start, commitment, publicKey, nonce];
        await verify(peer, proof, "hub", challenge);
        const transcript = [...challenge, opening];
        await send(link, "open", opening, await sign(identity, "spoke", transcript));
        if (pinned === null) await confirm(link, onCode(await code(transcript)));
        const [approved] = await receive(link, "approved", 1);
        await verify(peer, approved, "approved", transcript);
        await send(link, "accepted", await sign(identity, "accepted", transcript));
        return publicKey;
    } catch (error) {
        link.close();
        throw error;
    }
}

import { ISSUER } from "./chatgpt.js";

const ISSUED = "oaiapp_test123";
const GRANTED = "chatgpt.tokens.use.direct email offline_access openid profile resource.invoke";

const b64url = (/** @type {string | Uint8Array} */ v) => Buffer.from(v).toString("base64url");

/** An RSA key pair, its public half as OpenAI's JWKS lists it. */
async function keyPair() {
    const pair = await crypto.subtle.generateKey(
        { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
        true,
        ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    return { privateKey: pair.privateKey, jwk: { ...jwk, kid: "k1", alg: "RS256", use: "sig" } };
}
const KEYS = await keyPair();

/** An ID token signed with `KEYS`. @param {Record<string, unknown>} claims */
async function idToken(claims, key = KEYS.privateKey) {
    const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
    const body = b64url(JSON.stringify({ iss: ISSUER, aud: ISSUED, sub: "user-1", email: "a@example.com", iat: 1, exp: Math.floor(Date.now() / 1000) + 3600, ...claims }));
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(signature))}`;
}

export { ISSUED, GRANTED, KEYS, keyPair, idToken };

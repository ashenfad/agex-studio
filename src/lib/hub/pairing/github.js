import { z } from "zod";
import { base64ToBytes, bytesToBase64 } from "../../bytes.js";

// One private repository per Hub. Only this file on the signaling branch
// changes. Removing expired exchanges can't erase addresses from Git history.
const BRANCH = "studio-signaling";
const FILE = "/contents/studio-signaling.json";
const MAX_BYTES = 512 * 1024;
const MAX_TTL = 180_000;
const hub = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/) });
const sdp = z.string().min(1).max(24 * 1024);
const offer = z.object({ id: z.uuid(), hubId: z.uuid(), expires: z.int(), sdp });
const mailbox = z.object({
    version: z.literal(1),
    hub,
    entries: z.array(z.object({ offer, answer: sdp.optional() })).max(8),
});
/** @typedef {z.infer<typeof offer>} Offer */
/** @typedef {z.infer<typeof mailbox>} Mail */

/** @returns {Mail} */
function validate(value) {
    const parsed = mailbox.safeParse(value);
    if (parsed.success) {
        const mail = parsed.data;
        if (mail.entries.every(e => e.offer.hubId === mail.hub.id && e.offer.expires <= Date.now() + MAX_TTL)
            && new Set(mail.entries.map(e => e.offer.id)).size === mail.entries.length) return mail;
    }
    throw new Error("Invalid or full GitHub signaling mailbox.");
}

function decode(file) {
    try {
        if (file.type === "file" && file.encoding === "base64" && file.size <= MAX_BYTES &&
            typeof file.content === "string" && file.content.length <= MAX_BYTES * 1.5 && /^[a-f0-9]{40}$/.test(file.sha)) {
            const bytes = base64ToBytes(file.content);
            if (bytes.length <= MAX_BYTES) return validate(JSON.parse(new TextDecoder().decode(bytes)));
        }
    } catch {
        // Don't surface untrusted repository data in error messages.
    }
    throw new Error("Invalid GitHub signaling file.");
}

function pause(ms, signal) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", stop);
            resolve();
        }, ms);
        function stop() {
            clearTimeout(timer);
            reject(signal.reason);
        }
        signal?.addEventListener("abort", stop, { once: true });
    });
}

function match(entries, request) {
    const entry = entries.find(e => e.offer.id === request.id);
    if (!entry || entry.offer.sdp !== request.sdp || entry.offer.expires !== request.expires ||
        entry.offer.hubId !== request.hubId) throw new Error("GitHub offer changed or expired.");
    return entry;
}

/**
 * Signaling conveys no authority. Call publish at Hub startup, then poll
 * offers. On the Spoke, discover before offer and waitAnswer. Keep each
 * instance for its ETag and rate limit window across connection attempts.
 * @param {{repo: string, token: string, fetch?: typeof fetch}} config
 */
export function githubMailbox({ repo, token, fetch: request = globalThis.fetch }) {
    if (typeof repo !== "string" || !/^[a-z0-9-]{1,39}\/(?!\.{1,2}$)[\w.-]{1,100}$/i.test(repo)) {
        throw new Error("Enter a GitHub repository as owner/name.");
    }
    if (typeof token !== "string" || !/^[!-~]+$/.test(token)) throw new Error("Enter a GitHub token.");
    const url = "https://api.github.com/repos/" + repo;
    let retryAt = 0;
    let failures = 0;
    /** @type {{etag: string, sha: string, mail: Mail} | undefined} */
    let cache;

    function limited() {
        return Object.assign(new Error("GitHub rate limit reached. Try again later."), { retryAt });
    }

    /** @param {{body?: object, etag?: string, allow?: number[]}} options */
    async function api(path, signal, options = {}) {
        const { body, etag, allow = [] } = options;
        signal?.throwIfAborted();
        if (Date.now() < retryAt) throw limited();
        const timeout = AbortSignal.timeout(15_000);
        let response;
        try {
            response = await request(url + path, {
                method: body ? (path === FILE ? "PUT" : "POST") : "GET",
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
                redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
                headers: {
                    Accept: "application/vnd.github+json",
                    Authorization: "Bearer " + token,
                    ...(etag && { "If-None-Match": etag }),
                    ...(body && { "Content-Type": "application/json" }),
                },
                ...(body && { body: JSON.stringify(body) }),
            });
        } catch {
            signal?.throwIfAborted();
            throw new Error("Could not reach GitHub for signaling.");
        }
        const { status, headers } = response;
        const reset = headers.get("x-ratelimit-remaining") === "0" ? Number(headers.get("x-ratelimit-reset")) * 1000 : 0;
        const retry = headers.get("retry-after");
        const after = Number(retry) * 1000 || Math.max(0, Date.parse(retry) - Date.now()) || 0;
        if (reset || after) retryAt = Math.max(retryAt, reset, Date.now() + after);
        if (status === 429 || (status === 403 && (reset || after || /rate limit/i.test(await response.text())))) {
            if (retryAt <= Date.now()) retryAt = Math.max(retryAt, Date.now() + 60_000 * 2 ** Math.min(5, failures++));
            throw limited();
        }
        if (!response.ok && !allow.includes(status)) {
            if ([401, 403, 404].includes(status)) throw new Error("Check the GitHub repository and token's Contents read/write access.");
            throw new Error("GitHub signaling request failed (" + status + ").");
        }
        // Release unused bodies on Node even during repeated write conflicts.
        if (body || !response.ok || path.startsWith("/git/ref/")) await response.body?.cancel();
        failures = 0;
        return response;
    }

    async function checkRepo(signal) {
        const info = await (await api("", signal)).json();
        if (info.private !== true || info.visibility !== "private") throw new Error("Use a private GitHub repository for signaling.");
    }

    async function read(signal) {
        const prior = cache;
        const r = await api(FILE + "?ref=" + BRANCH, signal, { etag: prior?.etag, allow: [304, 404] });
        if (r.status === 304 && prior) return prior;
        if (r.status === 404) {
            cache = undefined;
            return;
        }
        const file = await r.json();
        cache = { etag: r.headers.get("etag"), sha: file.sha, mail: decode(file) };
        return cache;
    }

    // GitHub's Contents API compares the old blob SHA at update. On
    // contention reapply just our edit to the latest live set of offers.
    /** @param {(current?: Mail) => Mail} change */
    async function edit(signal, change) {
        for (let attempt = 0; attempt < 4; attempt++) {
            const current = await read(signal);
            const old = current?.mail;
            const live = old && { ...old, entries: old.entries.filter(e => e.offer.expires > Date.now()) };
            const next = validate(change(live));
            if (JSON.stringify(old) === JSON.stringify(next)) return next;
            const bytes = new TextEncoder().encode(JSON.stringify(next));
            if (bytes.length > MAX_BYTES) throw new Error("GitHub signaling mailbox is full.");
            await checkRepo(signal);
            const r = await api(FILE, signal, {
                body: {
                    branch: BRANCH, sha: current?.sha, message: "Studio signaling [skip ci]",
                    content: bytesToBase64(bytes),
                },
                allow: [409, 422],
            });
            cache = undefined;
            if (r.ok) return next;
            await pause(100 * (attempt + 1), signal);
        }
        throw new Error("Could not update GitHub signaling. Check branch permissions and try again.");
    }

    /** @param {Mail} mail */
    function requireHub(mail, id) {
        if (!mail || mail.hub.id !== id) throw new Error("Check that the right Hub is publishing to this repository.");
        return mail;
    }

    return {
        /** @param {{id:string, name:string}} identity @param {AbortSignal} [signal] */
        async publish(identity, signal) {
            await checkRepo(signal);
            const ref = await api("/git/ref/heads/" + BRANCH, signal, { allow: [404] });
            if (ref.status === 404) {
                const commits = await api("/commits?per_page=1", signal, { allow: [409] });
                const sha = commits.ok && (await commits.json())[0]?.sha;
                if (!sha) throw new Error("Initialize the private signaling repository with a commit first.");
                await api("/git/refs", signal, { body: { ref: "refs/heads/" + BRANCH, sha } });
            }
            await edit(signal, mail => ({
                version: 1, hub: identity, entries: mail ? requireHub(mail, identity.id).entries : [],
            }));
        },

        /** @param {AbortSignal} [signal] */
        async discover(signal) {
            await checkRepo(signal);
            const file = await read(signal);
            if (!file) throw new Error("Start the Hub with this signaling repository first.");
            return { ...file.mail.hub };
        },

        /** @param {Offer} request @param {AbortSignal} [signal] */
        async offer(request, signal) {
            await edit(signal, mail => {
                requireHub(mail, request.hubId);
                if (request.expires <= Date.now()) throw new Error("GitHub offer expired.");
                return { ...mail, entries: [...mail.entries, { offer: request }] };
            });
        },

        /** @param {string} hubId @param {AbortSignal} [signal] */
        async offers(hubId, signal) {
            const mail = await edit(signal, mail => requireHub(mail, hubId));
            return mail.entries.filter(e => !e.answer).map(e => e.offer);
        },

        /** @param {Offer} request @param {string} answer @param {AbortSignal} [signal] */
        async answer(request, answer, signal) {
            await edit(signal, mail => {
                const entry = match(requireHub(mail, request.hubId).entries, request);
                if (entry.answer) throw new Error("GitHub offer already answered.");
                return { ...mail, entries: mail.entries.map(e => e === entry ? { ...e, answer } : e) };
            });
        },

        /** @param {Offer} request @param {AbortSignal} [signal] */
        async waitAnswer(request, signal) {
            while (Date.now() < request.expires) {
                const current = await read(signal);
                const entry = match(requireHub(current?.mail, request.hubId).entries, request);
                if (request.expires <= Date.now()) break;
                if (entry.answer) return entry.answer;
                await pause(Math.min(request.expires - Date.now(), 1500), signal);
            }
            throw new Error("GitHub offer expired. Check the Hub is online.");
        },
    };
}

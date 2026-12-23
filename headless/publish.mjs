// Publishing a session as a secret gist, on the Hub's own GitHub sign-in,
// so no device needs a token for it or has to hold the session's history.
import { sha256Hex } from "@agex-ts/world";
import { bundleMedia, encodeBundle } from "../src/lib/bundle.js";
import { publishGist } from "../src/lib/gist.js";
import { tagPublished } from "../src/lib/publishing.js";
import { appBranch, snapshotBranch } from "../src/lib/snapshot.js";

/** @typedef {import("../src/lib/hub/port-host.js").Publish} Publish */

/** How long GitHub may take: a large session is a slow upload. */
const UPLOAD_MS = 5 * 60_000;
const ASK_MS = 10_000;
const NO_TOKEN = "To publish sessions, run gh auth login on the Hub’s computer, or set HUB_GIST_TOKEN in its .env.";
const asItIs = async (/** @type {import("../src/lib/image-compact.js").Img} */ image) => image;

/** The chat's images as local Studio's current state has them: thumbnails,
 *  and beside them the full ones the model may still be sent, or that
 *  were in the last turns (`bundleMedia`). They're only on their way out,
 *  so not kept in the store.
 *  @param {import("@agex-ts/world").MediaStore} kept the store's own */
function fullImages(kept) {
    /** @type {Map<string, Uint8Array>} */
    const full = new Map();
    return {
        async put(/** @type {Uint8Array} */ bytes) {
            const sha256 = await sha256Hex(bytes);
            full.set(sha256, bytes);
            return { sha256, bytes: bytes.length };
        },
        get: async (/** @type {string} */ sha256) => full.get(sha256) ?? kept.get(sha256),
    };
}

/**
 * The port host's `Publish`, and `close`, which cuts off what's under way.
 *
 * @param {{
 *   store: import("@agex-ts/world").Store,
 *   studio: import("./sessions.mjs").HubSessions,
 *   token: () => Promise<string | null>,
 *   shrinking: ReturnType<typeof import("./chromium/index.js").createChromiumRunner>["shrinking"],
 *   fetch?: typeof fetch,
 * }} options `token` is asked for each time, so a new sign-in needs no restart
 */
export function publishSessions({ store, studio, token, shrinking, fetch = globalThis.fetch }) {
    const closing = new AbortController();
    /** @type {Map<string, Promise<unknown>>} */
    const underWay = new Map();

    /** @param {number} ms @returns {typeof globalThis.fetch} */
    const github = ms => async (url, init) => {
        const late = AbortSignal.timeout(ms);
        try {
            // A redirect must never forward the token.
            return await fetch(url, { ...init, redirect: "error", signal: AbortSignal.any([closing.signal, late]) });
        } catch {
            throw new Error(closing.signal.aborted ? "Hub closed" : late.aborted ? "GitHub didn’t answer the Hub in time." : "The Hub couldn’t reach GitHub.");
        }
    };

    /** @param {string} name @param {import("../src/lib/publishing.js").Shape} shape @param {boolean} fresh */
    async function publish(name, shape, fresh) {
        const { head, title } = await studio.settled(name);
        const signedIn = await token();
        if (!signedIn) throw new Error(NO_TOKEN);
        const existing = fresh ? null : await studio.published(name, shape);
        // The version's tag keeps this commit, not the session's history,
        // which would then outlast the session and any compacting.
        const snapshot = `${name}.snapshot-${crypto.randomUUID().slice(0, 8)}`;
        const media = fullImages(store.media);
        const snap = (/** @type {import("../src/lib/snapshot.js").ImageOptions} */ images) => snapshotBranch(store, head, snapshot, { session: name }, images);
        try {
            const at = await (shape === "app" ? appBranch(store, head, snapshot) : shape === "current"
                ? shrinking(({ compact, thumbnail }) => snap({ compact, media: { store: media, thumbnail, again: true } }))
                : snap({ compact: asItIs, thumbnail: asItIs }));
            const [branch, commit] = shape === "everything" ? [name, head] : [snapshot, at];
            const images = shape === "app" ? [] : await bundleMedia(store, `${branch}@${commit}`, { media, reaches: shape === "current" });
            const bytes = await encodeBundle(store.repo.store, commit, { title, shape }, images);
            const gist = await publishGist({ token: signedIn, title, bytes, existing, fetchImpl: github(UPLOAD_MS) });
            // It's out there now, so its link has to reach the owner even if
            // the session went to the trash meanwhile.
            try {
                await studio.recordPublished(name, gist, shape);
                await tagPublished(store, `${snapshot}@${at}`, gist, { shape, session: name, title });
            } catch (error) {
                console.warn("A session was published, but the Hub couldn’t record it.", name, error);
            }
            return { ...gist, size: bytes.length };
        } finally {
            await store.repo.branches.delete(snapshot).catch(() => {});
        }
    }

    /** @type {Publish} */
    const service = {
        async publisher() {
            const signedIn = await token();
            if (!signedIn) return { account: "", problem: NO_TOKEN };
            /** @type {Response} */
            let answer;
            try {
                answer = await github(ASK_MS)("https://api.github.com/user", { headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${signedIn}` } });
            } catch (error) {
                return { account: "", problem: error.message };
            }
            if (answer.status === 401) return { account: "", problem: "GitHub refused the Hub’s token. " + NO_TOKEN };
            if (!answer.ok) return { account: "", problem: `GitHub answered the Hub with ${answer.status}.` };
            const { login } = await answer.json();
            // Only a classic token, as gh's is, says what it may do.
            const scopes = answer.headers.get("x-oauth-scopes");
            const able = !scopes || scopes.split(/,\s*/).includes("gist");
            return { account: String(login), problem: able ? "" : "The Hub’s GitHub token can’t make gists. Run gh auth refresh -s gist on its computer." };
        },
        published: name => studio.published(name, "current"),
        publishedApp: name => studio.published(name, "app"),
        publishSession(name, shape, fresh) {
            if (underWay.has(name)) throw new Error("This session is already being published.");
            const done = publish(name, shape, fresh).finally(() => underWay.delete(name));
            underWay.set(name, done);
            return done;
        },
    };
    return {
        service,
        async close() {
            closing.abort();
            await Promise.allSettled(underWay.values());
        },
    };
}

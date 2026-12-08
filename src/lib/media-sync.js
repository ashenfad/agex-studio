/**
 * The media branch: the full images synced sessions refer to, on a
 * branch of the sync repo of their own, `media/store`, apart from the
 * sessions. A tool's image kept by reference is a thumbnail in its run
 * record and the full image in the store's media store; the full image
 * goes to other devices through this branch.
 *
 *     media/<sha256>   an image's bytes
 *     uses.json        {"format": 1, "sessions": {"<session>": {"head": "<commit>", "media": ["<sha256>", …]}}}
 *
 * `uses.json` says, for each synced session, the full images its head
 * uses and which head that was. The branch is plain git (blobs, a tree,
 * a commit), not a kvgit branch: kvgit's roster lists only branches with
 * a manifest, and its trash only `archived/*`, so session sync never
 * sees it.
 *
 * Every update is one commit with no parent, its tree built on the last
 * one's, landed by `updateRefs` from the commit read (forced, since it
 * doesn't descend): the compare-and-swap a session's push uses. A lost
 * race reads the branch again and tries again. Each update lets go of
 * the images no entry names, so the branch holds what some synced
 * session's head uses, and its history nothing an update removed.
 *
 * Images go first: a session's sync pulls, and only when it then has
 * something to push does it put up the images its head uses and set
 * its entry, before the push (`syncSession`). A session emptied from
 * the trash loses its entry (`dropSessionMedia`); one in the trash
 * keeps it, so a restore finds its images.
 *
 * Reading is on demand: a full image this device lacks is read from the
 * branch when something asks for it (`ReadThroughMedia`), the model's
 * requests, the transcript and a bundle's export alike.
 */

import { isAncestor, pullBranch, pushBranch } from "@agex-ts/kvgit";
import { GithubError } from "@agex-ts/kvgit/github";
import { sha256Hex } from "@agex-ts/world";

export const MEDIA_BRANCH = "media/store";
const REF = `refs/heads/${MEDIA_BRANCH}`;
const USES = "uses.json";
const ZERO_OID = "0".repeat(40);
const SHA256 = /^[0-9a-f]{64}$/;

/** How many times an update tries, losing a race each time, before it
 *  leaves the branch to a later sync. */
export const UPDATE_TRIES = 5;

/**
 * @typedef {{ head: string, media: string[] }} UsesEntry
 * @typedef {{ format: 1, sessions: Record<string, UsesEntry> }} Uses
 * @typedef {{
 *   repoId: string,
 *   commit: string | null,
 *   tree: string | null,
 *   uses: Uses,
 *   usesText: string | null,
 *   media: Map<string, string>,
 * }} MediaBranch the branch as read: `commit` and `tree` null when there
 *   is no branch yet; `media` each image it holds, by SHA-256, to its git
 *   blob's SHA.
 * @typedef {"updated" | "unchanged" | "moving"} UpdateStatus `moving`: it
 *   lost the race `UPDATE_TRIES` times, and nothing landed.
 */

const READ_QUERY = `query MediaBranch($owner: String!, $name: String!, $q: String!) {
  repository(owner: $owner, name: $name) {
    id
    ref(qualifiedName: $q) {
      target {
        oid
        ... on Commit {
          tree { oid }
          uses: file(path: "${USES}") { oid object { ... on Blob { text isTruncated } } }
          media: file(path: "media") { object { ... on Tree { entries { name oid } } } }
        }
      }
    }
  }
}`;

const UPDATE_REFS = `mutation($repoId: ID!, $updates: [RefUpdate!]!) {
  updateRefs(input: {repositoryId: $repoId, refUpdates: $updates}) { clientMutationId }
}`;

/** Nothing in use: what the branch says before its first update. @returns {Uses} */
export function noUses() {
    return { format: 1, sessions: {} };
}

/**
 * `uses.json`'s text, read; an error naming what is wrong when it isn't
 * one this studio reads.
 *
 * @param {string} text
 * @returns {Uses}
 */
export function parseUses(text) {
    /** @type {any} */
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error("the media branch's uses.json isn't JSON");
    }
    if (value?.format !== 1) throw new Error(`the media branch is format ${JSON.stringify(value?.format)}, which this studio doesn't read`);
    const sessions = value.sessions;
    if (typeof sessions !== "object" || sessions === null || Array.isArray(sessions)) throw new Error("the media branch's uses.json names no sessions");
    /** @type {Record<string, UsesEntry>} */
    const out = {};
    for (const [name, entry] of Object.entries(sessions)) {
        if (typeof entry?.head !== "string" || !Array.isArray(entry.media) || !entry.media.every((/** @type {unknown} */ m) => typeof m === "string" && SHA256.test(m))) {
            throw new Error(`the media branch's entry for ${JSON.stringify(name)} isn't one this studio reads`);
        }
        out[name] = { head: entry.head, media: [...entry.media] };
    }
    return { format: 1, sessions: out };
}

/**
 * `uses` as `uses.json` holds it: sessions by name, each one's images
 * sorted and once.
 *
 * @param {Uses} uses
 */
export function usesText(uses) {
    /** @type {Record<string, UsesEntry>} */
    const sessions = {};
    for (const name of Object.keys(uses.sessions).sort()) {
        const entry = /** @type {UsesEntry} */ (uses.sessions[name]);
        sessions[name] = { head: entry.head, media: [...new Set(entry.media)].sort() };
    }
    return `${JSON.stringify({ format: 1, sessions })}\n`;
}

/** Every image an entry of `uses` names. @param {Uses} uses */
export function namedMedia(uses) {
    /** @type {Set<string>} */
    const out = new Set();
    for (const entry of Object.values(uses.sessions)) for (const sha256 of entry.media) out.add(sha256);
    return out;
}

/** A copy of `uses` an edit may change. @param {Uses} uses @returns {Uses} */
function copyUses(uses) {
    return { format: 1, sessions: Object.fromEntries(Object.entries(uses.sessions).map(([name, e]) => [name, { head: e.head, media: [...e.media] }])) };
}

/** A GraphQL failure as the sync reads one. @param {string} what @param {import("@agex-ts/kvgit/github").GraphqlError[]} errors */
function graphqlFailure(what, errors) {
    const message = errors.map((e) => `${e.type ?? "ERROR"}: ${e.message}`).join("; ");
    return new GithubError("validation", 200, `the media branch's ${what}: ${message || "no data"}`);
}

/**
 * The media branch of the repo `client` reaches: read it, and update its
 * `uses.json` with the images that takes.
 */
export class MediaBranchRemote {
    #client;
    #owner;
    #name;

    /** @param {import("@agex-ts/kvgit/github").GithubClient} client */
    constructor(client) {
        this.#client = client;
        const [owner = "", name = ""] = client.repo.split("/");
        this.#owner = owner;
        this.#name = name;
    }

    /**
     * The branch as it is now: its commit and tree, what `uses.json`
     * says, and the images it holds. One query, and a read of
     * `uses.json`'s blob when the query's text of it is cut short.
     *
     * @returns {Promise<MediaBranch>}
     */
    async read() {
        /** @typedef {{ oid: string, object: { text?: string | null, isTruncated?: boolean } | null }} UsesNode */
        /** @typedef {{ object: { entries?: Array<{ name: string, oid: string }> } | null }} MediaNode */
        /** @typedef {{ oid: string, tree?: { oid: string }, uses?: UsesNode | null, media?: MediaNode | null }} Target */
        const res = await this.#client.graphql(READ_QUERY, { owner: this.#owner, name: this.#name, q: REF });
        // GitHub reports a path the commit lacks (a branch with no images yet) as NOT_FOUND beside the data
        const errors = res.errors.filter((e) => !(e.type === "NOT_FOUND" && (e.path?.at(-1) === "uses" || e.path?.at(-1) === "media")));
        const data = /** @type {{ repository: { id: string, ref: { target: Target } | null } } | null} */ (res.data);
        if (data === null || errors.length > 0) throw graphqlFailure("read", errors);
        const { id: repoId, ref } = data.repository;
        if (ref === null) return { repoId, commit: null, tree: null, uses: noUses(), usesText: null, media: new Map() };
        const target = ref.target;
        /** @type {string | null} */
        let text = null;
        if (target.uses != null) {
            const object = target.uses.object;
            text = typeof object?.text === "string" && object.isTruncated !== true ? object.text : await this.#blobText(target.uses.oid);
        }
        /** @type {Map<string, string>} */
        const media = new Map();
        for (const entry of target.media?.object?.entries ?? []) {
            if (SHA256.test(entry.name)) media.set(entry.name, entry.oid);
        }
        return {
            repoId,
            commit: target.oid,
            tree: target.tree?.oid ?? null,
            uses: text === null ? noUses() : parseUses(text),
            usesText: text,
            media,
        };
    }

    /** A blob's bytes by its git SHA (an image's, from `read`'s
     *  `media`); null when the repo doesn't have it. @param {string} sha */
    readBlob(sha) {
        return this.#client.getBlobRaw(sha);
    }

    /** A blob's bytes as text. @param {string} sha */
    async #blobText(sha) {
        const bytes = await this.#client.getBlobRaw(sha);
        if (bytes === null) throw new Error("the media branch's uses.json can't be read");
        return new TextDecoder().decode(bytes);
    }

    /**
     * Change what `uses.json` says by `edit`, and land it with the images
     * it then names that the branch lacks, letting go of those it no
     * longer names. A lost race reads the branch again and edits that,
     * up to `UPDATE_TRIES` times.
     *
     * An image the branch lacks and `images` can't give (null) can't be
     * fetched from here either: no entry names it, and the result lists
     * it as `unavailable`.
     *
     * @param {(uses: Uses, branch: MediaBranch) => Uses | null | Promise<Uses | null>} edit
     *   what `uses.json` should say, given what it says (a copy, to
     *   change); null for no change
     * @param {{ images: (sha256: string) => Promise<Uint8Array | null>, message?: string }} opts
     *   `images`: the bytes of an image to upload
     * @returns {Promise<{ status: UpdateStatus, branch: MediaBranch, unavailable: string[] }>}
     *   the branch as this update left it, or as last read
     */
    async update(edit, { images, message = "Update the media store" }) {
        /** Each image uploaded, by SHA-256, to its blob: kept across tries. @type {Map<string, string>} */
        const uploaded = new Map();
        let branch = await this.read();
        for (let tries = 0; tries < UPDATE_TRIES; tries++) {
            const edited = await edit(copyUses(branch.uses), branch);
            if (edited === null) return { status: "unchanged", branch, unavailable: [] };
            const uses = copyUses(edited);
            /** @type {Set<string>} */
            const unavailable = new Set();
            for (const sha256 of namedMedia(uses)) {
                if (branch.media.has(sha256) || uploaded.has(sha256)) continue;
                const bytes = await images(sha256);
                if (bytes === null) unavailable.add(sha256);
                else uploaded.set(sha256, await this.#client.createBlob(bytes));
            }
            if (unavailable.size > 0) {
                for (const entry of Object.values(uses.sessions)) entry.media = entry.media.filter((s) => !unavailable.has(s));
            }
            const keep = namedMedia(uses);
            /** @type {Array<Record<string, string | null>>} */
            const tree = [];
            /** @type {Map<string, string>} */
            const media = new Map();
            for (const sha256 of keep) {
                const held = branch.media.get(sha256);
                if (held !== undefined) media.set(sha256, held);
                else {
                    const sha = /** @type {string} */ (uploaded.get(sha256));
                    media.set(sha256, sha);
                    tree.push({ path: `media/${sha256}`, mode: "100644", type: "blob", sha });
                }
            }
            for (const sha256 of branch.media.keys()) {
                if (!keep.has(sha256)) tree.push({ path: `media/${sha256}`, mode: "100644", type: "blob", sha: null });
            }
            const text = usesText(uses);
            const missing = [...unavailable].sort();
            if (tree.length === 0 && text === branch.usesText) return { status: "unchanged", branch, unavailable: missing };
            tree.push({ path: USES, mode: "100644", type: "blob", content: text });
            const made = await this.#client.request("POST", "git/trees", { ...(branch.tree !== null && { base_tree: branch.tree }), tree });
            const treeSha = /** @type {{ sha: string }} */ (made).sha;
            const commit = /** @type {{ sha: string }} */ (await this.#client.request("POST", "git/commits", { message, tree: treeSha, parents: [] })).sha;
            const after = await this.#land(branch, commit);
            if (after === null) {
                return { status: "updated", branch: { repoId: branch.repoId, commit, tree: treeSha, uses: parseUses(text), usesText: text, media }, unavailable: missing };
            }
            branch = after;
        }
        return { status: "moving", branch, unavailable: [] };
    }

    /**
     * Move the branch from the commit `branch` was read at to `commit`;
     * null when it moved, else the branch as it is now (another device
     * moved it first). GitHub refuses a lost race with a generic error,
     * so a refusal reads the branch again: at `commit`, it landed after
     * all (an answer lost on the way); moved elsewhere, the race was
     * lost; where it was, the refusal was something else, which throws.
     *
     * @param {MediaBranch} branch
     * @param {string} commit
     * @returns {Promise<MediaBranch | null>}
     */
    async #land(branch, commit) {
        const before = branch.commit ?? ZERO_OID;
        /** @type {import("@agex-ts/kvgit/github").GraphqlError[]} */
        let errors = [];
        /** @type {unknown} */
        let failure = null;
        try {
            const res = await this.#client.graphql(
                UPDATE_REFS,
                { repoId: branch.repoId, updates: [{ name: REF, beforeOid: before, afterOid: commit, force: true }] },
                { mutation: true },
            );
            errors = res.errors;
        } catch (e) {
            if (!(e instanceof GithubError) || (e.kind !== "network" && e.kind !== "server")) throw e;
            failure = e;
        }
        if (failure === null && errors.length === 0) return null;
        const now = await this.read();
        if (now.commit === commit) return null;
        if ((now.commit ?? ZERO_OID) !== before) return now;
        throw failure ?? graphqlFailure("update", errors);
    }
}

/**
 * @typedef {{
 *   read(): Promise<MediaBranch>,
 *   readBlob(sha: string): Promise<Uint8Array | null>,
 *   update(edit: (uses: Uses, branch: MediaBranch) => Uses | null | Promise<Uses | null>, opts: { images: (sha256: string) => Promise<Uint8Array | null>, message?: string }): Promise<{ status: UpdateStatus, branch: MediaBranch, unavailable: string[] }>,
 * }} MediaBranchLike a `MediaBranchRemote`, or one kept to sync's rate-limit hold
 */

/**
 * Put up what session `name`'s head `head` needs before that head is
 * pushed: the full images it uses (`inUse`) that the branch lacks, and
 * its entry naming them, so a reference that reaches the repo always has
 * its image there.
 *
 * The entry is replaced only when its head is `head` or one of its
 * ancestors here (this device has it). Otherwise it is another device's
 * head of the session, not pulled here (they diverged), and the entry
 * keeps the images of both, under `head`: a push of `head` that then
 * loses its race never takes from the repo what the other head needs,
 * and a later push of a head that has both (keep mine writes on top of
 * the synced one) replaces it. Nothing is written when the entry is
 * for `head` already, or when `head` uses no images and the session
 * has no entry; `inUse` isn't asked in the first case.
 *
 * An image `head` uses that neither this device nor the branch has is
 * `unavailable`: no device can put it up any more (another device with a
 * shorter horizon let it go from the branch, and this one never read
 * it), so the push doesn't wait for it, and readers keep its thumbnail,
 * as for any image past the horizon.
 *
 * @param {MediaBranchLike} media
 * @param {{
 *   kv: import("@agex-ts/kvgit").KVStore,
 *   name: string,
 *   head: string,
 *   inUse: (head: string) => Promise<ReadonlySet<string>>,
 *   images: (sha256: string) => Promise<Uint8Array | null>,
 * }} opts `images`: an image's bytes, from the store's media store
 * @returns {Promise<{ status: UpdateStatus, unavailable: string[] }>}
 */
export async function putSessionMedia(media, { kv, name, head, inUse, images }) {
    /** @type {ReadonlySet<string> | null} */
    let used = null;
    const out = await media.update(
        async (uses) => {
            const entry = uses.sessions[name];
            if (entry?.head === head) return null;
            used ??= await inUse(head);
            if (used.size === 0 && entry === undefined) return null;
            if (entry === undefined || (await isAncestor(kv, entry.head, head))) {
                if (used.size === 0) delete uses.sessions[name];
                else uses.sessions[name] = { head, media: [...used] };
            } else {
                uses.sessions[name] = { head, media: [...new Set([...entry.media, ...used])] };
            }
            return uses;
        },
        { images, message: `Images for ${name}` },
    );
    return { status: out.status, unavailable: out.unavailable };
}

/**
 * Take sessions deleted for good (emptied from the trash) off the
 * branch, and the images only they named: each by the head it was
 * deleted at. An entry for another head stays: the session was pushed
 * again since (another device synced its copy again), and that push
 * needs its images.
 *
 * @param {MediaBranchLike} media
 * @param {ReadonlyMap<string, string>} deleted each session's head when deleted, by name
 * @returns {Promise<UpdateStatus>}
 */
export async function dropSessionMedia(media, deleted) {
    const out = await media.update(
        (uses) => {
            const named = [...deleted].filter(([name, head]) => uses.sessions[name]?.head === head);
            if (named.length === 0) return null;
            for (const [name] of named) delete uses.sessions[name];
            return uses;
        },
        { images: async () => null, message: "Let go of deleted sessions' images" },
    );
    return out.status;
}

/**
 * @typedef {import("@agex-ts/kvgit").SyncOutcome & { media: UpdateStatus | null, unavailable: string[] }} SessionOutcome
 *   `media`: what putting up the images did, null when there was nothing
 *   to push (or no media branch); `moving` means the head wasn't pushed.
 *   `unavailable`: images the head uses that no device can put up any
 *   more (`putSessionMedia`)
 */

/** How many times the images step follows a head that moved under it
 *  (another tab's turn) before the push goes. */
const HEAD_TRIES = 3;

/**
 * Sync session `name` with the repo, images first: a pull, then, with
 * something to push, its head's images and entry on the media branch
 * (`putSessionMedia`), then the push. Without `media`, as kvgit's
 * `syncBranch`. Images that can't go up stop the push: a failure throws
 * (a rate limit's included), and a branch that kept moving answers
 * `media: "moving"` without pushing, for a later sync.
 *
 * Only the pull needs the session to itself: it ends by moving the
 * branch here, and the caller takes in what it brought. `hold` runs it
 * so, with whatever the caller does with the pulled branch, and passes
 * on what it throws (a session busy with a turn, say). The images and
 * the push run after `hold` lets go, while turns may start and commit.
 *
 * kvgit's push reads the head it sends itself, so a turn can commit
 * beside the images and the push. The head is read again after its
 * images went up, and a head that moved has its images put up too; a
 * head that moved after that, which the push then sends, has its
 * images put up right after the push. When those can't go up (the
 * branch kept moving), the answer is `media: "moving"` with the push
 * done: the session owes its images, and a sync with `owed` puts up its
 * head's images though it has nothing to push.
 *
 * @param {{
 *   kv: import("@agex-ts/kvgit").KVStore,
 *   remote: import("@agex-ts/kvgit").Remote,
 *   media: MediaBranchLike | null,
 *   name: string,
 *   head: () => Promise<string | null>,
 *   inUse: (head: string) => Promise<ReadonlySet<string>>,
 *   images: (sha256: string) => Promise<Uint8Array | null>,
 *   owed?: boolean,
 *   hold?: (pull: () => Promise<import("@agex-ts/kvgit").SyncResult>) => Promise<import("@agex-ts/kvgit").SyncResult>,
 * }} opts `head`: the session's head here now; `hold`: runs the pull
 *   with the session to itself (by default, just runs it)
 * @returns {Promise<SessionOutcome>}
 */
export async function syncSession({ kv, remote, media, name, head: headNow, inUse, images, owed = false, hold = (pull) => pull() }) {
    const pull = await hold(() => pullBranch(kv, remote, name));
    if (pull.status === "diverged" || pull.status === "remote-gone") return { status: pull.status, pull, push: null, media: null, unavailable: [] };
    /** @type {UpdateStatus | null} */
    let status = null;
    /** @type {Set<string>} */
    const unavailable = new Set();
    /** Put up `head`'s images; whether they went up. @param {MediaBranchLike} media @param {string} head */
    const put = async (media, head) => {
        const out = await putSessionMedia(media, { kv, name, head, inUse, images });
        for (const sha256 of out.unavailable) unavailable.add(sha256);
        if (out.status === "moving") return false;
        if (status !== "updated") status = out.status;
        return true;
    };
    const moving = (/** @type {import("@agex-ts/kvgit").SyncResult | null} */ push) => ({
        status: push === null || push.status === "up-to-date" ? pull.status : push.status,
        pull,
        push,
        media: /** @type {UpdateStatus} */ ("moving"),
        unavailable: [...unavailable].sort(),
    });
    let head = pull.localHead;
    if (media !== null && head !== null && (head !== pull.remoteHead || owed)) {
        for (let tries = 1; ; tries++) {
            if (!(await put(media, head))) return moving(null);
            const now = await headNow();
            if (now === null || now === head || tries >= HEAD_TRIES) break;
            head = now;
        }
    }
    const push = await pushBranch(kv, remote, name);
    const sent = push.status === "pushed" || push.status === "created";
    if (media !== null && sent && push.localHead !== null && push.localHead !== head) {
        // a head committed after the last look went with the push: its images right after
        if (!(await put(media, push.localHead))) return moving(push);
    }
    return { status: push.status === "up-to-date" ? pull.status : push.status, pull, push, media: status, unavailable: [...unavailable].sort() };
}

/** How long a read of the branch's images is kept, in ms. */
export const LISTING_KEPT = 60_000;
/** How long an image the branch lacks is remembered as missing, in ms. */
export const MISS_KEPT = 5 * 60_000;
/** How long an image the branch couldn't be asked for is left alone, in ms. */
export const FAILURE_KEPT = 30_000;

/**
 * The full images of the store's media store, and of the sync repo's
 * media branch for one not here: a `MediaStore` (world's) whose `get`
 * reads an image this device lacks from the branch, checks it against
 * its SHA-256, and puts it in the media store, so it is read once.
 * Everything else is the media store's own: `has`, `list` and `sweep`
 * are of what is here.
 *
 * The branch's images are listed in one query, kept a minute
 * (`refresh` drops it sooner, when a pull brought heads from
 * elsewhere). An image the branch lacks is remembered for a few
 * minutes, and one it couldn't be asked for (offline, a server error)
 * for a little while, since agex asks again with every request for each
 * image a store lacks. A branch that can't be reached now (sync not
 * connected, a rate limit holding it) isn't asked, and nothing is
 * remembered. A `get` never throws for the branch: what it can't read
 * is null, and the reader keeps the smaller copy.
 */
export class ReadThroughMedia {
    #local;
    #now;
    /** @type {(() => Promise<MediaBranchLike | null>) | null} */
    #source = null;
    /** The last listing of the branch's images. @type {{ branch: MediaBranchLike, at: number, media: Promise<Map<string, string>> } | null} */
    #listing = null;
    /** When each image went missing, and for how long. @type {Map<string, { at: number, kept: number }>} */
    #misses = new Map();
    /** Images being read from the branch. @type {Map<string, Promise<Uint8Array | null>>} */
    #reading = new Map();

    /**
     * @param {{ local: () => Promise<import("@agex-ts/world").MediaStore>, now?: () => number }} opts
     *   `local`: the store's media store; `now`: the clock, in ms
     */
    constructor({ local, now = () => Date.now() }) {
        this.#local = local;
        this.#now = now;
    }

    /**
     * Read the images the media store lacks from the branch `source`
     * gives (null while there is none to read), or from nowhere.
     *
     * @param {(() => Promise<MediaBranchLike | null>) | null} source
     */
    reach(source) {
        this.#source = source;
        this.refresh();
    }

    /** Whether it reads from a branch. */
    get reaching() {
        return this.#source !== null;
    }

    /** Forget the branch's listing and what it lacked: heads from
     *  elsewhere may name images it has now. */
    refresh() {
        this.#listing = null;
        this.#misses.clear();
    }

    /** @param {Uint8Array} bytes */
    async put(bytes) {
        const put = await (await this.#local()).put(bytes);
        this.#misses.delete(put.sha256);
        return put;
    }

    /**
     * The full image by its SHA-256: the media store's, else the
     * branch's (then kept here); null when neither has it, or the branch
     * can't be read now.
     *
     * @param {string} sha256
     * @returns {Promise<Uint8Array | null>}
     */
    async get(sha256) {
        const local = await this.#local();
        const here = await local.get(sha256);
        const source = this.#source;
        if (here !== null || source === null) return here;
        const missed = this.#misses.get(sha256);
        if (missed !== undefined) {
            if (this.#now() - missed.at < missed.kept) return null;
            this.#misses.delete(sha256);
        }
        let reading = this.#reading.get(sha256);
        if (reading === undefined) {
            reading = this.#fetch(sha256, source, local).finally(() => this.#reading.delete(sha256));
            this.#reading.set(sha256, reading);
        }
        return reading;
    }

    /** @param {string} sha256 */
    async has(sha256) {
        return (await this.#local()).has(sha256);
    }

    /** @param {Iterable<string>} sha256s */
    async delete(sha256s) {
        await (await this.#local()).delete(sha256s);
    }

    async *list() {
        yield* (await this.#local()).list();
    }

    /** @param {ReadonlySet<string>} keep @param {{ minAge?: number }} [opts] */
    async sweep(keep, opts) {
        return (await this.#local()).sweep(keep, opts);
    }

    /**
     * Image `sha256` from the branch `source` gives, checked and kept
     * here; null when it can't be.
     *
     * @param {string} sha256
     * @param {() => Promise<MediaBranchLike | null>} source
     * @param {import("@agex-ts/world").MediaStore} local
     */
    async #fetch(sha256, source, local) {
        /** @type {MediaBranchLike | null} */
        let branch;
        try {
            branch = await source();
        } catch {
            // held, or not reachable now: asked again next time
            return null;
        }
        if (branch === null) return null;
        try {
            const blob = (await this.#listed(branch)).get(sha256);
            const bytes = blob === undefined ? null : await branch.readBlob(blob);
            if (bytes === null || (await sha256Hex(bytes)) !== sha256) {
                this.#misses.set(sha256, { at: this.#now(), kept: MISS_KEPT });
                return null;
            }
            await local.put(bytes);
            return bytes;
        } catch {
            this.#misses.set(sha256, { at: this.#now(), kept: FAILURE_KEPT });
            return null;
        }
    }

    /** The branch's images, by SHA-256, to their blobs: listed at most
     *  once a minute. @param {MediaBranchLike} branch */
    #listed(branch) {
        const listing = this.#listing;
        if (listing !== null && listing.branch === branch && this.#now() - listing.at < LISTING_KEPT) return listing.media;
        const media = branch.read().then((read) => read.media);
        const next = { branch, at: this.#now(), media };
        this.#listing = next;
        // one that failed is listed afresh next time
        media.catch(() => {
            if (this.#listing === next) this.#listing = null;
        });
        return media;
    }
}

# Images by reference

Status: phase 1 released (agex-ts v0.6.11: world 0.3.0, agex-ts
0.8.0); phase 2 slices 1-4 and phase 3 slices 1-3 built, off behind
`IMAGES_BY_REFERENCE` (studio stack #275, 2026-11-29); the live run
passed on the scratch repo and the flag goes on in #281. Phase 1 is agex-ts's (world and the agex loop),
phase 2 the studio's, phase 3 the studio's sync.

## Why

A session's run records hold its screenshots inline: each tool result's
`images` carries the image's bytes as base64, so every image a turn
sees is written into the session's history, and stays there for as long
as the history does. A read-only audit of a real sync repo (11
sessions, 720 MiB of packs, on kvgit 0.5) measured what that costs:

| Session | Everything it ever wrote | Images (run records, image and audio files) | At its head |
|---|---|---|---|
| Voxel Drone | 218 MiB | about 206 MiB (95%) | 213 MiB, 206 of it run records |
| Bit of Wind | 172 MiB | about 137 MiB (80%) | 79 MiB, 76 of it run records |
| Ring 3 | 153 MiB | about 121 MiB (79%) | 50 MiB, 1.4 of it run records |

Each run record is written about once, so the weight is the images
themselves, not rewrites. History keeps all of them: the screenshots of
runs a fold or an undo left behind (Ring 3's history holds 84 MiB of
run records, its head 1.4), and workspace images the agent deleted (39
MiB of PNGs in Bit of Wind's history, almost none at its head). They go
wherever the session goes: its sync, every fork, its bundles and gists.

Most of those bytes do nothing. The model stops being sent an image
once a fold covers its message, and only the transcript shows it after
that. The studio already acts on that when it makes a snapshot
(`compactConversation`, in [sessions-and-storage.md](../docs/architecture/sessions-and-storage.md)):
folded images become thumbnails, the rest WebP. This makes it how images
are kept, not something a snapshot does after the fact.

Rollback itself is cheap: the text of a session's history (its code,
notes, conversation) comes to a few MB. Only the full images need a
horizon.

## The shape

### An image part

A tool result's image, in agex's run record (`record.ts`), gains an
optional reference to the full image, and `data` holds a thumbnail when
it has one:

```ts
interface Image {
  readonly kind: 'image'
  readonly data: string        // base64: the image, or its thumbnail when `ref` is set
  readonly mediaType: string   // of `data`
  readonly ref?: {             // the full image, in the media store
    readonly sha256: string
    readonly mediaType: string
    readonly bytes: number
  }
}
```

An added optional field leaves the record's format at 1. A reader that
doesn't know `ref` (an older studio, another tab, Python agex) still
finds an image in `data`, and shows the thumbnail. Records written
before this keep their inline images, and every reader keeps taking
them.

### The media store

World gains a media store, one per `Store`, shared by every session in
it: `store.media`, full images by the SHA-256 of their bytes.

```ts
interface MediaStore {
  put(bytes: Uint8Array): Promise<{ sha256: string; bytes: number }>
  get(sha256: string): Promise<Uint8Array | null>
  has(sha256: string): Promise<boolean>
  delete(sha256s: Iterable<string>): Promise<void>
  list(): AsyncIterable<{ sha256: string; at: number }>
  /** Delete every image not in `keep` that is older than `minAge`
   *  seconds; how many went. */
  sweep(keep: ReadonlySet<string>, opts?: { minAge?: number }): Promise<number>
}
```

It keeps raw keys beside the repo in the same `KVStore`, under a prefix
of its own (`world:media:`), outside every commit. kvgit's sweep
removes only kvgit's own keys, so it never touches them; a checkout, an
undo or a fork doesn't copy them, it only moves references. The same
image is stored once, however many runs, forks and sessions refer to
it. Each image keeps the time it was put, for the sweep's minimum age.

### Writing

The agex loop takes, in `SessionOptions`, a `media` option: the store
(the workspace's `store.media` by default) and a `thumbnail` function
the host supplies, image in, smaller image out. When a tool returns an
image and the session has a thumbnailer, the loop puts the full image,
and the stored part's `data` is the thumbnail and its `ref` the full
image. Without a thumbnailer (a host with no image encoder, Node
without one), images stay inline as now.

`view_image` of a workspace file goes the same way, so an image read
twice is stored once.

### Reading

- **The model.** Just before a request goes to the provider (after
  `prepare` has applied the fold), the loop resolves each reference in
  the request's messages to the full image, cached for the turn. An
  image the store no longer has goes as its thumbnail. A fold's
  summary calls get the thumbnails: a summary is text about earlier
  turns, and it spares reading every image the fold covers. For a model
  without vision, images are left out as now.
- **The transcript.** It shows the thumbnail, and the full image when
  it's opened and the store has it.

### Retention

What is in use, per session (agex's `mediaInUse(ws, { runs })`, since
the record's format is agex's): the references in messages the fold in
force doesn't cover, which the model may still be sent, and those in
the last `runs` runs at the session's head, the rollback horizon.
The studio takes the union over every session's head, delegates'
included, and sweeps the rest (`store.media.sweep(keep, { minAge })`),
the minimum age keeping an image a turn put and hasn't committed yet.

A horizon of runs rather than days: a session left alone for a month
keeps what it had when it comes back.

Past the horizon, an undo or checkout still restores the run, its text
and its thumbnails. A message it brings back from under the fold is
sent to the model with its thumbnail.

### The studio

- The thumbnailer: WebP on a canvas, 480px across at most. The
  `test_app` screenshots, which the studio already compacts as they
  are taken, and `view_image` images go by reference through it.
- The transcript (`ToolStep.svelte`) as above.
- The sweep: run between turns, when no session is busy, and after a
  fold.
- Compact forks ("Fork as it is now"): `compactConversation` writes
  the new form, each image a thumbnail and a reference, its full image
  put in the media store before the fork's commit. A compact fork of an
  old session thereby moves it over (see below).
- Bundles and gists carry the images their head uses (the retention
  rule) beside the pack, and an import puts them in its store: the
  bundle's format goes to 2, which an older studio refuses with a
  message naming the version.

### Sync

The full images travel apart from the sessions, on a branch of the
sync repo, `media/store`, written as plain git (blobs, a tree, a
commit) through kvgit's `GithubClient`, not as a kvgit branch. kvgit's
roster lists only branches with a `kvgit/manifest.json`, and its trash
only `archived/*`, so session sync never sees it: it never shows as a
session to download, and emptying the trash leaves it. Its tree:

```
media/<sha256>   an image's bytes
uses.json        {"format": 1, "sessions": {"<session>": {"head": "<commit>", "media": ["<sha256>", …]}}}
```

`uses.json` says, for each synced session, the full images its head
uses (the retention rule, with the pushing device's horizon) and which
head that was. One file rather than one per session: every update is a
compare-and-swap of the branch's one ref anyway, and a sweep reads it
in one request.

Each update is a commit with no parent, its tree built on the last
one's (`POST git/trees` with `base_tree`), landed by a GraphQL
`updateRefs` from the commit read to the new one (forced, since it
doesn't descend): the same compare-and-swap a session's push uses. A
lost race re-reads the branch and tries again. The git history keeps
no image an update removed.

- **Images first.** A sync pulls a session, and only when it then has
  something to push does it update the branch: it uploads the images
  in use at the head it will push that the branch lacks (one blob
  each), sets the session's `uses.json` entry, and lands that, before
  the session's push. A reference that reaches the repo always has its
  image there. A session whose images can't go up yet (a rate limit, a
  lost race tried too often) waits, as a push does. Nothing is written
  when the head was already recorded, or uses no images.
- **Two devices, one session.** An update replaces a session's entry
  only when the entry's `head` is this push's head or one of its
  ancestors (the device has it, after the pull); otherwise, the other
  device's newer head, it keeps the union of both. A push that then
  loses its race (the session diverged) never takes from the repo what
  the other device's head needs; the next push from a device that has
  both heads (keep mine writes on top of the synced one) replaces it.
- **Sweeping, in every update.** An image no entry names goes in the
  same commit. No minimum age is needed here: an image lands in the
  same commit as the entry naming it. A session in the trash keeps its
  entry, so a restore finds its images; emptying the trash removes the
  entries of the sessions it deleted (and their images, with them).
- **Reading, on demand.** A session's `media` store is read-through:
  an image missing here is looked up on the branch (one GraphQL query
  for the tree, kept a minute), read by its blob (`getBlobRaw`),
  checked against its SHA-256 and put in the local media store; a miss
  is remembered for a few minutes, so a request's images don't each
  ask again. The model, the transcript and a bundle's export all read
  through it.

Until this lands, the studio keeps writing images inline (phase 2's
last slice turns it on), so a session synced to another device never
holds a reference that device can't fetch. An older studio on another
device reads a reference's thumbnail, and writes inline.

## Old sessions

Every reader keeps taking inline images, so an old session works as it
is. What moving it over can buy:

| | What shrinks | What it costs |
|---|---|---|
| Leave it | Nothing; its new turns are small | Nothing |
| Convert its head (one commit) | What's made from it from then on: forks, bundles, gists | Its history still holds the inline images, so local and synced size stay |
| **Compact-fork it**: a snapshot in the new form as a new session, the old one deleted once the fork looks right | Everything; Voxel Drone's 202 MiB of packs becomes a few MiB of session, plus the images in use | Undo before the snapshot, once the old one is deleted |
| Rewrite all its history | Everything, and undo survives | Every commit's hash changes: a new session, delegates' and tags' commits, every device; much work for an undo rarely reached |

An old session moves over by the compact fork the studio already has,
"Fork as it is now", writing the new form: the fork is the session
from then on, and the old one is deleted once the fork looks right. No
history is rewritten, and nothing is compacted in place: that would
drop the undo history at a click, and show every other device a
history that diverged from the one it holds.

## Phases

### Phase 1: agex-ts

One release of world and agex-ts (minor bumps).

1. **World's media store.** `store.media` (put, get, has, delete,
   list), its keys outside the repo's, and `sweep(keep, { minAge })`.
   Tests: sessions share it; kvgit's GC and a session's deletion leave
   it alone; a sweep removes what `keep` lacks, past the minimum age.
2. **agex writes and reads by reference.** The image part's `ref`
   (parsed and kept); `SessionOptions.media` with the thumbnailer;
   tool images put by reference; references resolved before each
   request, thumbnails for what the store lacks.
3. **What's in use.** `mediaInUse(ws, { runs })`.

Check: a scripted session whose tools return images stores thumbnails
in its runs and the full images in the media store; the model is sent
full images for messages no fold covers; after a fold and the horizon,
a sweep removes the old full images and the transcript data is the
thumbnails; an undo past the horizon restores the run.

### Phase 2: the studio

Built with images still inline, then turned on.

1. The thumbnailer, and the transcript's full image on demand.
2. The sweep and its horizon (a setting, 20 runs by default).
3. Compact forks in the new form.
4. Bundles and gists with their images (bundle format 2), and those
   made "as it is now" in the new form.
5. Turned on, once phase 3 has landed (phase 3's last slice).

### Phase 3: sync

All the studio's (`media-sync.js`), on kvgit's `GithubClient` as it is:
no kvgit change. Tested on kvgit's fake GitHub, then live on a scratch
sync repo.

1. **The branch.** Read it (its commit, tree, `uses.json` and media
   entries, in one query) and update it (blobs, a tree on the last
   one's, a parentless commit, `updateRefs`; a lost race re-read and
   retried), each update sweeping the images no entry names.
2. **Images first.** `Sync.syncNow`: pull, then, with something to
   push, the session's images and entry (the ancestry rule), then the
   push; held on a rate limit; nothing written for a head already
   recorded. Emptying the trash removes the deleted sessions' entries.
3. **Reading on demand.** The read-through media store, for sessions'
   requests, the transcript and bundles, with its miss cache.
4. **Turned on** (phase 2's slice 5): `IMAGES_BY_REFERENCE` on, after a
   live run on a scratch repo across two browsers: a screenshot taken
   on one, opened full and sent full to the model on the other; a fold
   and the horizon sweeping it from the branch. In detail below.

### Slice 4: the live run, then on

One branch on top of slice 3: the flag on, the few dev-hook calls the
run needs, and the tests and docs that said "off". The live run is made
from that branch, so it checks what ships; the PR follows once it
passes.

**The branch.**

- `IMAGES_BY_REFERENCE = true`. The settings' Images section (the
  horizon) shows; the test that pinned the flag off now pins it on;
  the architecture doc loses its "off until" notes.
- Dev-hook calls (`dev-hook.js`, dev builds only), for the run:
  `scriptSeen()`, the images in what the scripted model was last sent
  (each one's SHA-256 and length, never the bytes); `fullImage(sha256)`,
  a full image read through `fullImages` (its SHA-256 and length, or
  null); `media()`, what the local media store holds. The scripted
  model keeps the messages it was sent (`ScriptedProvider.seen`) for
  `scriptSeen`.

**The run.** Two browsers as two devices: two `scripts/drive.mjs`
profiles (`--profile`, each its own IndexedDB and localStorage) on one
port (4175: no app preview is needed, so not 4173), with the scripted
model (no model key), syncing to `ashenfad/agex-sync-test`, the
scratch repo made for live checks. Never the real sync repo.

The token is the person's: once per profile they run, in their own
terminal, the drive command that stores the sync settings in it
(`DRIVE_SYNC_REPO=ashenfad/agex-sync-test DRIVE_SYNC_TOKEN=$(gh auth
token)`, with an empty script and no prompts); the hook's `configure`
merges, so later runs without those variables keep them. The agent
running the checks never handles the token.

Before: the repo holds only `main`; note its size (`gh api
repos/ashenfad/agex-sync-test --jq .size`).

1. **A takes a screenshot.** On A: a new session; a PNG of a few
   hundred KB uploaded (`upload`: a gradient scene, which WebP shrinks;
   noise would stay inline as larger in WebP); a scripted turn calling
   `view_image` on it, then a reply; a sync (`sync.now`). Check:
   - the run record holds a thumbnail with a `ref`, and `media()` the
     full image;
   - on GitHub, `media/store` holds `media/<sha256>` with those bytes
     (`gh api …/git/blobs/<sha>`), and `uses.json` names the session at
     A's head; its commit has no parent;
   - the session's branch holds the thumbnail, not the full image (its
     packs a few KB of image, not hundreds).
2. **B reads it.** On B: `sync.sweep`, `sync.download(<session>)`,
   open it. Check: `media()` lacks the image. Then a scripted
   text-only turn: `scriptSeen()` shows the full image sent (its
   SHA-256 and length), not the thumbnail, and `media()` now holds it,
   read once from the branch by that request. `fullImage(<sha256>)`, as
   the transcript reads it, gives the same image from B's store.
3. **B pushes on.** A text-only turn on B and a sync: `uses.json`'s
   entry moves to B's head (A's head is its ancestor), the image still
   named; no image uploaded again.
4. **The horizon lets it go.** On A: pull B's head, the horizon at 1
   (`configure({ mediaRuns: 1 })`), two text-only turns and a fold
   (`foldNow`), a sync. Check: the entry no longer names the image, and
   `media/store` no longer holds it (a new parentless commit). A
   device without its own copy now opens the smaller copy, and says so.
5. **The trash.** On A: the session deleted everywhere, the trash
   emptied. Check: `uses.json` no longer has its entry.
6. **Afterwards.** The repo's size again (GitHub frees what no ref
   reaches on its own schedule, so it may not have moved yet; again a
   day later, for the record). Then the test branches deleted from
   `agex-sync-test` (`media/store`, sessions, app data), leaving `main`
   as it was found.

What fails stops the run: a fix, its test on the fake GitHub where it
can have one (the real read query's shape is what the fake can't
check), and the run again from the step that failed.

**Then on.** The PR, Codex, merged after the stack below it (#273 to
#280, in order). Once deployed, the studio writes new images by
reference, and the person's real sync repo gets its `media/store`
branch with the first push that has an image. Old sessions stay as
they are until compact-forked ("Fork as it is now") and the old one
deleted, which is what shrinks the sync repo, once GitHub frees it.
Turning the flag off again stops new references; sessions that hold
some keep working, the full images read from this device's media store
and the smaller copies elsewhere.

## Decisions

Proposed defaults; each is a setting or a constant, so any can change:

- **The horizon: 20 runs**, counted at each session's head, not days.
- **Thumbnails: 480px across at most, WebP**, about 15–30 KB against a
  few hundred KB for a screenshot.
- **Full images read on demand**, by the transcript and by requests,
  from the sync repo when not here.
- **One `uses.json`** on the `media/store` branch, each entry with the
  head it was written for, rather than a file per session.
- **Bundles and gists carry the images in use**, not every image the
  history ever held.
- **No history rewrite**; old sessions move over by a compact fork,
  and there is no in-place compaction.

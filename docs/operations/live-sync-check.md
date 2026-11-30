# Live sync check

How to check sync against real GitHub, as two devices, before shipping a
change to what sync writes or reads (`media-sync.js`, the media branch's
format, kvgit's transport). The unit tests run on kvgit's fake GitHub,
which answers only the queries kvgit's own transport sends and can't
check GitHub's real answers; this does. Last run: 2026-11-29, images by
reference, every step passed.

## What it needs

- A private scratch repo with a first commit, made for this:
  `ashenfad/agex-sync-test`. Never the real sync repo: the run writes
  branches and deletes them.
- `gh` signed in, and Playwright's Chromium (`scripts/drive.mjs` runs
  the studio in it, through the dev hook, `dev-hook.js`).
- A port no one else is using. 4175 does: the check needs no app
  preview, so not 4173, and never 5173.

## Two devices

Two `drive.mjs` profiles (`--profile <dir>`), each its own IndexedDB and
localStorage, on the same port: a profile's data belongs to its origin,
port and all. The scripted model (`--scripted <steps.json>`) needs no
model key.

The token is the person's. Once per profile they run, in their own
terminal, from the studio checkout:

```bash
DRIVE_PORT=4175 DRIVE_SYNC_REPO=ashenfad/agex-sync-test DRIVE_SYNC_TOKEN=$(gh auth token) pnpm -s drive --scripted empty.json --profile <dir> --exec "s.sync.state()" --quiet
```

(`empty.json` holds `[]`.) It prints `"connected": true`. The hook's
`configure` merges, so later runs without those variables keep the
token: whoever runs the checks never handles it. The profiles hold the
token, so delete them afterwards.

## Images by reference

**The image.** A PNG of a few hundred KB or more that WebP shrinks: a
gradient with light noise. Noise alone stays inline, its WebP being
larger. A command line can't carry megabytes of base64, so serve it
from the checkout's `public/` (excluded from git) and upload it in the
page:

```js
(async () => { const b = new Uint8Array(await (await fetch("/shot.png")).arrayBuffer()); let t = ""; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000)); return s.upload([{ name: "shot.png", base64: btoa(t) }]); })()
```

**The script.** A turn that views it: a step calling `view_image` with
`{ "path": "/workspace/uploads/shot.png" }`, then a step with a reply.
Text-only turns are one step each; a fold takes one more (its summary).

**The hook calls** (each `--exec`, `s` the hook): `images()` (the
session's record images and their refs), `scriptSeen()` (the images the
scripted model was last sent), `fullImage(sha256)` (read as the
transcript reads it), `media()` (the local media store); `sync.now()`,
`sync.sweep()`, `sync.download(name)`, `sync.deleteEverywhere(name)`,
`sync.emptyTrash()`, `configure({ mediaRuns })`, `foldNow()`. They
give images by SHA-256 and size, never the bytes.

**GitHub, read with `gh`:**

```bash
R=repos/ashenfad/agex-sync-test
gh api $R/branches --jq '.[].name'
C=$(gh api $R/git/ref/heads/media/store --jq .object.sha)
gh api $R/git/commits/$C --jq '{parents: [.parents[].sha], tree: .tree.sha}'
gh api "$R/git/trees/<tree>?recursive=1" --jq '.tree[] | "\(.path) \(.size)"'
gh api $R/git/blobs/<uses.json's sha> --jq .content | base64 -d
```

The steps, and what each should show:

1. **A takes a screenshot.** On A: upload, the `view_image` turn,
   `rename`, `sync.now()`. `images()` shows a thumbnail with a `ref`,
   `media()` the full image. On GitHub, `media/store` is one commit with
   no parent, holding `media/<sha256>` at the image's size and a
   `uses.json` naming the session at A's head; the session's packs
   hold the thumbnail, not the image (an uploaded file is in the
   session's history, as `kvgit/values/…`, whatever this does).
2. **B reads it.** On B: `sync.sweep()`, `sync.download(name)`,
   `switchTo(name)`. `media()` is empty. A text-only turn:
   `scriptSeen()` shows the full image sent (its SHA-256 and size, not
   the thumbnail's), and `media()` holds it after.
3. **B pushes on.** `sync.now()` on B: a new parentless commit, the
   entry at B's head, the image's blob unchanged.
4. **The horizon lets it go.** On A: `sync.sweep()` (A takes B's head),
   `configure({ mediaRuns: 1 })`, two text-only turns, `foldNow()`,
   `sync.now()`. The entry and the image are gone from `media/store`.
5. **The trash.** On A: the `view_image` turn again and `sync.now()`
   (the image goes back up with the entry), then
   `sync.deleteEverywhere(name)` and `sync.emptyTrash()`, and a wait of
   a few seconds (the media branch's part runs in the background). The
   session's branch, its entry and the image are gone.

What fails stops the run: fix it, test the fix on the fake GitHub where
it can be, and run again from the step that failed.

## Afterwards

Delete the test branches (`gh api -X DELETE $R/git/refs/heads/<branch>`)
so the repo holds only `main`, as found; delete the profiles; take the
image out of `public/`. GitHub's reported repo size lags far behind and
says nothing about the run.

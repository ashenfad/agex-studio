# Sessions and storage

Where a session's state lives, how it rewinds and forks, and how it
leaves the browser: bundles, sync, and gists. The code is
`store.js`, `studio.svelte.js` (`Studio`), `session.svelte.js`
(`ChatSession`), `snapshot.js`, `distribution.svelte.js` (bundles and
gists), `bundle.js`, `sync.svelte.js`, `sync-connect.js`, `app-data.js`
and `gist.js`.

## The store

One world `Store` over one IndexedDB database, `agex-studio`
(`openStore()`): a kvgit v4 repository, values CBOR-encoded. A
**session is a branch**, named by its id. The studio, or the Hub, gives a
new one two words, `sleepy-otter` (`newName` in `store.js`), or three when
the pairs run short. Older ones are `s-<time>-<random>`, and keep that. A
name is claimed under `studio/named/`, outside every session, and never
given twice: a deleted session's may still be in another's notes, tags or
library records. A dotted name (`<session>.<name>`) is a
delegate's, a task's or a ws-git stash's, and the session list leaves
those out. Everything a session holds is in its commits: its files
(`__file__…`, `__meta__…`), the conversation and folds the world and
agex-ts record, the cache, ws-git's state, and the studio's plane.

Device-level things live in `localStorage`, never in a session: the
settings (`agex-studio-settings`, keys included), the session last
looked at (`agex-studio-current`), the apps' data
(`agex-app:ts:<session>:<key>`), and small markers (when an app last
wrote, gist update checks, the end of a rate limit's wait).

## The studio's plane

`ws.plane("studio")` keys, committed with the session, so they rewind
with a checkout, come along on a fork and sync:

| key | holds |
|---|---|
| `meta` | `{title, createdAt, updatedAt, named?, titledAt?}`; the title comes from the first prompt, then the model's (`titles.js`: after the first exchange and every 5 of the person's turns, `titledAt` the count it was written at), until a rename sets `named` |
| `turns/<runId>` | `{before, at}`: the head a turn started from (its undo point, and where the run before it ended) and when |
| `source` | where an imported session came from: `{head}` of its bundle, and `gist` when opened from a link |
| `published`, `publishedApp` | the gists it, and its app alone, were last published to: `{owner, id, slug, revision, shape, session, at}` |

A fork drops `source` and both of those (`settleFork` in `store.js`: a
fork is neither the import nor what was published).

## Undo and redo

`undo(runId)` checks out the turn's `before`. A world checkout is a
**forward** commit restoring that commit's keys, so history only
grows: the turns undone stay in the history, and `redo()` checks out
the head the undo left. Undoing also unsays the turns it takes away,
the delegates they asked included, and gives back the answers they
had read (see [agent-loop.md](agent-loop.md)); redo takes those
answers back but doesn't say the delegates again. A checkout restores the plane
too, so an undo past an import's first turn undoes its `source`.

## Forks

The session list's fork actions:

- **With history** (`full`) uses `ws.fork` to branch at the head and
  rebind the conversation to the child.
- **Files only** (`fresh`) keeps the files and starts a fresh conversation.
- **Current state** (`compact`) makes a snapshot of the head without its
  history (`snapshotBranch`), adopted as a new session. Much smaller;
  its earlier turns can't be undone.

The app's data is copied to a fork (`copyAppStorage`). User-created
forks also take a separate copy of the app's database (`agex.db`).
The internal fork used to keep a session's work during sync conflict
resolution continues to share the database (`forkSharing` in
`studio.svelte.js`). See [app-preview.md](app-preview.md).

### Snapshots

`snapshotBranch(store, at, branch)` makes a branch from the root whose
one commit holds what `at` holds, less what only makes sense with the
history behind it (`kept`): the cache (`__cache__/`), the agent's own
git (`__ws_git__`), and the undo points (`__plane__/studio/turns/`).

In a long session with screenshots nearly all of a snapshot's bytes
are the screenshots, so it makes the conversation's images small on
the way (`compactConversation`, `image-compact.js`): an image in a message the
fold in force covers, which the model is no longer sent and only the
transcript shows, becomes a thumbnail (at most 480px across, WebP);
every other large image is re-encoded as WebP when that is at most
three quarters of its size. Compact forks, current-state bundles and
gists all go through it. Given a media store, it keeps every image by
reference instead, folded or not: compacted, its full image put in the
store before the snapshot's commit, and a thumbnail with a `ref` in
the record (an image that has a reference already stays as it is). A
compact fork, a current-state bundle and a gist do this while
`IMAGES_BY_REFERENCE` is on: that is how an old session moves over
(compact-fork it, then delete the old one), and a bundle carries the
full images with it (below).

### Images by reference

Images were most of what a session weighed. A screenshot in a run
record is in every commit after it, and goes wherever the session goes:
its sync, every fork, its bundles and gists. An audit of a real sync
repo found them 79–95% of its heaviest sessions' bytes, while the text
of a session's history (its code, notes and conversation) came to a few
MB. The model stops being sent an image once a fold covers its message,
so most of those bytes did nothing: the record now keeps a thumbnail,
and the full image lives outside the history for as long as something
can still use it.

agex can keep a tool's image by reference (`SessionOptions.media`): the
run record holds a thumbnail (`referenceThumbnail`, the same 480px
WebP, for an image past `THUMB_MIN`), with a `ref` to the full image in
the store's media store (`store.media`), outside every session's
history. The model is sent the full image while the store keeps it.
The transcript shows the thumbnail and opens the full image
(`ImageView.svelte`), or says only the smaller copy is left.

Nothing in the history keeps a full image, so the studio sweeps the
media store (`media-sweep.js`): a while after each turn, fold or undo,
once nothing in the page runs. It keeps what agex's `mediaInUse` names
for every session in the store at its head, delegates' included (the
images no fold covers, and those of its last `mediaRuns` turns, 20 by
default), and at the redo point an undo left in a session open here.
Everything else put more than an hour ago goes (the hour covers an
image a turn has put and not committed yet). It reads no session while
nothing is that old, and keeps what it read by commit. The horizon is
counted in turns, not days, so a session left alone for a month keeps
what it had. Past it, an undo or a checkout still restores a run, its
text and its thumbnails; a message it brings back from under the fold
goes to the model as its thumbnail.

It is on (`IMAGES_BY_REFERENCE`, `image-compact.js`), with sync
carrying the full images (below), so a synced session never refers to
an image another device can't fetch. Turned off, sessions keep their
images whole again, and those holding references keep working: the
full images read from this device's media store, the smaller copies
elsewhere.

Sessions from before keep their images inline, and every reader takes
them. One moves over by a compact fork (**Current state**, above),
the old one deleted once the fork looks right: the fork holds its
images by reference, and deleting the old one everywhere (then
emptying the trash) is what frees its weight, here and in the sync
repo. Nothing is compacted in place, and no history is rewritten:
either would drop the undo history at a click, and show every other
device a history that diverged from the one it holds.

`Studio.adopt(branch, meta)` turns a branch made outside the world (a
snapshot, a bundle's commits) into a session: a full fork of it, so
the conversation becomes the new session's own, then the branch is
deleted.

## Bundles

A bundle (`.agex`, `bundle.js`) is a session as one file:

```
agex-bundle 1\n
{"format":1,"title":…,"head":…,"shape":"everything"|"current","commits":…,"exportedAt":…}\n
<a kvgit pack: gzip CBOR of the commits from the root>
```

The pack is the format sync pushes (kvgit's "Pack sync"). `everything`
carries the whole history; `current` is a snapshot. A commit whose
contents have expired goes as its record, in a pack a studio from before
kvgit 0.7 refuses. An old reply's part from one says it's too old to open
(`unlessExpired`). Importing applies
the pack to a dotted scratch branch and adopts it; opening a bundle
whose `head` an earlier import recorded (`source.head`) switches to
that session instead. A bundle never carries the app's data.

A bundle whose head refers to full images in the media store carries
them, as format 2: the header adds `"pack"` (the pack's length) and
`"media"` (each image's `sha256` and `bytes`), and their bytes follow
the pack in that order. It carries what the head still needs
(`bundleMedia`: agex's `mediaInUse`, with the `mediaRuns` horizon) and
the store still has. Importing checks each image against its SHA-256
and puts it in the media store before the commits land. With none to
carry a bundle is format 1, which every studio opens; format 2 keeps
the first line, so a studio from before it refuses the bundle naming
its format. A gist holds the bundle, so it carries them too.

## Connected Studio

A page connected to a Hub keeps copies of a Hub's sessions in an IndexedDB
database of its own, named for the Hub's ID. A copy is the session's
current state, without its history, and is never edited, pushed or
swept by local Studio's GitHub sync. The chat and the files are read
from it, and what the person does goes to the Hub. See
[hub.md](hub.md#replicas) for how a copy is made and checked.

## Sync

With a repo and a token in the settings, sessions sync through a
private GitHub repo of the person's own (`sync.svelte.js`), each a
branch of it, by kvgit's `PackRemote`: each push lands as one git
commit, a small one in a single GraphQL request and a larger one as
git blobs over REST, in parts that each fit a request, so a commit of
any size syncs. Values of 1 MiB or more are stored once per repo,
whichever session holds them, and a fork's first push reuses the packs
its parent already synced. The roster (every branch with its head and
title) is one query. `connectSync` finds the repo a token can write to
(a fine-grained token with Contents read and write); the repo needs a
first commit.

**When.** A session is pushed 4 seconds after it changes here (a turn,
an undo, a rename, files added: `Studio.onChanged`). Every session is
compared with the roster on arrival and when the page comes back into
view, at most every 5 minutes (`sweep`), and synced if it differs. A
sync pulls, then pushes, fast-forward only (`syncSession` in
`media-sync.js`, on kvgit's `pullBranch` and `pushBranch`), one at a
time per browser (a Web Lock), never beside the session's turn or
fold: a sync that finds one waits to be scheduled again at its end,
and a turn asked for during a sync waits for it (the session's gate,
`gate.js`). A session open here takes in what was pulled
(`adoptPulled`: what is pending commits onto it, else it refreshes).
A new session that has never been used stays local; dotted branches
don't sync. A rate limit that names its wait (`retryAfterMs`) holds
every sync, in every tab, until it's over (`RateHold` in
`sync-connect.js`, the deadline kept in localStorage), since GitHub
asks a limited client to send nothing more. Every call on the remote is
kept to it (`heldRemote`), whether a sync, a loop over databases, or
the person's delete or restore: one tried meanwhile fails at once,
naming what's left, and a sweep runs at the end.

**Which repo.** What a session last shared with a repo (its sync
head) is kept per repo, so changing the sync repo in the settings
neither takes a session as lost there nor pushes it twice on coming
back to the first. Heads a studio kept before that, under no repo,
were the repo connected then's: they go when another is connected
(`adoptRepo`), and the first sync with the same repo takes them up.

**Two devices.** When both moved, the session is `diverged` and the
person picks:

- **Use the synced version**: this device's version is kept as a
  session of its own ("… (this device)"), and the session moves to the
  synced head.
- **Keep this device's**: the synced head is merged in, this side
  taking every key either changed, and this device's commit is checked
  out on top, so the push is a fast-forward and the other device's work
  stays in the history.

**Elsewhere.** The repo's other sessions show as cloud sessions to
download. Delete asks **This device only** (it stays in the repo) or
**All devices** (into the repo's trash, `archived/<session>`, restorable
until emptied). A session archived on another device and unchanged
here (its app data too) is removed here on the next sweep; changed
here, it is marked `remote-gone`: sync it again, or delete it here.

**App data.** An app's storage syncs on its own branch,
`appdata/<session>` (`app-data.js`: one value, the bag and when it was
written), never in the session's history. It is committed about 10
seconds after the app writes, and with each session sync; the sweep
syncs it when its head differs. Two devices' writes settle on the
later (`at`). It is archived, restored and deleted with its session,
and never listed as a session.

**Full images.** The full images of images kept by reference travel on
a branch of their own, `media/store` (`media-sync.js`), written as plain
git through kvgit's `GithubClient`: `media/<sha256>` for each image, and
one `uses.json` naming, for each synced session, the head it was
written for and the images that head uses. kvgit's roster lists only
branches with a manifest, so it never shows as a session. Each update
is one commit with no parent, its tree built on the last one's, landed
by a forced `updateRefs` from the commit read: a lost race reads the
branch again and tries again, up to 5 times. Every update lets go of
the images no entry names, and the branch's history keeps nothing it
removed.

Images go first. A session's sync pulls, and only when it then has
something to push does it put up the images its head uses that the
branch lacks and set its entry (`putSessionMedia`), before the push, so
a reference never reaches the repo without its image. The entry is
replaced when its head is this push's head or one of its ancestors
here; otherwise (another device's head, the session diverged) it keeps
both heads' images, so a push that loses its race never takes what the
other head needs. Nothing is written for a head already recorded.
kvgit's push reads the head it sends itself, and a turn in another tab
can commit beside the sync, so the head is read again once its images
are up (a moved head's go up too), and a head the push sent that moved
after that has its images put up right after the push; one whose images
then can't go up is owed, and its next sync puts them up though it has
nothing to push. A session whose images can't go up waits: a rate
limit holds it as any sync, and a branch that kept moving tries again
in 15 seconds. A session in the trash keeps its entry, so a restore
finds its images; emptying the trash drops the entries of the sessions
it deleted (`dropSessionMedia`), each only while it is for the head the
session was deleted at, and not while the repo holds the session again
(another device synced its copy again meanwhile).

Full images are read on demand. Sessions' requests (agex's
`SessionOptions.media.store`), delegates', the transcript's open image
and a bundle's export read through `fullImages` (`media-read.js`, a
`ReadThroughMedia`): an image not in the media store is looked up on the
branch, read by its blob, checked against its SHA-256 and put in the
media store, so it's read once. The branch's images are listed in one
query, kept a minute, and listed again after a pull that moved a
session; an image the branch lacks is remembered for 5 minutes, and one
it couldn't be asked for (offline, a server error) for 30 seconds, since
agex asks again with each request for an image its store lacks. While
sync isn't connected, or a rate limit holds it, only what's here is
read. With `IMAGES_BY_REFERENCE` off, the media branch is neither
written nor read.

**Space on GitHub.** An image the media branch lets go is out of reach
from the next commit, since none has a parent, but GitHub frees what
no ref reaches on its own schedule, which it doesn't document, and the
size it reports for a repo lags far behind (0 KB through a live check
that uploaded megabytes). A session's branch never shrinks: each push's
commit has a parent, so every pack it pushed stays reachable until the
branch is deleted. So the repo grows by thumbnails with each turn,
holds the full images some session's head still uses, and gives back
an old session's weight only once that session is deleted for good.

**Limits.**

- Each device keeps its own horizon. One with a shorter horizon can let
  an image go from the branch that one with a longer horizon still
  counts in use and never read: that device's push goes without it
  (no device can put it up any more; the sync warns, `unavailable`),
  and readers keep its thumbnail.
- A device syncing its copy of a session again, at exactly the head it
  was deleted at, while another device empties the trash, can lose that
  session's images: its images step sees the old entry and writes
  nothing, and the drop takes it.
- What a session owes lives in the page; a reload forgets it, and the
  session's next push sets its entry again.
- `mediaInUse` reads every run at a head, so the first push of each
  head of an old session, whose records hold their images inline, reads
  them all.
- kvgit's fake GitHub doesn't answer the media branch's read query, so
  `media-sync.test.js` answers it in GitHub's shape; the live check
  ([live-sync-check.md](../operations/live-sync-check.md)) is what
  checks the real one.

## Gists and links

Publishing (`PublishPage.svelte`, `Distribution.publish`, `gist.js`) puts
a session's bundle (as it is now, with its history, or its app alone)
in a **secret gist** as one file, `<slug>.agex.b64`. Publishing again updates the
same gist (`PATCH`, keeping the file), so its links stay; a gist gone
or not the token's gets a new one. The token is the settings'
publishing token, else the sync token; it needs gist access.

The **app alone** (`appBranch` in `snapshot.js`) is one commit with the
files in `/workspace/app`, and the session's variables they name, which
its page reads (`env`). A name the app puts together as it runs isn't
found, and an older app that reads the cache (`getCacheValue`) goes
without it.
It has a gist of its own (`publishing.js`): a gist's earlier versions stay
readable, so in the session's gist its conversation would be too.

Each publish also tags the commit published in the store,
`published/<slug>/<n>`, with the gist and its revision in the tag's
info; `ws-git tag --store` lists these. Store tags don't sync, so the
list is the publishing device's. A Hub publishes its own sessions, with
its own token (`headless/publish.mjs`, [hub.md](hub.md#a-turn-on-the-hub)).

**Opening.** `/run/?gist=<owner>/<id>/<slug>` follows the gist's
latest revision; `…/<owner>/<id>/<revision>/<slug>` stays on one. The
studio opens without making a blank session, resolves the revision,
reads the raw file at it from gist.githubusercontent.com (no token),
imports it (`source.gist` records where from) and goes back to `/`.
Without a model chosen, a visitor still sees the conversation and the
app. Builds copy the page to `dist/run/index.html` for a static host.

**Updates.** Sessions opened from a link that follows the latest are
checked for a newer revision when the studio opens, each gist at most
every 12 hours; a newer one is offered in the session list. Opening it
imports the new version, and removes the old copy if nothing was done
in it since it was opened.

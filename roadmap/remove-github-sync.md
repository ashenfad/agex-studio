# Removing GitHub sync

Local Studio can sync its sessions between browsers through a private
GitHub repo ([how it works](../docs/architecture/sessions-and-storage.md#sync)).
A Hub now does that job better: it holds the sessions, and each device
keeps a copy. **Treat GitHub sync as on its way out. Nothing new should be
designed around it.**

Nobody depends on it. Its one user has already moved to a Hub, so it can go
without a migration or a notice.

## What goes

- Syncing sessions, app storage, app databases and full images
  (`sync.svelte.js`, `media-sync.js`, `db-sync.js`, `sync-state.js`,
  `sync-recent.js`).
- Its settings, its marks in the session list, the choice of a side when
  two devices diverged, and the trash in the sync repo.
- The [live check](../docs/operations/live-sync-check.md), the docs and the
  privacy notes about it.

Local Studio stays, for one browser. Its sessions live in that browser's
storage.

## What stays

These use GitHub for other things:

- **Publishing** to a gist.
- **Pairing with a Hub,** which finds the peer through a private repo.
- **A Hub's own backup,** still planned ([hub.md](hub.md#backup)). Only the
  Hub would write it.

## Order

1. **Free the parts that others borrow.**
   - Hub replicas use `dbLog`, `epochOf` and `takenAt` from `db-sync.js`.
   - Pairing chooses its repo with `connectSync` and `preferredRepo` from
     `sync-connect.js`, and offers to reuse the sync token.
   - Publishing falls back to the sync token when it has none of its own.
     Ask for a publishing token instead.
2. **Remove sync,** with its settings, tests and docs. Leave the sync repo
   itself alone: it is the person's.

Sessions can go on keeping a thumbnail and holding the full image apart, in
the browser's own store. A full image that only the sync repo has is then
out of reach, and the chat shows its thumbnail.

*Done when* nothing in Studio reads or writes a sync repo, and pairing,
Hub replicas and publishing work as before.

## To decide

**What the app database keeps.** Its log also serves checkpoints and Hub
replicas, but parts of it, such as `dbs/registry` and epochs, were shaped by
syncing two equal devices. See [app-db.md](app-db.md). This can follow the
removal.

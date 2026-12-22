# App databases on a Hub

What a device sees of these is in
[hub.md](../../docs/architecture/hub.md#apps).

Create one `HubDatabases` per open Hub store. Close it before releasing
the store. The existing Studio registry maps a session to its database
ID. Each database uses a private Node directory under `databases/<id>`
and a kvsql log in the Hub's kvgit repository.

- `await apps.database(session)` opens the trusted local client.
- Give a session's code `db: apps.dbHost(session)`. The agent can query,
  transact, list tables and take or inspect checkpoints. Restoring a
  checkpoint needs an owner approval path and stays unavailable here.
- `await apps.serve(port, { session, hubId, databaseId })` binds one
  host-selected grant to a trusted `MessagePort`. It returns the
  disconnect function. Never take a grant from an incoming port message.
- `HubPreviews` serves the app of a session a device has open: its
  database, cache, tasks and model calls.
- `await apps.close()` disconnects clients, drains admitted work and
  closes the databases.

`test.mjs` and `calendar.mjs` are two of the checks `pnpm hub:check`
runs. The first checks database isolation, stale grants and abrupt
process exit. The second opens an installed Calendar offline in a
persistent profile.
It combines phone and Hub edits across Hub restarts and verifies both
from a fresh tablet. Its Playwright relay is only a test transport.

# Headless app databases

Create one `HubDatabases` per open Hub store. Close it before releasing
the store. The existing Studio registry maps a session to its database
ID. Each database uses a private Node directory under `databases/<id>`
and a kvsql log in the Hub's kvgit repository.

- `await apps.database(session)` opens the trusted local client.
- Give a session's code `db: apps.dbHost(session)`. The agent can query,
  transact, list tables and take or inspect checkpoints. Restoring a
  checkpoint needs an owner approval path and stays unavailable here.
- `await apps.serve(port, { session, hubId, databaseId })` binds one
  host-selected grant to a trusted M3 MessagePort. It returns the
  disconnect function. Never take a grant from an incoming port message.
- `await apps.close()` disconnects clients, drains admitted work and
  closes the databases.

With an adjacent built M4 agex-ts checkout, from Studio's root run

```sh
node scripts/with-headless-libs.mjs ../agex-ts --test headless/apps/test.mjs headless/apps/calendar.mjs
```

Install Playwright Chromium or set `CHROME` to its executable. The Node
fixture checks database isolation, stale grants, and abrupt process exit.
The browser fixture opens the M3 Calendar offline in a persistent profile.
It combines phone and Hub edits across Hub restarts and verifies both
from a fresh tablet. Its Playwright relay is only a test transport.

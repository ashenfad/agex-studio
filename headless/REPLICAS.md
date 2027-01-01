# Read Hub conversations offline

How copies are made and checked is in
[hub.md](../docs/architecture/hub.md#replicas). This is how to use them.

The menu above the session list says where the sessions shown run. Choose
**Connect a Hub** there, and later switch between **This browser** and
the Hub. Studio opens at the one used last, with or without a network.
The Hub's list is separate, with downloaded chats and files for one Hub
per browser profile.

## Try it locally

Use [the CLI prerequisites](CLI.md). To test a cold launch, serve the
production build on loopback. The Vite development server can connect
and read downloads while the site is running. It does not install the
offline page.

```sh
pnpm build
pnpm preview --host 127.0.0.1 --port 4173 --strictPort
```

In a private terminal, create a fresh test Hub and start it with the exact
origin above. Use a new directory outside the site checkout. Skip init
when restarting the same installation.

```sh
node headless/cli.mjs init "My desktop" --dir "$HOME/.studio-replica-demo"
node headless/cli.mjs serve --scripted --dir "$HOME/.studio-replica-demo" --origin http://127.0.0.1:4173
```

1. Open [Studio](http://127.0.0.1:4173/). Choose **Connect a Hub** in the
   menu above the sessions, then **Use a Hub on this computer**, and enter the URL and
   token printed by the Hub. Keep the token private. This connection
   needs both on the same computer.
2. Choose **home** under **On Hub**. The list starts closed once this
   device has a session. Several can download at once. Send `demo`, wait for the saved
   response and open **Files** to read `hello.txt`. Downloaded sessions
   follow the Hub while connected.
3. Wait until **Settings** no longer says it's preparing offline access. Close the tab and reopen
   [Studio](http://127.0.0.1:4173/) with the network offline. Read the saved reply and file. Undownloaded sessions remain
   listed and require a connection. You can draft a prompt in the open
   tab. It stays in that tab through a reload if session storage is
   available. Only pressing Send or submitting the composer sends it.
4. Reconnect from **Settings** with the Hub URL and token. A restarted
   Hub prints a new token and may change ports. The saved installation
   ID survives. The Hub can run schedules throughout a Spoke
   disconnection.

## Managing sessions

Sessions are made and changed on the Hub, so these need a connection and
a Hub that offers them (restart one started from an older checkout). So
do adding files, deleting them and changing the session's model.

- **+ New session** makes one on the Hub and opens it here.
- Rename, fork, undo and redo work as in local Studio. An undo is refused
  if the session has moved on since what this page shows. A turn from
  before the Hub kept undo points can't be undone.
- **⋯ → Delete… → This device only** drops the copy. The Hub keeps its
  original, and other devices keep theirs.
- **⋯ → Delete… → All devices** moves the session to the Hub's trash. A
  running turn is stopped first, and its schedules stop. Other devices
  drop their copies the next time they connect, and say so.
- **Trash** restores a session with its app's database, until someone
  empties it. Emptying is for good, on every device. The Hub's record of
  admitted requests still keeps the text of past messages.

A session that is only missing from the Hub, with no record of being
deleted, keeps its copy here. Removing that copy deletes it for good.

## What stays here

The browser retains the roster, including titles, and each downloaded
session's current chat and files. Treat these as private data. Earlier
versions of files stay on the Hub, and later updates bring only what
changed. A copy downloaded by an older Studio, with its full history,
shrinks to this on its next update. Sync follows
the selected Hub directly. The browser cannot push session history.
An update that fails leaves the prior revision readable. Scheduled work
and active turns stay on the Hub. The last sync time refers to the saved
revision. Live progress may be newer.

To switch installations, choose **Settings → Forget Hub**, which removes
every download too. These controls do not revoke
credentials, remove installed apps or erase their pending database edits.
Browser storage can be cleared or evicted. Keep the Hub's own backups.

The loopback token stays in memory. On reload this tab uses a separate
one-use ticket, good for a minute while the same Hub keeps running.
Choose **Settings → Disconnect** to stop it reconnecting and keep
downloads here. In a new tab, after a Hub restart, or if the reload
fails, enter the current URL and token. For paired access, see
[Hub pairing](pairing/README.md).

A session's app opens here too. The app has a copy of its database here,
which syncs with the Hub. Once one app has opened online, they open with
no network too. Libraries they load come from the browser's cache, which
can drop them. A download can't be removed while the Hub lacks the app's
changes here. Forgetting the Hub drops them, and says so first. The
local agent never runs in a downloaded session.

## Verification

`pnpm hub:check` runs the Hub's checks
([Testing](../docs/architecture/hub.md#testing)). Among them,
`studio-check.mjs` drives a session's chat, schedules and settings.
`sessions-check.mjs` has two devices make, undo, fork, delete and restore
sessions on one Hub. `app-check.mjs` uses a session's app, online and
off. `replicas-check.mjs` uses two Hub directories and a persistent
browser profile. It checks cold offline reads, a colliding
session name on a different Hub, a connection cut during a pull, draft
retention and removal.

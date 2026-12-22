# Read Hub conversations offline

Open **Settings → Sync & sharing → Remote Hub**. After pairing,
**Open Hub** leads to the connected Studio page at `/hub/`, as does the
menu above Local Studio's session list. Bookmark that page for offline
use. It looks like Local Studio, and keeps a separate list of downloaded
chats and files for one Hub per browser profile.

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

1. Open [Studio](http://127.0.0.1:4173/). Choose **Settings → Sync & sharing
   → Open Hub view → Use a Hub on this computer** and enter the URL and
   token printed by the Hub. Keep the token private. The current test
   connection requires both processes on the same computer.
2. Choose **home** under **On Hub**. The list starts closed once this
   device has a session. Several can download at once. Send `demo`, wait for the saved
   response and open **Files** to read `hello.txt`. Downloaded sessions
   follow the Hub while connected.
3. Wait for offline preparation to finish. Close the tab and reopen
   [the connected page](http://127.0.0.1:4173/hub/) with the network
   offline. Read the saved reply and file. Undownloaded sessions remain
   listed and require a connection. You can draft a prompt in the open
   tab. It stays in that tab through a reload if session storage is
   available. Only pressing Send or submitting the composer sends it.
4. Reconnect from **Settings → Hub** with the Hub URL and token. A restarted Hub prints a new
   token and may change ports. The saved installation ID survives.
   The Hub can run schedules throughout a Spoke disconnection.

## Managing sessions

Sessions are made and changed on the Hub, so these need a connection and
a Hub that offers them (restart one started from an older checkout).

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

To switch installations, choose **Settings → Hub → Forget
Hub**, which removes every download too. These controls do not revoke
credentials, remove installed apps or erase their pending database edits.
Browser storage can be cleared or evicted. Keep the Hub's own backups.

The loopback token stays in memory. Enter it again on a fresh connection.
For paired access, see [Hub pairing](pairing/README.md). This reader
supports hosted chat, schedule controls, read-only files and the session's
app. The app has a copy of its database here, which syncs with the Hub.
Once one app has opened online, they open with no network too. Libraries
they load come from the browser's cache, which can drop them.
A download can't be removed while the Hub lacks the app's changes here.
Forgetting the Hub drops them, and says so first.
It does not run hosted workspaces in the local agent or install apps
from the session cache. Existing installed apps keep their separate
package and database paths.

## Verification

After building, run `node scripts/check-hub-shell.mjs`,
`node headless/studio-check.mjs`, `node headless/sessions-check.mjs`,
`node headless/app-check.mjs` and
`node headless/replicas-check.mjs`
with a sandbox-capable Chromium (`CHROME` can point to an installed
binary). The second drives a session's chat, schedules and settings
against a scripted Hub. The third has two devices make, undo, fork,
delete and restore sessions on one Hub. The fourth uses a session's app,
online and off. The last uses two real Hub
directories, a scripted model and a persistent browser profile. It
checks cold offline reads, a colliding session name on a different Hub,
a connection cut during a pull, draft retention and removal.

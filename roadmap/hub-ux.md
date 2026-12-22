# One Studio UI for this device and the Hub

Spike, December 2026. Steps 1 to 4 are built, and the rest is a design.
Before them, the connected view at `/hub/` was a second, smaller app. It
lacked things people use every day in Studio, and each one would have
had to be built and polished twice.

**Recommendation.** Use one shell for both. Local Studio and a Hub become
two backends behind the same session interface. The UI differs only
where the Hub does: a session that isn't on this device yet, or a Hub
that can't be reached.

## What was different before step 2

| | This device | Hub |
| --- | --- | --- |
| New, rename, delete | Session list and ⋯ menu | Not in the UI or the protocol |
| Fork, undo | Buttons | In the protocol. The Node Hub doesn't offer them (`headless/runtime.mjs`) and its chat has no undo or hold |
| Sessions not on this device | **Cloud (n)**, collapsed, Download on hover, progress per row | **On Hub**, always open, whole row downloads |
| Files, Schedules | Tabs beside the chat | A toggle that replaces the chat, and a card above it |
| App | Preview tab, fullscreen | None |
| Model | Settings | A button in a bar above the chat |
| Composer | Attachments, drop, queued notes, context meter | Text and queued notes |
| Connection | A mark only when something needs attention | Host menu, Sync now, Disconnect, status, last sync time |

## The seam

Chat already goes through the `Hub` contract. `LocalHub` and `RemoteHub`
both implement it, and `Spoke`, `RunView` and `LiveTurn` are shared.

The rest is closer than it looks. The ten components around the chat
(Workbench, Chat, Composer, FilesPanel, FileModal, SchedulesPanel,
ContextMeter, AppPreview, DelegateStrip, UserBubble) use about 40
members of a session between them. Only three reach into its workspace
(`session.ws`), in ten places: file read, write and delete, the schedule
files, the app's files, and the app's cache.

1. Replace those ten uses with session methods such as `readFile`,
   `writeFile`, `removeFile`, `readApp` and `cacheValue`.
2. Add a `HubSession` with the same members, backed by the downloaded
   copy for reading and `RemoteHub` for actions. Each session says what
   it `can` do. A control that can't work is hidden, or disabled with a
   reason when it is only a matter of being offline.
3. Pass the backend to the shell instead of importing the `studio` and
   `sync` singletons. Thirteen modules import `studio` today.

Keep the two entry points. `/hub/` must not start Local Studio's store
writers, clocks or GitHub sync, and its offline worker stays scoped to
that path. Each composes the shared shell over its own backend.

## How it should behave

**Session list.** *+ New session* on top. Then the sessions on this
device, with the usual dot, date, fork and ⋯. Then **On Hub (n)**,
collapsed, with Download on hover, or always shown on touch. Clicking a
row downloads and opens it. Each row has its own progress, and several
can run at once.

**⋯ menu.** Rename, fork and delete. Delete asks where, as local Studio
does: *This device only*, or *All devices*. The second affects every
device and the app's data, so the Hub keeps deleted sessions in a trash
first. Neither is chosen to start with.

**Workbench.** The same App, Files and Schedules tabs. Pausing all
background work moves to Settings, since it covers every session.

**Settings.** *Model* shows the Hub's choices for this session, and
*Notifications* is local Studio's, since a browser shows them. A new
**Hub** tab holds its name, last sync, *Reconnect*, *Update token*,
*Pause background work* and *Forget Hub*.

**Connection.** Nothing while it works. Offline shows a small mark by
the title, and the composer says the draft is kept. *Sync now* and
*Disconnect* go: refresh is automatic, and closing the tab disconnects.
Removing a device's access stays with *Forget Hub* and the Hub terminal.

**Host menu.** Goes from the session list. A paired browser opens on its
Hub. *Use this browser on its own* stays in Settings, because sessions
made before pairing still live there.

**Pairing.** While waiting, say *Codes match. Now approve this device in
the Hub's terminal.* with the time left. Today it says "Waiting for
approval…" and nothing about where.

## Why the second download seemed stuck

What step 1 fixed, as it was before.

- One `busy` flag covers the whole list. While a session downloads,
  every other row is disabled and nothing shows progress. Confirmed in
  the browser with a copy of a real Hub.
- `ReplicaSync` runs everything through one queue. A download also waits
  behind the ten-second refresh and any updates it is pulling.
- A download carries the session's full history. Preparing it on the
  Hub took from under 0.1 s to 11 s. Usually history adds little, but
  not always:

| Session | Full history | Current state only |
| --- | --- | --- |
| Weather | 212.9 MB, 11.0 s | 3.5 MB, 0.9 s |
| Math | 48.2 MB, 1.6 s | 40.1 MB, 1.3 s |
| People | 30.6 MB, 4.1 s | 20.3 MB, 2.1 s |
| Calendar | 0.5 MB, 0.1 s | 0.5 MB, 0.1 s |

Reading the roster is not the problem, at about 30 ms once warm. These
are Hub-side times on one Mac. Over the test loopback connection
Calendar took 0.4 s and Math 3.1 s in all. Speed over a paired WebRTC
connection was not measured.

### Collapsed downloads

Make every download the current state, with no option to choose. A
device's copy is read-only, and it only ever reads the chat and the
files. Undo, fork and full export run on the Hub, which has the history.

kvgit has no partial history. `applyWire` refuses a commit whose parent
is missing, so a device can't pull real commits on top of a collapsed
copy. Send changes by key instead:

1. The device names the Hub revision it has, if any.
2. The Hub streams the keys that differ at its current revision, or all
   of them for a first download. It reads them from the commit and
   writes nothing to its own store. Leave out what `snapshot.js` does.
3. The device commits them to its own copy and records the Hub revision
   beside it. Publish only a complete update, as now.

If the Hub no longer has the device's revision, it sends everything.
The commit hashes no longer prove that a copy matches the Hub, so send a
digest of every key and its stored size, and check it before publishing.
It doesn't cover the values themselves, which would mean reading the
whole session after each turn. A copy that fails is replaced in full.
Local commits pile up slowly, so the device collapses its own copy every
50 updates. Earlier Spokes keep using `replicaStart` with full history.

With a copy of the test Hub, over loopback, five sessions started
together (Weather, Math, People, Calendar, Ring) were ready in 4.9 s.
Weather took 1.1 s.

A snapshot leaves the cache out, so an app preview that calls
`getCacheValue` asks the Hub.

## App preview

`AppPreview.svelte` takes an `AppHost` (`src/lib/app-host.js`), which
answers what the app calls. `LocalApp` is local Studio's. `HubApp` is a
Hub session's, and builds the page from the copy on the device.

- **Database.** The device keeps a replica, the one an installed app of
  the session would use (`src/lib/hub/session-db.js`). The app reads and
  writes it with or without the Hub, and rows sync both ways. A device can
  open the database of any session it can see. `--share-db` is still what
  lets an app be installed.
- **Tables.** Only the Hub changes them. A device sends such a statement
  there once its own rows are in, then syncs before the app goes on.
  `CREATE … IF NOT EXISTS` of something already there runs on the device, so
  an app that sets up its tables at start opens offline.
- **Model and tasks.** They run on the Hub, on the session's model
  (`headless/apps/agent.mjs`). The Hub asks at the preview before an app
  from elsewhere uses it, and when one calls so often it may be a loop.
  Offline they say so.
- **Preferences.** They stay on the device.
- **Secrets and notifications.** Not available yet, and the app is told so.
- **Refresh.** A new revision, or data another device changed, shows once
  the turn ends.

A session's app calls aren't metered on the Hub.

The page that holds an app comes from the apps origin. Its
`/installed/v1/` page has a service worker, so once a preview has opened
online, later ones open with no network. Where that page is missing,
previews use the origin's root page, which needs the network.

## Files and the context meter

Behind the `edits` and `context` capabilities. With an earlier Hub, or
offline, their controls aren't there.

- **Adding files.** By the button, a drop or a paste, and from the Files
  tab, under `uploads/` by local Studio's rules (`importFiles` in
  `src/lib/ws-paths.js`): one of the same name is replaced. The browser
  sends parts of 1 MB, each once the Hub has the last. The Hub keeps them
  in memory with the connection, and commits them together at the end. So
  a connection that drops leaves no part of a file, and the draft stays.
- **Limits.** 50 MB and 500 files at a time. The Hub holds that in memory
  and every device with the session downloads it. The browser refuses
  more before it reads the files, and the Hub checks again.
- **Deleting a file.** Any the Files tab shows. The Hub refuses `skills/`
  and paths outside the workspace.
- **During a turn** neither works, as in local Studio, whose commits would
  take the change in as the agent's.
- **Context meter.** The Hub measures the next request between turns, and
  a turn's own requests say theirs. It reads against `HUB_FOLD_BUDGET`,
  the size the Hub folds at. With folding off nothing shows. The Hub
  doesn't know how much each model holds, so the meter doesn't say.

## What the agent can't do on the Hub yet

Both agents are put together from one list, `src/lib/abilities.js`. Its
test fails when an ability added to local Studio is neither given to the
Hub nor listed in `HUB_LACKS`. The instructions and skills are shared
too, and the Hub's agent is told what it lacks from that same list.

| | Local Studio | Hub |
| --- | --- | --- |
| Charts, `test_app`, npm packages, instructions | Yes | Yes, since December 2026 |
| `web` (search, reading pages) | With an OpenRouter key | With the Hub's own |
| `media` (images, speech, music) | With an OpenRouter key | With the Hub's own |
| `http`, `curl` | Yes, where a site allows it (CORS) | Yes, any public HTTPS site |
| `pdf` | Yes | Yes |
| `esbuild` (JSX apps) | Yes | Yes |
| `agex.task` in its code | Yes | Yes, but not in a schedule's own command |
| Secrets and variables | `request_secret`, `set_variables` | Yes. Keys stay on the Hub, which sends an app's requests that need one |
| Delegates (`ws-sessions`, `ws-git`) | Yes | Yes. A device shows a delegate's transcript, not its files or app |
| Notes mid-turn, background calls (`ws-ps`) | Yes | Yes |
| Browser | Yes, signed in, from code too | The same, signed out, eight tabs an agent. No handing a tab over |

These aren't on the list, since they aren't tools: restoring a database
checkpoint, `test_app` with `live`, a thinking level, and models that take no images (every model is taken
to see them).

In the chat, a Hub session also lacks folding on request, and an earlier reply's chart once a later one reuses
its name. Voice calls run on Phonic alone, with no site allowed out loud
([how](calls-design.md#calls-about-a-hubs-sessions)). Keys can't be edited, or given to every session at once.

## Steps

Each is useful alone and can land separately.

1. **Downloads (built).** Per-row state, parallel downloads outside the refresh
   queue, collapsed downloads, On Hub collapsed with Download on hover,
   pairing wording. The sync changes carry over to the shared shell.
2. **Shared shell (built).** `Shell`, `SessionPane`, `Chat`, `Workbench`
   and `SessionRow` take any session with the members in
   `src/lib/session-view.js`. `ChatSession` is one this page runs, and
   `HubSession` one a Hub runs, read from the copy here. `App.svelte` and
   `HubStudio.svelte` each compose them, so `/hub/` never starts Local
   Studio's writers. `session.can` hides what the Hub doesn't offer yet.
   The host menu still shows in Local Studio.
3. **Managing sessions (built).** Create, rename, fork, undo, redo, delete
   and trash on the Node Hub (`headless/manage.mjs`), behind the `manage`
   capability. It is negotiated as `models` is, since earlier Spokes
   reject capabilities they don't know. Both lists share `SessionSheet`
   and `TrashSection`. Export and publish stay in local Studio.
4. **App preview (built).** Pages with their database, model and tasks,
   behind the `apps` capability. See above.
5. **Composer parity (built).** Attachments, the context meter and
   deleting files. See above.

Steps 3 and 4 don't depend on each other. Step 2 is the largest and the
riskiest, because it touches Local Studio.

## Open question

Whether a paired browser should open on its Hub by default, as above, or
show both sets of sessions in one list. One list looks simpler but mixes
sessions with different owners, models and offline behaviour, and needs
Local Studio's writers running beside the Hub.

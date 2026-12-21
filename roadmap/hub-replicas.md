# M6a · Read Hub sessions offline in Studio

A browser installation can use **This device** and one connected Hub.
Keep the familiar Cloud list. Fetch the Hub roster and display sessions
available to download under **On Hub**. Only download a session the
person selects. Keep downloaded sessions up to date automatically while
connected, even when another chat is selected. A device can drop a copy
without deleting the Hub session or any installed app data.

## Ownership and storage

- Keep the durable Hub UUID and display name across process restarts.
  The live port identity still scopes its event cursors. A new connection
  uses the existing trusted loopback transport and an explicit token.
  Save no token. Reject an unexpected installation before mixing data.
- Persist the roster and last successful downloads in browser storage,
  isolated from Local Studio and keyed by Hub UUID and session name.
  Expose a read-only, top-level session remote to the trusted UI. Pull
  incremental kvgit history with bounded transport frames. Never expose
  raw Hub storage, arbitrary commits, device grants or credentials.
- Publish only a complete verified revision. An interrupted pull, stale
  reply or quota error must leave the prior revision readable. Reconcile
  heads on reconnect, foreground and committed changes, including changes
  from schedules. Show the last saved copy while offline.
- A disconnected reader can browse saved chats and files. Keep unsent
  text as a draft. Never auto-send on reconnect. Agent operations and
  workspace mutations need a live Hub and its advertised capabilities.
  No local agent, writable fork, schedule clock or GitHub sync for these
  branches. Installed apps and their writable data keep the M3 contract.

## Reviewed slices

Work on `feat/hub-replicas`. Review each change with Codex and require
passing checks before merging it into this branch. Integrate separately
into `main`.

1. Add the resident Hub's roster and scoped pull protocol, including
   restart identity, capability checks and chunked delivery.
2. Implement selective browser storage, incremental pulls, interruption
   safety and read-only views.
3. Make Studio's connected view available on a cold offline launch.
   Cache the UI separately from session data. Leave local routes alone.
4. Bring transcript, live turn controls and file reading into Studio.
   Keep the development Spoke as a transport fixture.
5. Connect the Studio host selector, downloaded and On Hub lists, draft
   handling and automatic refresh. Test the complete path in Chromium.

## Acceptance

Connect to a private scripted Hub without GitHub. Download one of two
sessions, run a turn and read its file. Close the browser. Reopen offline
and see the transcript, file and roster while the Hub completes work.
An interrupted update leaves the last good copy available. Reconnect,
receive the new turn once and retain the unsent draft. Check restart
identity, an unrelated Hub with a colliding session name, removal of a
device copy, and isolation from Local Studio.

Discovery, pairing keys, a network reachability trial and revocation
belong to M6b. Electron belongs to M6c. Migration and backup remain M7.

See the [connected Studio guide](../headless/REPLICAS.md) for the
loopback setup, offline test and limits of the M6a reader.

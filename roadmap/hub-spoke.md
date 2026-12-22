# Studio Hub and Spoke

**Proposal.** Hub and Spoke are working names for two roles in Studio.
[Today's architecture](../docs/architecture/overview.md) describes what
ships. The first change here should leave the website working exactly as
it does now.

A person starts a calendar on agex.studio. Later they move its workspace
to a desktop that can run overnight. From their phone they ask the desktop
agent to add a week view. They close the chat and go offline.
They can still open Calendar and add an appointment. When the devices
meet again, the appointment reaches the desktop and the phone can pick
up the new week view. The desktop runs the turn once.

The phone can also reopen the chat offline and read previously synced
messages. If the desktop finishes the turn and backs it up while the phone
is away, the phone sees the answer when it next reaches the Hub.

## Two roles, three ways to run them

The **Hub** owns the workspace, runs the agent and decides what code can
run unattended. The **Spoke** presents Studio and runs installed apps.
A Spoke can disconnect without interrupting a turn. A resident Hub can run with
no window open.

| What the person opens | Hub | Spoke |
| --- | --- | --- |
| Local Studio at agex.studio | Embedded in the browser, using today's storage | Same page, in-process calls |
| Desktop Studio | Resident process with durable storage | Bundled UI, safe to close |
| Connected Studio on a phone, tablet or laptop | The selected desktop or headless machine | Browser first, native packaging optional |

A headless Hub serves the same protocol as the desktop and needs no
bundled UI. Keep Local Studio as the zero-install entry point. The embedded Hub accepts only
in-process calls by default.

Put the current host above the session list. Switching to **This device**
opens its own sessions. It never resumes a disconnected Hub's turn.
An explicit copy creates a separate workspace with automations disarmed.
List installed apps independently so opening Calendar requires no
connection attempt.

## Where sync happens

**A Spoke syncs a hosted workspace only with its Hub.** The Hub owns the
kvgit repository. A Spoke keeps read-only replicas of selected sessions
and can edit installed app data offline. Each device catches up directly
with the Hub, even when another Spoke has a newer copy.

The owner's private GitHub sync repo can serve two independent purposes.

| Job | Who uses GitHub | When GitHub is unavailable |
| --- | --- | --- |
| Discovery and WebRTC signaling | Hub and connecting Spoke exchange connection details | A new handshake may have to wait. An established connection keeps working. |
| Incremental kvgit backup | Hub writes recovery points. The owner restores to a Hub. | The Hub reports the last successful backup and retries later. Sync continues. |

Configure the repo location on the Hub, for example in `.env`. Reuse
the Hub service account's existing GitHub login. It needs no separate
personal access token (PAT) when that login covers the required operations.
Git fetch and push can use SSH. For API polling and the existing
GitHub pack uploader, use an authenticated `gh` session or equivalent
API credentials. SSH alone cannot authorize those API calls. Confine
this access to the configured repo in trusted Hub code. Keep credentials
out of generated code, signaling records and backups.

For GitHub signaling in a browser, give each Spoke its own fine-grained
PAT scoped to the private repo with Contents read/write access. A Spoke
connecting directly without GitHub needs no GitHub credentials.

Neither job requires the other. A private connection and local exports
can work without GitHub or an agex-operated service. A Spoke never pulls
from backup, uploads pending edits there or uses it to decide which
device runs a turn. If the Hub is asleep, show the last local sync time
and keep pending app edits on the device.

## What crosses the connection

```text
Spoke                                     Hub
commands and live events         <---->   agent, tools, approvals, clock
read-only session replicas       <-----   committed chat and workspace files
app preview, installed revisions  <-----   approved app files and assets
app calls requiring a model      ----->   grants, meter, agent runtime
local agex.db replica            <---->   accepted database history
```

- **One authority for the session.** The Hub serializes turns and handles
  notes, delegates, stop and undo. Two Spokes can observe the same run.
  A second prompt during a turn follows the Hub's existing note or busy
  policy. A disconnected client cannot acquire ownership by timeout.
- **One publisher for app code.** Live preview can follow edits while
  connected. An install pins a runnable revision. Stage the complete
  update and switch only when its assets and database are ready. Keep
  the last working revision available through an interrupted download.
- **Several writers for app data.** Each installation commits locally.
  The Hub accepts compatible edits into the canonical database. Until
  then, show *Saved on this device* and the last successful sync.
  A phone and tablet each need to meet the Hub, never each other.
- **One clock for hosted work.** Only a resident Hub admits hosted
  schedules and app triggers. A Spoke can show status and request a
  change. An offline pause is unconfirmed until the Hub acknowledges it.
  Local OS reminders for a calendar event are a separate facility.

A sleeping laptop misses work. Apply the schedule's lateness policy on
resume. A Hub can act only on records it has received. No other device
takes over. A headless Hub on an always-on machine is the option for
people who need better availability.

## Implementation order

Each step ends with a test. Keep the existing browser and
GitHub sync paths available while the new path is opt-in. The first
three steps can run against browser storage, before choosing a desktop
shell or a hosted networking service.

### 1. Put one local turn behind a Hub interface

Start in `studio.svelte.js` and `session.svelte.js`. Keep selection,
drafts and rendering in Svelte. Wrap the existing `ChatSession` and
`openStore()` behind a small in-process interface. Start with listing
sessions, opening one, reading runs, sending a prompt, observing events
and stopping. Move ownership of a run out of the lifetime of its view.
Leave the existing store layout, profile, tools and model calls in place.

Define requests and replies as serializable values. Return IDs and
snapshots. Keep `Workspace`, provider keys, browser objects and database
handles on their owning side. Put this boundary in Studio above
`@agex-ts/world`. Avoid a network round trip per kvgit read.

**Exit test.** Run a scripted turn through the interface and today's UI.
Compare the stored run, files and undo result. Switch views mid-turn,
return, and verify delegation and [schedule leadership](../docs/architecture/agent-loop.md#schedules)
still work across tabs.

### 2. Reconnect a second view to a running turn

[Milestone plan and verification](hub-reconnect.md)

Run the same interface over a test transport between two browser
contexts with separate storage. Negotiate protocol version, Hub identity
and capabilities. Scope session IDs and cursors to the Hub. Give each
mutating request a stable ID and retain the result of admission on the
Hub. Repeating a request after a lost acknowledgement returns the same
run ID. Never resend an uncertain prompt as a new turn.

Stream ordered events per run. Reattach by run ID and cursor. If the
cursor expired, refresh from the stored run and current activity. Make
**Disconnect** and **Stop** distinct. Extend the interface to files,
fork, undo, approvals and the Schedules panel as each view moves over.

**Exit test.** Drop the connection immediately after admission. Close
the first Spoke, watch the run finish from a second, and reconnect the
first. Assert one model run, one final answer and no duplicated edits.
Test a stale undo request against a newer head.

### 3. Install the calendar and sync it without GitHub

[Milestone plan and verification](hub-apps.md)

Split the [preview bridge](../docs/architecture/app-preview.md) by where
an operation must run. Keep rendering and `agex.db` on the Spoke.
Route `agex.task` and model calls to the Hub with its approvals and
budget. Return an explicit unavailable result offline. Do not substitute
a local model or silently queue a paid call.

Give an installation a Hub ID, app ID, pinned revision and database ID.
A rename or upgrade preserves the database identity. A user fork gets a
new database. Package the page, bootloader and required dependencies,
including assets otherwise fetched at runtime. Preserve the separate
app origin and bridge checks. Test an actual cold launch offline.
Mark apps with live dependencies accordingly. An install should contain
only approved app assets, without the chat, credentials or workspace.

Use [the existing database path](app-db.md) in `db-sync.js` as the
starting point. Separate the database driver from the session sweep in
`sync.svelte.js`. Keep the small `app-storage.js` preference bag separate
from SQLite. Preserve it during migration and define which preferences
stay device-local before enabling each app.

- Implement a transport for kvgit's [Remote](https://github.com/ashenfad/kvgit/blob/main/ts/src/sync/remote.ts)
  over the paired connection. Scope refs and reachable objects to the
  granted database. Support listing, delta fetch, conditional push and
  conditional deletion for epoch cleanup.
- Prototype a dedicated exchange store on the Hub. Stage incoming
  changes separately and serialize acceptance through the Hub's database
  worker with local writes. A successful upload alone cannot mark an
  edit synced. Acknowledge the accepted head after durable application.
  Never advance a live worker's log behind its back.
- Reuse [kvsql](https://github.com/ashenfad/agex-ts/tree/main/packages/kvsql)
  changesets, rebase, checkpoints and epoch handling. A change notice
  prompts a sync. On reconnect compare heads even if no notice arrived.
  Exercise a stale client returning after log compaction.
- On an incompatible schema or conflicting transaction, the Hub wins.
  Save the rejected local state and its base as a recoverable checkpoint
  before replacing it. If that fails, stop and offer export. Show what
  happened and how to recover. Never report success while dropping edits.
  Start with conservative rejection. Automatic semantic migration can wait.

**Exit test.** Install Calendar, close it, cut the network and reopen it.
Add an event on the phone and a different one on the desktop. Reconnect
and verify both events on a tablet that only contacts the Hub. Repeat
with an interrupted acknowledgement, a conflicting edit and an incompatible
schema. Verify the rejected event can be recovered. Run without a GitHub
token.

### 4. Run a headless Hub before adding a desktop window

[Milestone plan and verification](hub-headless.md)

Boot the same Hub without Svelte or a DOM. Start with Node and a
loopback-only test endpoint. Inventory browser dependencies before
promising parity. Replace IndexedDB and OPFS on the Hub with durable
host adapters. Prove that the host SQLite implementation can exchange
the same changesets and restore checkpoints. Keep OPFS on browser
Spokes. Configure models and secrets on the Hub.

Advertise capabilities individually. Preview screenshots, `test_app`,
Chrome tabs and approval dialogs need a browser or a connected UI.
Report unavailable capabilities and hold requests that require human
approval. Never give generated code ambient Node privileges. A worker
thread alone cannot confine untrusted code. Establish the execution
boundary before allowing remote turns outside a controlled test.

**Exit test.** Start without a display, connect a browser, submit work,
close every client and reopen to see the completed result. Restart the
Hub during a different run. Recover its durable status without silently
repeating external effects. Repeat the calendar test against host storage.

### 5. Move the clock to the resident Hub

Today `SessionClock` in `schedules.js` uses Web Locks across tabs for
open chats. Retain that best-effort behavior in embedded Local Studio.
Never start that clock for a connected workspace or installed replica.

On the resident Hub, run committed schedules for all top-level sessions.
Persist claims, holds and history across restarts. Reuse the world's
schedule definitions, occurrence keys and turn admission rules. A command
can finish quietly, leave a note or request a turn. Scheduled delegation
is implicit. Charge delegate starts and automatic turns to one replenishing
session allowance. See the [M5 plan](hub-schedules.md).

Treat published app jobs as a separate milestone. Studio currently has
no published app clock. Follow nontainer's [deployment model](https://github.com/ashenfad/nontainer/blob/main/docs/app-schedule-clock.md)
with a stable installation ID, a pinned active revision and explicit
grants. A source update must not reset claims. Use occurrence IDs for
idempotent external writes. A claim cannot undo an external effect.

**Exit test.** With two Spokes open, then neither, admit a due occurrence
only once. Restart across a deadline and check catch-up, a paused job,
a depleted allowance and an uncertain external write. Confirm no Spoke runs
a second copy.

### 6. Pair devices and package the desktop

#### 6a. Read synchronized sessions offline

Prove replication over the trusted test connection before adding
discovery. Reuse the [session branch model](../docs/architecture/sessions-and-storage.md#sync)
and kvgit's incremental pulls. Give the trusted Studio UI a read-only
remote scoped to the selected sessions. Keep replicas separate from
Local Studio, keyed by the Hub's durable UUID and session ID. Keep host
secrets and device trust outside every reachable commit. An installed
app still receives only its package and granted data.

Support one connected Hub per Studio installation alongside This device.
Save the roster locally. Reuse the Cloud list for sessions available on
the Hub. Pull selected sessions and keep the downloaded copies current.
See the [M6a plan](hub-replicas.md). Compare heads on
reconnect and after change notices. Publish a new local head only after
the pull completes. Live events can show progress before a commit.
Send prompts, file edits and undo requests to the Hub. Never push a
session branch from a Spoke. App database writes still use step 3.

**Exit test.** Sync a chat and its files, close the browser, then reopen
offline. Read both while the Hub finishes another turn. Interrupt the
next pull. Verify the old revision still opens, then reconnect to the
Hub and see the completed turn exactly once. Run without GitHub.

#### 6b. Discover and pair a Hub
See the [M6b implementation plan](hub-pairing.md).

Try a private GitHub repository for signaling first. The Hub publishes
its name and identity and polls for connection requests. A Spoke posts
a short-lived WebRTC offer and polls for the answer only while connecting.
Exchange network candidates and establish a direct data channel. Repeat
the handshake if a network change requires it. Honor API backoff and
expire stale requests. Account for addresses and other metadata retained
in Git history even after deletion.

**Approve each Spoke once on the Hub.** Treat signaling as untrusted.
A GitHub token lets a device discover the Hub and request pairing.
It grants no access to a running Hub.

1. On first connection, Studio generates a key pair for the Spoke.
   Show a short code bound to both pending keys on both devices. The
   owner compares the codes and approves that specific Spoke in the
   Hub's local UI or headless terminal. Until approval, deny all Studio
   operations. No QR scan or manual key exchange is required.
2. Save the Spoke's public key in the Hub's trusted device list and
   pin the Hub's key on the Spoke. Authenticate both ends on every
   connection. Reconnect automatically with the same keys, including
   after a network change. A new installation or replacement key needs
   fresh approval.
3. Revoking a device on the Hub closes its live connections and rejects
   reconnects. Revoking its GitHub token separately stops repository
   access. Neither action erases offline copies.

A paired Spoke acts for the same owner. The Hub still enforces agent
and app grants, approvals and file boundaries. Isolate the Spoke's keys
from generated code, including workers on the same origin.

Measure cold connection time, polling cost and success across Wi-Fi
and cellular with STUN and no relay. Report unreachable peers clearly.
Keep direct HTTPS/WebSocket access over a private network such as
Tailscale as an independent option. Test certificate trust, origin checks
and local network prompts from the hosted site on a phone.

**Exit test.** With a valid GitHub token, verify that an unapproved
phone cannot read a session or start a turn on the Hub. Approve once,
then block GitHub. Run a turn and sync a Calendar edit over the existing
connection. Restore signaling, switch networks and reconnect without
another prompt. Reject a substituted key and a revoked device even if
it can still write to the repository.

#### Provider parity and model selection

Before desktop packaging, [configure models on the Hub and choose per session](hub-providers.md).

#### 6c. Package the desktop

Try Electron as a resident Hub plus a bundled Spoke. Closing the window
leaves the Hub running. Quitting stops it. Keep native filesystem access
behind granted roots and preserve the [Chrome extension](../docs/architecture/browser.md)
in the user's browser. Prototype a Native Messaging bridge separately.
Keep generated pages isolated from privileged IPC. Neither a desktop
shell nor a mobile wrapper is a prerequisite for the web Spoke.

**Exit test.** Pair a phone, start a turn, close the desktop window and
reconnect. Revoke the phone and verify both active and new connections
lose access. Deny an ungranted app, file path and browser operation.

### 7. Move an existing Studio safely

Make conversion explicit per workspace. Leave existing users on today's
[GitHub sync](../docs/architecture/sessions-and-storage.md#sync) until
they choose to move. Keep Local Studio usable without a Hub.

1. Bring the devices up to date and settle conflicts. Identify unsent
   changes on offline devices before retiring their old sync path.
   Quiesce writers and clocks for the final transfer.
2. Copy the history, media and app data to a fresh Hub. An
   [`.agex` bundle](../docs/architecture/sessions-and-storage.md#bundles)
   alone omits app data. Transfer the storage bag and a consistent
   database snapshot with their identity mappings. Preserve outstanding
   holds and occurrence records where possible. Leave schedules paused.
3. Compare session heads, media availability, database contents and a
   known calendar event. Pair the phone, install the app and round-trip
   an edit in the staged copy. Disable the old GitHub writers for that workspace on each
   device before enabling the new authority. Keep the original read-only.
   Activate schedules only after verifying the old clocks are off.
4. Before cutover, rollback means discarding the staged copy and resuming
   the original. After new writes, preserve and reconcile them before
   switching back. Never run both clocks during recovery.

For hosted workspaces, offer automatic incremental kvgit backup alongside
local exports. Only the Hub publishes backups. Reuse pack uploads after
changes and publish a restore point only when its session heads, app
revisions, media and accepted database checkpoints are complete. Keep
previous restore points. Exclude credentials, pairings and signaling
records. Unsent edits on a Spoke are outside the backup.

**One private repo is enough for a single owner.** Keep signaling and
backup on separate refs for organization. Explain at setup that a token
with Contents read/write access can read and change both, including old
history, even before pairing or after Hub revocation. When removing a
lost phone, prompt the owner to revoke its GitHub token too. Offer a
separate backup repo if the owner wants to restrict backup access to
the Hub. Keep local exports on separate storage so the owner can recover
if the repo is damaged.
Document retention, encryption and key recovery before enabling automatic
uploads. Keep gist publishing independent.

**Exit test.** Back up a new turn while the phone is offline. With
GitHub reachable and the Hub off, the phone still shows its last synced
revision. Verify it catches up only from the Hub. Interrupt an upload
and recover the previous restore point on an empty machine without the
original Hub. Open Calendar and inspect history. Re-pair devices before
reconnecting a stale replica. Verify nothing runs until the owner
re-grants capabilities and explicitly activates the replacement.

## What can wait

- **Python and TypeScript together.** A Hub can expose `run_python`
  and `run_ts` against one workspace through a single owner of staging
  and commits. Start with a file written by one kernel and read by the
  other. A Python Hub could implement the same Spoke protocol later.
  Sharing a store directly needs separate conformance work. kvgit's
  common format does not unify [world's keys and CBOR](https://github.com/ashenfad/agex-ts/blob/main/packages/world/src/layout.ts)
  with [monkeyfs metadata](https://github.com/ashenfad/monkeyfs/blob/main/monkeyfs/virtual.py)
  and [nontainer's codecs](https://github.com/ashenfad/nontainer/blob/main/nontainer/store/layout.py).
  Test files, portable cache values, app entry points and preservation of
  unknown records before attempting cross-runtime session continuation.
- **Unattended failover and multiple writable Hubs.** One Hub per hosted
  workspace keeps ownership explicit. A disconnected Spoke can use local
  apps or switch workspaces. It never elects itself.
- **A new mobile shell.** First prove cold offline launch, storage
  persistence and reconnection on real phones. Package a native client
  only for capabilities the web Spoke cannot deliver.

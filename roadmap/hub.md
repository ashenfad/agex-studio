# What a Hub doesn't do yet

A Hub runs a person's sessions on their own computer, and a paired
browser shows them. [docs/architecture/hub.md](../docs/architecture/hub.md)
describes how. This is what is planned or open. Limits on cost are in
[scheduled-delegation.md](scheduled-delegation.md).

## Installed apps

An app could be installed from a session, open from a list with no
connection, and keep its rows until it next reaches the Hub. The parts
exist and are tested: `InstalledApp.svelte`, `installation.js`,
`app-package.js`, `follow.js`, `installed-frame.js` and the catalog in
`app-catalog.js`. **No shipped page reaches them.** Only the check in
`scripts/calendar.mjs` mounts `InstalledApp.svelte`. A paired page does
sync the databases of installed apps (`pairing/databases.js`), and the
Hub offers those named with `--share-db`, but nothing can install one.

To finish it, or to remove it:

- **Say whether it's still wanted.** The app preview of a Hub's session opens
  offline and has its own replica of the same database. What an install
  adds is a pinned revision and a list apart from the sessions.
- **Install and update are explicit.** A preview follows the workspace.
  An install pins a revision that runs. An update is staged whole before
  it replaces the last one, which stays if anything is missing.
- **An install carries only the app**: approved files and assets. No
  workspace, history, model key or grant goes with it.
- **A page to install from, a list to open from,** and a place to see
  sync status, choose **Update** and recover rejected edits.
- **Measure memory on real phones** before large databases. History is
  checked, and a recovery copy made, in memory.

## Moving a Studio to a Hub

Nothing moves a session, or a whole Studio, from a browser to a Hub. It
should be explicit, per workspace, with local Studio still usable alone.

1. Bring the devices up to date and settle conflicts. Find unsent
   changes on offline devices. Stop writers and clocks for the transfer.
2. Copy history, media and app data to a new Hub. An `.agex` bundle
   leaves out app data, so carry the app's stored preferences and a
   consistent copy of its database, with their IDs. Leave schedules
   paused.
3. Compare heads, media and database contents. Keep the original
   read-only. Start schedules only once the old clocks are off.
4. Until the switch, going back means dropping the copy. After new
   writes, reconcile them first. Never run both clocks.

## Moving sessions between Hubs

Later, a person should be able to move sessions easily to a Hub on another
computer. Today the only way is to copy the whole Hub's folder while it's
stopped.

- **Carry everything a session has:** its history, media, app database,
  model choice and schedules. Keys and pairings stay behind.
- **One owner at a time.** The first Hub's copy becomes read-only and its
  schedules stop before the second one starts them.
- **Names can clash,** since each Hub checks only its own. Tags, notes and
  library records use the name, so a session that has to change it needs
  those to keep working. An empty Hub has no such problem.

This is close to [moving a Studio to a Hub](#moving-a-studio-to-a-hub), and
both should share one format.

## Backup

A Hub has no backup of its own beyond copying its folder while it's
stopped. The plan is incremental kvgit backup to a private repository:

- Only the Hub writes backups. A Spoke never reads or writes them.
- A restore point is published once its session heads, media and
  database checkpoints are all there, and earlier ones are kept.
- Credentials, pairings and signaling stay out. Edits a Spoke hasn't
  sent aren't covered.
- Backup and signaling can share one repository on separate refs. A
  device's token can then read and change both, so offer a second
  repository to an owner who wants to keep them apart.
- Settle encryption, key recovery and retention first. Test a restore on
  an empty machine, with nothing running until the owner says so.

## A desktop app

A resident Hub with the page bundled, perhaps in Electron. Closing the
window leaves the Hub running and quitting stops it. Files are reached
only under folders the person grants. The person's own browser would be
reached through the Chrome extension over Native Messaging, tried
separately. Generated pages stay away from privileged IPC.

## Connections

- **Networks with no direct route.** WebRTC has STUN and no relay. Either
  a TURN server or HTTPS over a private network such as Tailscale would
  cover them. The second needs a look at certificates, origin checks and
  local network prompts.
- **Faster pairing.** The Hub could print a link or a QR code to open on
  the device. It needs a careful look at what the link gives away, and a
  new device still needs a GitHub token of its own.
- **Moving a session to the Hub.** A session in this browser stays there.
  The menu switches between the two lists, and nothing takes a session,
  with its app's data, from one to the other. One list of both would mix
  sessions with different owners, models and offline behaviour.

## The Hub's browser

- **More of what a browser does,** in Studio's view of it: choosing a file
  to upload, saving a download, a page's sound.
- **Which sign-ins a session may use.** One profile serves every session,
  held to the sites each was allowed.
- **Closing up the space of a blocked ad.** The ad blocker only stops
  requests. Hiding what's left takes an extension that can change pages.
- **Filters on request (undecided).** The site-filter extension
  ([site-filters.md](site-filters.md)) has an agent that writes a filter
  for a site. A session's agent could ask it for one.

## Isolation

The agent's code runs in a sandboxed, offline browser context. Before a
Hub runs work its owner doesn't trust, that needs limits on memory, CPU
and disk, and a review of the boundary.

## Gaps beside local Studio

- Naming a session by its conversation.
- A thinking level, and models that take no images.
- Folding on request.
- Restoring a database checkpoint, which needs a way for the owner to
  approve it.
- `test_app` with `live`.
- A delegate's files and app on a device.
- An earlier reply's chart once a later one reuses its name.
- Allowing a site by voice
  ([why](calls-design.md#calls-about-a-hubs-sessions)).
- Exporting a session as a file.

## To check by hand

- Pairing from a phone on Wi-Fi and on cellular, and moving between them.
- Opening Studio and an app offline in Safari and Firefox.
- Each model provider and call service with a real account.
- Download speed over a paired connection.

## Can wait

- **Python beside TypeScript.** Both kernels against one workspace, with
  one owner of staging and commits, or a Python Hub with the same
  protocol. kvgit's shared format doesn't make the layouts and codecs of
  agex-ts and nontainer agree, so a shared store needs tests of its own.
- **More than one writable Hub, or failover.** One Hub per session keeps
  ownership plain. A Spoke never elects itself.
- **A native mobile app.** Only for what the page can't do.
- **Work an app starts on its own clock**, with no chat's schedule.

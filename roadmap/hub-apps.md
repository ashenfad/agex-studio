# Milestone 3 · Install Calendar and sync it through a named Hub

[Hub and Spoke roadmap](hub-spoke.md) · [Reconnect](hub-reconnect.md)

Install Calendar from Home on a phone. Close it, go offline and open it
again. Add a dentist appointment. Someone at Home adds a birthday. When
the phone reconnects, a tablet that only talks to Home sees both events.
No GitHub token, open chat, or running agent is required to use Calendar.

## Decisions

- **A Hub is a named repository.** Store its UUID and editable display
  name with its data. A rename or ordinary restart preserves the UUID.
  Pairings and installations use the UUID. Keep the live M2 host ID
  internal to its connection and admission ledger. A replacement runtime
  cannot safely retry an uncertain turn from a previous runtime.
- **Install and upgrade are explicit.** Preview follows the workspace.
  Install pins a runnable revision. Open a local catalog without contacting
  the Hub. Stage a replacement before changing the active revision. Keep
  the working copy if assets or the matching database are unavailable.
- **Identify the app and database separately.** The Hub grants access to
  one app and database. An upgrade or rename preserves their IDs. A user
  fork starts with a separate database. An install receives approved app
  files and assets. No workspace, agent history, model keys or inherited
  grants travel with the package.
- **The Hub owns the schema.** Initialize and migrate on the Hub. Replicas
  can edit rows. A stale app must upgrade to use an incompatible schema.
  Preserve the existing preference bag when installing. Preferences such
  as the selected view stay local. Calendar records live in SQLite.
- **A local commit is useful offline.** Show “Saved on this device” until
  the Hub has durably applied the batch. Only then advance the confirmed
  head and last sync time. Reconcile on reconnect even after missed
  notifications. Never repeat a paid call automatically.
- **Conflicts preserve evidence.** Reject a conflicting batch as a whole.
  Keep its base and local state in a recoverable checkpoint before taking
  the Hub version. If that fails, stop and offer export. Explain the
  outcome and let the person recover their edits. Defer semantic merges.

## Landing order

Each topic targets `feat/hub-apps`. Request Codex review and check CI
on its latest commit. Review the combined milestone before release.
Keep current Local Studio and GitHub sync usable during the rollout.

### M3a · Launch offline

1. Persist Hub identity and expose rename. Test concurrent first use,
   reload and rename without rotating the ID.
2. Add an installation catalog with durable pinned pages, independent
   preferences and conditional upgrades. Test failed and racing updates.
3. Package approved app assets and mark live dependencies. Keep the app
   origin separate and validate each bridge message against its frame.
   Prove cold launch with a closed browser and a fresh offline process.
4. Bind the installed page to a device-local database. Verify an offline
   edit survives another launch. Keep previews on the original path.

### M3b · Accept database edits

5. Scope a kvgit Remote to one database on a trusted connection. Restrict
   ref listing, reachable object reads, conditional pushes and epoch
   cleanup. Test cross-database requests and stale writers.
6. Stage proposals separately from the live worker. Serialize acceptance
   with local writes. Reuse kvsql changesets, checkpoints and epoch
   handling. Recover a lost acknowledgement by comparing durable heads.
7. Exercise independent writes, interrupted acceptance, log compaction,
   conflicting transactions, incompatible schemas and recovery failure.
   A tablet can only read the accepted Hub state.

### M3c · Connect the pieces

8. Route task and model calls through Hub grants and metering. Return an
   explicit unavailable result offline. Keep the local database usable.
9. Connect installation, launch, explicit upgrade, sync status and
   recovery. Test the Calendar scenario above in isolated browser stores.
   Include duplicate delivery, rejected edits and a stale replica.
10. Run type checks, the full suite, production build and browser tests.
    Record browser and storage constraints before promoting the branch.

Use trusted test connections as in M2. Real pairing and discovery,
desktop packaging, durable agent admission after restart and automatic
conflict resolution are outside this milestone.

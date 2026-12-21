# M4 · Headless Hub

Run a turn on a machine with no display. Close every client. Reconnect
and see one answer and the files the turn wrote. Kill the process during
another turn and recover the last safe state without silently repeating
a model call, a browser action or an external write.

Use `feat/hub-headless` in both repositories. Review each change against
the feature branch and check the combined result before integration.
Keep the browser as the default for Local Studio. Defer resident schedules
to M5 and device discovery, pairing and desktop packaging to M6.

[Roadmap](hub-spoke.md) · [Library work](https://github.com/ashenfad/agex-ts/blob/feat/hub-headless/docs/hub-headless.md)

## Landing order

The first four tracks can proceed together. Integrate against the
matching builds of agex-ts, world and kvsql before relying on a new API.

1. **Host.** Start Node without a DOM or Svelte. One private directory
   holds one named Hub, its stable UUID, kvgit SQLite store, app databases
   and operational state. Refuse a second writer. Keep credentials in
   host configuration such as `.env`. A process restart changes the live
   runtime ID. Keep Local Studio's embedded Hub intact.
2. **Recovery.** Persist request ID and arguments before dispatch.
   Link a run checkpoint to its admission before model work. Record
   completed tool rounds and unresolved calls. On startup first look for
   a committed outcome. Otherwise preserve edits and show an interrupted
   run or an uncertain admission. Let the owner inspect, continue or set
   it aside. Never retry a mutation on an ambiguous result.
3. **Chromium.** Use a managed Playwright installation for the desktop
   Hub. Keep ordinary browsing, disposable app tests and code execution
   isolated. Run the existing browser worker through the world factory
   in a separate sandboxed browser. Validate RPC, enforce network policy
   and terminate on cancellation. No ambient Node, profile or secret
   access. Preserve site grants and approvals. Advertise only implemented
   capabilities. If isolation is unavailable, disable execution. Sharing
   personal tabs through the extension remains a separate feature.
4. **Calendar.** Back the Hub's kvsql database with the Node directory.
   Use the existing acceptance, checkpoint and conflict rules. Keep OPFS
   on Spokes. Test a browser edit and host edit across a host restart.
5. **Turn and transport.** Use the same agent and workspace on the host,
   keeping selection and rendering on the Spoke. Connect a browser through
   an authenticated loopback development endpoint. Check the origin.
   Keep working through disconnects and hold operations needing a person.
   Do not expose a remote listener or substitute a local model.
6. **Verification.** Run the library suites and Studio checks. Exercise
   the full loop with a scripted provider, separate host process and
   browser. Verify a lost acknowledgement, process termination before
   and after a tool result, stale checkpoints after a completed turn,
   and refusal to repeat external effects. Verify browser isolation,
   cancellation, unavailable tools and cold reopening of Calendar.

## Scope

Build the software needed for a headless installation first. A visible
browser login window, streaming browser handoff to a phone, extension
bridging and platform installers can follow. No account, relay, GitHub
signaling or backup job is needed to exercise this milestone.

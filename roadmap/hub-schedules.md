# M5 · The resident Hub clock

A schedule committed in a top-level Hub session runs while the Hub is
serving, even if nobody has opened the conversation since startup. Closing
the last Spoke changes nothing. Embedded Local Studio keeps its existing
open-tab clock and device-local permissions. Spokes and installed replicas
never start clocks. Published app jobs are separate work.

## Owner policy

- Creating the schedule authorizes unattended commands and scheduled
  delegation in that trusted session. No enrollment switch or extra
  delegation grant is required. Keep the sandbox and unattended tool
  restrictions. Keep previews free of scheduled delegation.
- A session shares ten starts between automatic agent turns and scheduled
  delegate starts, including quiet work, resumed delegates and manual
  runs of scheduled commands. Regain one start per hour up to ten. A
  new owner message refills the allowance. A process restart may reset
  it in v1. Reconnecting a Spoke must never reset it.
- Reserve before model work. When empty, leave pending notes for later,
  refuse new delegate starts and keep ordinary checks running. This
  bounds unattended starts. A single start can make several model calls.
- Offer a durable Hub-wide emergency pause plus per-schedule pause,
  resume and run now. Check the committed revision and Hub holds at
  admission. The Hub owns these switches outside agent-editable files.
  A file pause remains independent. Do not imply that pausing can undo
  external work or that an offline request was accepted.
- Keep M4's live approval flow and conservative turn recovery. The
  owner can reconnect to answer a pending question. Never retry a
  claimed command on an uncertain outcome. Use the world's lateness
  rules after sleep or restart and preserve history and claims.

## Implementation sequence

Develop on `feat/hub-schedules` in Studio. Review each slice with Codex
and merge into the feature branch after checks pass. Integrate into
`main` separately.

1. Add the shared allowance and a restricted scheduled session runner.
2. Store Hub holds, expose status and validate schedule controls over
   the trusted port. Preserve the existing Local Studio contract.
3. Drive World's scheduler over top-level sessions. Reconcile claims,
   handle manual runs and drain accepted work at shutdown.
4. Send held inbox notes through the Hub's normal turn admission and
   checkpoint path. Wire the clock into the Node runtime and CLI.
5. Show schedule status, allowance and controls in the development Spoke.
6. Exercise the combined behavior from a clean install and document
   operation and limits.

## Acceptance

With two Spokes, then none, dispatch a due occurrence once. Reopen
after a deadline with a paused schedule and verify catch-up and history.
Kill the process around an external effect and ensure no automatic
repeat. Confirm that a quiet delegate and a woken parent contend for
the last start, time replenishes it and a quiet shell check still runs.
Cover stale controls, a global pause across restart, an interrupted
turn, reconnection and existing browser-local behavior.

## Verification

Use [Node 24 and sandboxed Chromium](../headless/CLI.md). The headless
CI job exercises the Hub with a scripted provider. Run these checks
individually to isolate a failure.

```sh
pnpm vitest run headless
node headless/schedule-check.mjs
node headless/schedule-recovery/check.mjs
node headless/recovery-test/check.mjs
node --test headless/cli-check.mjs
node headless/spoke/check.mjs
node headless/integration.mjs
```

For a manual check, send `schedule demo` to a fresh scripted Hub and
disconnect after the job appears. Reconnect after the deadline to check
the saved reply, last outcome and shared allowance. See the
[Spoke guide](../headless/spoke/README.md#schedules) for pause controls.

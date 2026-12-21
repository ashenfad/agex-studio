# Milestone 1 · A local turn through the Hub

[Hub and Spoke roadmap](hub-spoke.md) · [Current session lifecycle](../docs/architecture/agent-loop.md)

Ship the same browser Studio behind an in-process interface. A person
can leave a running chat, come back, see the right answer and undo its
work. A second observer can go away without stopping the first one's
turn. Closing the browser still ends the embedded runtime.

## How to land it

Use `feat/hub-local` as the integration branch for this milestone only.
Start each topic at the integration tip with its prerequisites merged.
Target the topic PRs there. Keep each green on its own, then review the
combined diff in one PR to `main`. The existing PR workflow covers feature
bases. The numbers below describe dependencies, not GitHub issue IDs.

| PR | Depends on | Change and evidence |
| --- | --- | --- |
| 1 · `hub/contract` | — | Define the small JavaScript/JSDoc surface in `src/lib/hub/`. Cover ordinary turns, queued notes, cancellation and errors with serializable examples and tests. No UI imports or changes. |
| 2 · `hub/characterization-tests` | — | Capture today's behavior with a scripted model, real ChatSession and memory store. Exercise observer lifetime and compare live events with committed work. Use existing tests for related cases. Keep the baseline independent of PR 1. |
| 3 · Session reads | 1, 2 | Implement listing, opening and reading runs in `hub/directory.js`. Opening a session leaves selection to the view. Prove that readers get detached data. |
| 4 · Observation | 1, 2 | Adapt `watchTurns()` in `hub/events.js`. Pair a live snapshot with subsequent events so attaching mid-turn misses nothing. Test independent observers, an observer throwing, disposal and successive turns. |
| 5 · Commands | 1, 2 | Adapt `say()` and `cancel()` in `hub/commands.js`. Preserve queued messages, unsent input, attachment recovery and cancellation. Run the scripted cases through this entry point. |
| 6 · LocalHub | 3–5 | Assemble the adapters and give the Hub responsibility for keeping a session open. Separate unsubscribe, stop, session teardown and Hub shutdown. Test a turn with zero observers. |
| 7 · Spoke | 6 | Move session selection, history, live rendering and composer send/stop onto the interface. Confirm active and background sessions keep their own drafts and activity. |
| 8 · Boundary check | 7 | Repeat the same scenarios through asynchronous structured cloning or a MessageChannel. Compare observable results with direct calls. Keep this check in CI. |

Run 1 and 2 in parallel, then 3, 4 and 5 in parallel. Keep the latter
three additive. Coordinate edits to `studio.svelte.js` and
`session.svelte.js` in the integration step. If a prerequisite is missing,
land the smallest shared change before building on it.

## Boundaries worth defending

- Start with `listSessions`, `openSession`, `getRuns`, `watch`, `send`
  and `stop`. Use plain data for requests, results and events. Callbacks
  and unsubscribe functions stay local to the adapter. Keep workspace
  handles, keys and reactive objects private.
- Keep the turn gate, Web Locks, queued notes, delegates, wake policy,
  schedule leadership and the final reload in the existing runtime.
  A prompt can become a note during another turn. Only a confirmed
  pre-admission failure should put the input back in the composer.
- Preserve the persona bridge as a coexisting observer. Today's
  `watchTurns` reports future activity. Record this behavior in the
  baseline before adding the snapshot in PR 4. Unsubscribing must never
  call `ChatSession.close()`, which also closes the clock and delegates.
- Keep selection, drafts and rendering in Svelte. Record remaining
  browser dependencies as they surface. Leave network replay, pairing,
  desktop packaging, headless adapters, database sync and other kernels
  for the [later milestones](hub-spoke.md#implementation-order).

## Before merging to main

Run `pnpm typecheck`, `pnpm vitest run` and `pnpm build`. Include the
existing queued, pending, delegation, persona and two-tab suites. Compare
the scripted outcome across the original, local and cloned paths by
content and ordering, allowing generated IDs and timestamps to vary.

In the browser, switch away while a tool writes a file, return during
streaming, leave again and return after completion. Verify one stored
answer, the file and its undo point. Repeat with stop, a mid-turn note
and a second tab. Check that delegates still finish, scheduled work
runs once and an unsent message retains its attachments. Document any
remaining direct UI access outside this turn path in the final PR.

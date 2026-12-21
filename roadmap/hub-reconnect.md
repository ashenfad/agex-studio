# Milestone 2 · Reconnect a running turn

[Hub and Spoke roadmap](hub-spoke.md) · [Local turn](hub-local.md)

A person sends a prompt, loses the reply to the send and closes the
window. A second window can finish watching. The first can come back and
recover the same admission without another run or another file edit.

## Landing order

Land these PRs on `feat/hub-reconnect`. Review the combined changes
before promoting the milestone. The first five tracks can run in parallel.

| Track | Responsibility |
| --- | --- |
| Protocol | Negotiate a version, Hub identity and capabilities. Check the scope of each message. |
| Admission | Correlate each send with the runtime's run or note ID. Retain mutation outcomes across connections. |
| Replay | Journal ordered observations through disconnects. Catch up by cursor or send a fresh snapshot. |
| Workspace | Inspect files, fork a committed workspace and guard undo against a newer head. |
| Controls | Present approval and schedule state as data. Bind responses to the pending question or schedule revision. |
| Connection | Bind the adapters to a host and a reconnectable Spoke client over an explicitly supplied MessagePort. |
| Browser check | Run the lost-acknowledgement scenario and stale undo across isolated browser contexts in CI. |

## Connection rules

- The caller supplies an already trusted, ordered channel. Only a test
  harness connects independent browsers. The website keeps its embedded
  Hub. Pairing, remote authentication and discovery come later.
- A Hub ID identifies a single live host. Connections may come and go.
  Replacing the host changes its identity. Pin that identity on reconnect
  and refuse to replay an uncertain operation on a different host.
- Keep session names and event cursors scoped to their Hub. The transport
  carries data. The host owns workspaces, locks, credentials and tools.
  Offer only the capabilities granted for that connection.
- Distinguish a transport call ID from a stable mutation ID. Retain the
  latter with its input and outcome on the host. A retry must use the
  same ID and input, including after an acknowledgement is lost. A new
  prompt, even one with identical text, is a separate intent.
- A disconnect releases one connection's subscriptions. Only Stop
  interrupts a named turn. Replay after the last applied cursor. If
  replay is unavailable, refresh history and the current live frame.
- Files, fork, undo, confirmation and schedule actions cross as explicit
  operations. Never copy the host's grants to a new fork or serialize a
  vault entry. A stale undo must leave the newer branch untouched.

## Verification

Run the normal test suite, type checks and build. In Chromium give the
Hub and each Spoke their own storage. Drop the acknowledgement to a
scripted send, close that Spoke, finish the run with a second attached
and reconnect the first. Check the returned run ID, ordered history,
one answer and one file edit. Exercise stale undo against the newer
head. Run without model credentials or GitHub sync.

## Running the check

With dependencies installed, run `pnpm exec playwright install chromium`
once, then `node scripts/reconnect.mjs`. Set `CHROME` to use a local
Chromium executable. The script starts and stops a loopback Vite server.
It relays ordered messages between isolated contexts through Playwright.

The test constructs one `ReconnectHost(studio)` and calls `serve(port)`
per connection. Each `RemoteHub` connects with the expected Hub ID,
opens the session and supplies the existing `Spoke` interface. Reusing a
client resumes active watches. A fresh page reopens the session and reads
its history. Persist the Hub ID, session, request ID and original arguments
before dispatch to recover a mutation after closing the page. The test
driver holds them for the returning page. This milestone keeps the ledger
in memory, so a replacement host must be treated as a different Hub.

The normal website still uses LocalHub. Files, forks, undo, approvals and
schedule controls are available on the test client. Their existing panels
still use the local Studio. No pairing service or network listener ships.

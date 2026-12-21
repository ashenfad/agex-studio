# Development Spoke

Start Vite in the Studio checkout with
`pnpm dev --host 127.0.0.1 --port 5173 --strictPort`.
Configure the local Hub to accept exactly `http://127.0.0.1:5173`.
Use a private Hub directory **outside the Vite checkout**. Only use a
trusted local development server.

Open [the development page](http://127.0.0.1:5173/headless/spoke/).
Enter the Hub's `ws://127.0.0.1:<port>/hub` endpoint and its loopback token,
then connect. The form clears the token immediately. The client stores no
credentials or session data on disk. Reconnect with the token to read the
Hub's saved history and observe any turn still running.

The first session opens on connection. Select another session from the list.
Send a message, watch the live reply and tool results, or stop that turn.
Disconnecting leaves the turn on the Hub. Review the saved history before
repeating an action whose acknowledgement was lost. The page never resends
a request on reconnect.

If a turn requests sites, check the exact domains and the reason. Allow
or deny the listed domains together. A grant covers their subdomains.
Closing this page leaves the question with the Hub. A new connection
can pick up the pending question while the turn is running.

When the latest run was interrupted and the Hub offers recovery, inspect
its tool calls and results. Resume only after checking for external effects.
Abandon ends the interrupted turn and keeps its changes.

## Schedules

On a resident Hub, open **Schedules** to see committed jobs for this
session, their next due times and recent outcomes. The Hub continues
running schedules with every Spoke closed. The Spoke only reads status
and sends your requests.

- Automatic turns and scheduled delegates share the displayed allowance.
  A quiet shell check can still run when the allowance is empty.
- **Pause on Hub** holds a named job. **Resume on Hub** clears that hold.
  A pause in the schedule file stays in effect independently. **Run now**
  requests one manual run, even for a file-paused job. The Hub can
  refuse a request if the definition changed.
- **Pause all background work** applies across all Hub sessions.
  Resuming background work preserves individual holds. A pause cannot
  undo external effects. If disconnected, check the Hub's status after
  reconnecting before repeating any request.

## Scope and verification

This page has no personal browser bridge,
persistent trust, offline cache or automatic retry. The normal Studio entry
point is unchanged.

Run `node headless/spoke/check.mjs` with Playwright Chromium installed, or
set `CHROME` to a sandbox-capable Chromium binary. The check drives the UI
against a real authenticated loopback port with a deterministic session.
It verifies disconnection, reattachment, one send, explicit site approval
and denial, stop, saved history, explicit resume and abandon, schedule
controls, a stale definition and a lost connection.

---
name: scheduling
description: Set, edit, test and troubleshoot reminders and recurring checks with ws-at and ws-cron. Run TypeScript and alert only on a finding.
---

# Scheduling

Start with `ws-cron ls` to see all schedules, including invalid files,
and avoid duplicates. `ws-at -l` lists only one-shots. Delegates and
scheduled commands can list schedules and read logs. Only the main
agent can use these commands to edit or preview schedules.

<!--tab-->
Tell the person to keep this session open in a Studio tab on this
device. Hidden tabs can run late. A recent missed run may catch up
on reopening. `ws-wake` leaves a note for the agent. It can start
a turn, but after reopening, automatic turns wait for the person's
first message. Without Web Locks, schedules cannot run.
<!--/tab-->
<!--hub-->
Schedules run on the Hub, with no device connected, while the Hub is
running. A recent missed run may catch up when it starts again.
`ws-wake` leaves a note for the agent, which can start a turn.
Automatic turns and scheduled delegates share a limited allowance.
<!--/hub-->

## Remind once or every weekday

```sh
ws-at --name review +20m 'ws-wake "Remind the person to review the draft"'
ws-cron add --name standup --tz Europe/Berlin '0 9 * * 1-5' 'ws-wake "Summarize open tasks for standup"'
```

Put options first. Quote the time expression and command separately.
Single quotes defer variables such as `$CRON_DUE` until the run.
<!--tab-->
Check the next time and zone printed (the browser's zone by default).
<!--/tab-->
<!--hub-->
Check the next time and zone printed (the Hub's zone by default).
<!--/hub-->
If held, report the reason. Finished or expired one-shots show as
`done`. The next successful creation with `ws-at` or `ws-cron add`
removes those files.

For a temporary check, look for `--until` in `ws-cron --help`. When
available, add `--until +2h` or `--until 2026-12-24T17:00` to
`ws-cron add`. Confirm the times with `ws-cron next NAME -n 5`.
No automatic run starts at or after the cutoff, even on reopening.
Running commands can finish. Edit `until=` to extend a finished check.
If the option is unavailable, report that limitation. Don't leave
an indefinite check running.

## Change a schedule

Read `cron/NAME.cron` from the workspace root. Edit the time or command
in place, keeping the `#` header and its options intact. For example,
move standup to 09:30 and check the new time and status.

```sh
cat cron/standup.cron
sed -i 's/^0 9 /30 9 /' cron/standup.cron
ws-cron ls
```

## Check quietly

One-shots (even `+20m`) and recurring jobs at least an hour apart
can write files and cache by default. A recurring job with a shortest
interval under an hour is read-only unless you pass `--writes`.

<!--tab-->
For a stock alert, save this as `/workspace/stock.ts`. Replace the
example URL with a browser-accessible API and verify its response.

```ts
const res = await http.fetch("https://shop.example/stock", { as: "json" })
if (!res.ok) throw new Error(`Stock check failed (HTTP ${res.status})`)
const count: number = res.body.available
if (!Number.isInteger(count) || count < 0) throw new Error("Invalid stock count")
const available = count > 0
const previous = await cache.get("stock.available")
if (previous !== available) await cache.set("stock.available", available)
if (available && !previous) console.log(`In stock now (${count} available)`)
```

<!--/tab-->
<!--hub-->
Code on the Hub has no network, so a check works on what the session
has: its files, its cache and its database (`db`). To watch orders, save
this as `/workspace/stock.ts`:

```ts
const { rows } = await db.query('SELECT name FROM items WHERE quantity = 0')
const out = rows.map((row) => row.name).sort().join(', ')
if (out !== (await cache.get('stock.out') ?? '')) {
    await cache.set('stock.out', out)
    if (out) console.log(`Out of stock: ${out}`)
}
```

<!--/hub-->
```sh
ws-cron add --name stock --writes --every 5m 'run-ts stock.ts | ws-wake -'
```

Print just the finding to stdout. Empty input to `ws-wake -` leaves no
<!--tab-->
note. Here the cache prevents repeated alerts until stock runs out
and returns.
<!--/tab-->
<!--hub-->
note. Here the cache prevents repeated alerts for the same items.
<!--/hub-->

## Test and troubleshoot

- Test scripts on copies or synthetic inputs with separate output
  paths and cache keys. Never overwrite a user upload to simulate a
  change. Stub external writes or use a test endpoint.
- `ws-cron run stock` previews the command and discards file changes,
  cache updates and notes. **External calls still happen and may cost
  money.** A real run can save state and deliver notes.
- Synced devices can each run a schedule. For authorized outside
  writes, use `$CRON_FIRE` (`env.CRON_FIRE` in TypeScript) as the service's
  idempotency key when supported.
- Throw or return a nonzero exit code on errors. A failing pipeline
  step fails the run. Failures leave a note unless you set
  `--notify none`. Inspect `ws-cron log stock -n 5 --failed` and pause
  a broken check with `ws-cron pause stock`. Preview the fix before
  `ws-cron resume stock`.
- Remove a recurring check with `ws-cron rm stock` or cancel a one-shot
  with `ws-at -r review`. See `ws-at --help` and `ws-cron --help` for options.

## Ask a delegate during a run

Use a script for fixed rules. When a check needs judgment, let a delegate
decide whether there is something to report.

```sh
ws-cron add --name review @daily 'ws-sessions ask --allow-nothing "Read report.md and flag new anomalies."'
```

Ask the person to open **Schedules**, expand **review** and turn on
<!--tab-->
**Allow scheduled delegation**. This applies on this device to this
<!--/tab-->
<!--hub-->
**Allow scheduled delegation**. This applies on this Hub to this
<!--/hub-->
definition, including **Run now**. A changed definition needs approval
again. Each invocation can spend model credits. A terminal preview with
`ws-cron run` cannot start a delegate.
<!--hub-->
A scheduled command's own code cannot call `agex.task`.
<!--/hub-->

The delegate sees the run's files at the ask. Its edits stay on its own
branch. Uncollected replies join one schedule note. Use `--allow-nothing`
for a quiet check, or `--wait` to read the reply in the pipeline. Omit
`--name` for recurring work. Use `ws-sessions list -a` to include
scheduled delegates when inspecting past work.

When a script needs the answer, add `--wait` and a format. For example,
with a script that reads the record from `stdin` and prints only findings:

```sh
ws-cron add --name triage @daily 'ws-sessions ask --wait --allow-nothing --json "Check report.md" | run-ts triage.ts | ws-wake -'
```

Use `--raw` for just the reply. A quiet check produces no bytes, so
`--raw` works directly with `ws-wake -`. JSON includes a reason even for
`status: "nothing"`. In `triage.ts`, check for empty input, parse the
record and print `text` only for `status: "answered"`. Failures exit
nonzero and fail the pipeline.

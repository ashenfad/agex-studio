---
name: scheduling
description: Set, test and troubleshoot reminders and recurring checks with ws-at and ws-cron. Run TypeScript and alert only on a finding.
---

# Scheduling

Start with `ws-cron ls` to avoid duplicates. Delegates and scheduled
commands can list schedules and read logs. Only the main agent can
use these commands to edit or preview schedules.

Tell the person to keep this session open in a Studio tab on this
device. Hidden tabs can run late. A recent missed run may catch up
on reopening. `ws-wake` leaves a note for the agent. It can start
a turn, but after reopening, automatic turns wait for the person's
first message.

## Remind once or every weekday

```sh
ws-at --name review +20m 'ws-wake "Remind the person to review the draft"'
ws-cron add --name standup --tz Europe/Berlin '0 9 * * 1-5' 'ws-wake "Summarize open tasks for standup"'
```

Put options first. Quote the time expression and command separately.
Single quotes defer variables such as `$CRON_DUE` until the run.
Check the next time and zone printed (the browser's zone by default).
If held, report the reason. Without Web Locks, schedules cannot run.

## Check quietly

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

```sh
ws-cron add --name stock --writes --every 5m 'run-ts stock.ts | ws-wake -'
```

`run-ts` runs the TypeScript file. Print just the finding to stdout.
Empty input to `ws-wake -` leaves no note. Here the cache prevents
repeated alerts until stock runs out and returns. Runs less than an
hour apart have read-only files and cache unless you pass `--writes`.

## Test and troubleshoot

- `ws-cron run stock` previews the command, discarding workspace changes
  and notes. **External effects still happen**, including paid calls.
  Stub writes or use a test endpoint before scheduling or previewing.
- Synced devices can each run a schedule. For authorized outside
  writes, use `$CRON_FIRE` (`env.CRON_FIRE` in TypeScript) as the service's
  idempotency key when supported.
- Throw or return a nonzero exit code on errors. A failing pipeline
  step fails the run. Failures leave a note unless you set
  `--notify none`. Inspect
  `ws-cron log stock -n 5 --failed` and pause a broken check with
  `ws-cron pause stock`. Preview the fix before `ws-cron resume stock`.
- Remove a recurring check with `ws-cron rm stock`. List one-shots with
  `ws-at -l` and cancel one with `ws-at -r review`. See `ws-at --help`
  and `ws-cron --help` for options.

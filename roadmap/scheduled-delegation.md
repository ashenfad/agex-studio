# Budgeting for scheduled delegation

This proposal covers browser-local Studio. On a [resident
Hub](../docs/architecture/agent-loop.md#resident-hub), scheduled delegates
already share the session's replenishing allowance with automatic turns.

In Local Studio, a person can authorize a schedule to use `ws-sessions` on one
device. The schedule has a timeout and each delegate has the ordinary
tool-call limit. A command can still fan out, run frequently and generate
model requests even if every delegate answers quietly. The chat's wake
limit only counts follow-up turns.

## A first limit

Start with a maximum number of delegate starts per occurrence and a
daily allowance across occurrences of that schedule. Show both beside
the grant in Schedules, along with usage and the next reset. Include
**Run now**, resumed delegates and quiet replies. Decide whether to
offer a device-wide ceiling as well.

Reserve a start before opening a model request, including when two tabs
compete. Use the occurrence and child run IDs to avoid charging a retry
of the same admission twice. Store usage outside the workspace so edits,
undo and reload cannot reset it. Revoking and regranting permission or
editing the schedule should keep the day's usage. Document the reset
zone and how renamed or recreated schedules count.

When a limit is exhausted, refuse the ask with a clear exit status and
show the reason on the collapsed schedule row. Avoid repeated model
wakes to report the same limit. Let people raise the allowance or wait
for the reset. A script that does no model work should keep running.

## Measuring cost

Delegate counts are predictable but vary in price. Investigate provider
usage reporting, streaming cancellation, unavailable usage and models
without known prices before promising a spend cap. A broader ceiling
would also need to account for the chat turn a report can wake and
other model entry points such as code-defined tasks.

Verify with concurrent asks at the boundary, failed and cancelled
requests, a sleeping tab, competing tabs, reload, undo, revision changes
and a daily reset during a long run.

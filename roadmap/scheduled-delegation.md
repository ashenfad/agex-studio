# Budgeting for scheduled delegation

Both Local Studio and a Hub limit how many times a session's schedules
can start a delegate: ten, regaining one an hour, and all ten once the
person writes. How each counts them is in
[agent-loop.md](../docs/architecture/agent-loop.md#local-scheduled-delegation).

That bounds how often a model starts, not what it costs. Still open:

- **One occurrence** can spend all ten at once by fanning out. A maximum
  per occurrence would leave some for the session's other schedules.
- **Devices** each keep their own count in Local Studio. Two with the
  same synced session open have ten starts each.
- **Raising or lowering it.** Nobody can, short of writing in the chat.
- **Cost.** Starts are predictable but vary in price. Investigate provider
  usage reporting, streaming cancellation, unavailable usage and models
  without known prices before promising a spend cap. A broader ceiling
  would also need to account for the chat turn a report can wake and
  other model entry points such as code-defined tasks.

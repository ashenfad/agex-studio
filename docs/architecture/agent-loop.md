# The agent loop

A turn, from the composer to the stored run. The loop itself is
agex-ts's (`Agent`, `Session`); this is what the studio gives it and
how it shows what comes back. The code is `ChatSession` in
`session.svelte.js`, `model.js`, `primer.js` and `delegation.svelte.js`.
A Hub has a turn loop of its own, `Chat` in `headless/sessions.mjs`.
[hub.md](hub.md#a-turn-on-the-hub) describes it and lists what differs.

## A turn

`ChatSession.say(prompt)`:

1. Refills the session's wakes (see Delegation) and takes the
   session's gate for the turn (below): a turn running takes the
   message as a note instead.
2. Builds an `Agent` for this turn (`#agent`): the model from the
   settings, the primer, `settings: { thinking, maxTokens: 16000 }`,
   and `compaction: new Policy(foldBudgetOf(settings))` when the fold
   budget isn't 0.
3. Opens an agex-ts `Session` over the workspace (`#session`): the
   session's inbox, its delegation helper, and the studio's tools
   beside the world's. Interactive terminals get `ws-sessions` for
   this call only.
4. Streams the turn (`session.stream(prompt)`), applying each
   `TurnEvent` to `live` (`#apply`), the parts `LiveTurn.svelte`
   shows: text and thinking as their deltas arrive, each tool call
   with its result once it ends, delivered notes, a fold.
5. On `RunStarted`, writes the turn's undo point on the plane
   (`turns/<runId>`: the head it started from, and when) and the
   session's title and times (`meta`), at once, so the turn's own
   commits carry them.
6. When it ends: reads the record again (`reload`), drops the live
   view, notes whether the person saw it end (below), and tells the
   studio the session changed (`onMeta`, which refreshes the list).

A turn that ends while the person isn't looking at its session (it
isn't the one shown, or the page's tab is hidden or its window
unfocused: `looking` in `status.js`) leaves the session `unseen`, and
`attention` too when the turn failed or was interrupted. Every turn
counts: the person's, a woken one, a resumed one. Both clear when the
person looks (`seen()`): on switching to the session with the page on
screen, or on the page coming back (`focus`, `visibilitychange`) with
it shown. They live in the page only, never stored. Such a turn also
shows a desktop notification (`notify.js`) when the person turned
`notifyOnFinish` on and the browser allows it: the session's title, and
the first line of the agent's last reply or how the turn went wrong;
clicking it switches to the session.

A new `Agent` each turn costs nothing (an agent holds no state), and
means a change to the settings applies to the next turn.

`resume()` continues a run a provider error cut short; `abandon()`
closes it as it stands ("set aside by the person"). See
[errors-and-recovery.md](errors-and-recovery.md).

### One thing at a time

A session's workspace is had by one thing at a time: a turn (the
person's, a resumed one, a woken one), a fold, a sync (it catches up
with another tab, a Hub changes it, its clock ticks), or an edit (an
undo, a redo, files added, an interrupted turn set aside, a fork taken
of it). Each takes the session's gate (`Gate`, `gate.js`) before it
starts and lets it go when it's done. Each says what it gives way to,
at once, instead of waiting: a message gives way to a turn (it rides
it as a note); a fold, an undo, a redo and a resume give way to a turn
or a fold (they're not wanted then); a sync gives way to a turn or a
fold (`SessionBusy`); files added give
way to a turn. Anything else, it waits for. Whether there's anything
to do is checked as the gate comes free and in the same step as taking
it, so nothing can start between the check and the take, and nothing
holds the gate that won't run. A rename and the model's title wait
only for a sync or an edit: beside a turn or a fold, those commits
take them in.

## Models

Each service keeps its own model in the settings: `routerModel` on
OpenRouter, `endpointModel` for a custom endpoint (`modelOf` reads the
one in use; a `model` saved by an earlier studio moves to its
service's on load). OpenRouter's catalog (`openrouter-models.js`:
`GET /api/v1/models`, public, fetched at most daily and kept in
`localStorage`) backs the settings' `ModelPicker` (searching ids and
names, those that call tools unless asked for all) and what the studio
reads off the model chosen there: whether it takes images
(`visionOf`, else the `vision` setting, for a custom endpoint or an
unlisted model), whether it reasons (thinking is greyed out if not),
and its context window, which caps the fold budget at 75% of it
(`foldBudgetOf`) and shows in the context meter.

On OpenRouter, the settings also say which provider serves a model
(`openrouter-routing.js`). The settings list a model's providers from
`GET /api/v1/models/{id}/endpoints` (public, fetched when shown, kept
for the page's life), and `routerRouting` keeps a route per model id:
a provider by its routing tag (`google-vertex/global`), whether it's
that one only, or, with none chosen, a sort by price, throughput or
latency. `routerDenyTraining` and `routerZdr` hold for every model, and for
every other request to OpenRouter: `routerPost` (`web`, `media`)
merges `privacyOf(settings)` into each body's `provider`, beside the
call's own provider options.
`routingOf` turns these into the request's `provider` object (`order`
with `allow_fallbacks`, `sort`, `data_collection: "deny"`, `zdr`), or
nothing when all is left to OpenRouter; `buildModel` passes it to the
model, so turns, delegates, app tasks and titles all route the same.

`buildModel(settings, { session })` returns an AI SDK model, which
agex-ts drives directly:

- **OpenRouter**: `createOpenRouter` with the key and the studio's
  attribution headers (`ROUTER_HEADERS`: `X-Title: agex studio` and
  `HTTP-Referer`), the same ones the `web` and `media` tools send.
- **A custom endpoint, Anthropic-shaped** (a direct key, a local
  Meridian, a proxy): `createAnthropic` with the base URL (normalized
  to end in `/v1`) and `anthropic-dangerous-direct-browser-access`.
  For an endpoint other than `api.anthropic.com`, requests carry
  `x-session-affinity: agex-studio:<session>:<first tool_use id>`
  (`conversationKey`), so Meridian resumes one backing session per
  conversation and keeps its cache warm. The opening request goes
  untagged; a fold that rewrites the history starts a fresh key. A
  delegate's `<session>` is its own (`main.scout`), never its parent's:
  a full fork's history opens with the parent's first tool_use, and
  under the parent's key Meridian would refuse it ("This session
  advanced while the request was waiting"). An
  origin whose CORS refuses the header gets requests without it
  until reload (`sessionAffinityFetch`).
- **A custom endpoint, OpenAI-compatible**: `createOpenAICompatible`.
- **Scripted** (dev builds only): a `ScriptedProvider` reading
  `script` (`scripted.js`), which the driver fills.

Each is wrapped by `fittingImages` (`image-fit.js`): before a request
goes out, every image in it (a screenshot, what `view_image` read, an
upload) past 4 MB of base64 is re-encoded, as WebP (JPEG on white
where the browser can't write WebP), and scaled down until it fits,
its longest side at most 7680px: Anthropic refuses an image past 5 MB
of base64 or 8000px. The record keeps the image as it was; fitted
ones are cached by their data, so the history's aren't re-encoded with
each request. `test_app` screenshots are taken at 1× (`pixelRatio:
1`), whatever the screen's density.

`thinkingOf` passes the thinking setting (`off`, `low`, `medium`,
`high`) to agex-ts, which maps it per provider.

## What the chat shows

`Chat.svelte` renders the stored runs (`RunView.svelte`) and, while a
turn runs, the live one (`LiveTurn.svelte`). A run's parts are the
record's: `text`, `thinking`, `tool_call` and `tool_result`. A run's
first user message (`TurnOpening.svelte`, for the live turn and the
stored alike) is shown as the person's, except:

- one that delivered delegates' answers (a woken turn) shows each as
  an answer card (`deliveredAnswers`), with whatever the person said
  beside them;
- a delegate's first message, its brief, shows as "Task from
  <parent>: …" (`delegateTask`).

A chat follows its end until the person scrolls up, when a button leads
back to it (`ToEnd.svelte`). How far they've seen in each session is kept
in `localStorage`, on this device (`seen.js`): the last turn wholly seen,
and how many steps of the one after. When more has come by the time they
look again, a "New" line goes before it, inside a turn if they left
partway, and the chat opens there if it's more than fits. It goes when
they send a message.

A long chat opens with its newest turns drawn, back to that line if it's
further, and draws the rest over them while the page is idle, or as the
person scrolls to them. They stay drawn, so the browser's Find has them.

The live turn opens as the stored one will. A woken turn's opening is
the answers' delivery, which the inbox reports as it happens
(`onDelivered`); a delegate's runner tells the view open on it each
turn's prompt (`begin`, `opened`). For a view opened mid-turn it keeps
the prompt (`openings`) and the turn's events so far (`turnSoFar`, a
text's or a thought's deltas run together), which the view replays,
so it shows the turn from its start rather than from when it opened.
Both go when the turn ends: a delegate between turns, waiting on its
own delegates' answers, is read from its record.

Replies render markdown with `ui` artifacts spliced in where the reply
embeds them (see [code-and-tools.md](code-and-tools.md)). A link to a
workspace file, by its path (`[plan](/workspace/notes/plan.md)`, or
`notes/plan.md` relative to /workspace), renders as a file link
(`markdown.js` marks it with `data-ws-path`, the normalized path, and
renders one whose `..` climbs out of /workspace as its text alone);
`ReplyText` opens it in `FileModal`, as the file is now, checking the
attribute again on click (`fileLinkTarget`), since raw HTML can set it
too. A URL with a scheme, `//host/…`, `#…` and other root paths stay
ordinary links. The rewriting is opt-in, by `renderMarkdown`'s
`linkBase`: a reply's is /workspace, and a Markdown file's in
`FileModal` is its own folder, so its relative links open the files
beside it in the same viewer. Elsewhere (thinking, summaries, cards,
table cells) there's no viewer to open, and links stay ordinary.
A ```` ```mermaid ```` block renders as `<pre class="mermaid">` holding
its source; `ReplyText` draws it (`renderMermaidBlocks`, Mermaid loaded
once from a pinned jsDelivr URL, `securityLevel: 'strict'`) when the
reply isn't the live turn's streaming tail, so a half-written diagram
never shows as a parse error. One that doesn't parse shows its source
and a line saying why.

Only what the person said offers undo (and, for an ordinary message,
edit): not a delegate's task, not a turn the answers alone started
(undoing the turn before it takes that one too), and nothing in a
delegate's read-only view.

## Notes mid-turn

A message sent while a turn runs goes into the session's inbox
(`ws.inbox()`, kept in the store and shared by every tab open on the
session) and reaches the agent once the round it arrived in ends, in a
message of its own after that round's tool results. Until then it
shows as *Queued*, a dashed bubble (`ChatSession.queued`, read from the
inbox's pending messages, so one another tab queued shows too), and
`withdraw` takes it back; once delivered (the `Delivered` event), it
shows as the person's bubble where it landed, and a stored run shows it
the same way, read back out of that message (`notesOf`; older records
carry it at the end of a tool result, `notesIn`). The inbox outlives
each turn: a message still waiting when a turn completes starts the
next turn, and after a stop or a failure it goes back into the
composer.

Each message queued names the page that queued it in its id
(`q.<page>.<n>`), and the page holds a Web Lock named by its token while
it lives. A message whose page closed or reloaded mid-turn would
otherwise wait for a turn that is gone, so a session opening takes it
back into the composer, its words, files and tabs, for the person to
send or not; one queued by a page still open, for a turn running
there, is left to it.

**One page's turns at a time.** A page holds the session's turn lock
(a Web Lock, `agex-studio:turn:<session>`) while a turn or a fold runs
there, so two tabs open on one session never run its turns at once. A
message sent from a tab while another tab's turn runs is queued for
that turn, and shows as queued in both; one that turn never reads
starts the next turn in the tab it was sent from once the lock is
free, the person's words as the turn's message (`Wake.take`). Nothing
wakes in a tab while another holds the lock, and a fold or a resume
there is refused, saying why.

Files attach before sending (`ChatSession.attached`, added under
`uploads/` at once); the message names them on a first line,
`[attached: ["/workspace/uploads/a.csv", …]]` (`withAttachments`; a JSON
list, so any file name reads back whole), which the chat shows as
chips. Sending waits until every file attached is in.

## Folding

The model picker and context meter open the same auto-fold editor.
The local session's override lives in a separate browser key. A delegate
reads its parent's setting and a fork copies the override. A known context
window caps the effective value at 75% without overwriting the pin.

With a fold budget (`foldBudget`, 150,000 tokens by default, 0 turns
it off), agex-ts's `Policy` folds earlier turns into a summary once a
request would pass it. The world records each fold; the chat shows a
band after the last message a fold covers ("The conversation up to
here is folded into a summary for the model"), from `ws.compaction
.folds()`, and a `Compacted` event in the live view.

The composer's context meter (`ContextMeter.svelte`) shows
`session.context` as a ring: the next request's size in tokens against
the budget (with folding off, the model's window), muted, then amber
past 60% and red past 90%. Between turns it
comes from agex-ts's `Session.context()`, measured as the policy
measures it (so the meter and the fold agree), read again after every
reload and once a turn ends; during a turn, from each `Usage` event
(the request just sent), and a `Compacted` event's after-size.

Its popover has the numbers and **Fold now** (`ChatSession.foldNow`, agex-ts's
`Session.fold()`): the fold the budget would make, made between turns
whatever the budget, and committed on its own. It's disabled while a
turn runs, after an interrupted turn, and with nothing new since the
last fold (`foldable`). Stop stops it (without the delegates a turn's
stop takes down); a message sent meanwhile waits for it, and an undo
or a redo isn't done while it runs.

## The primer

`primer(settings)` builds the system prompt per turn:

- the studio: the workspace, apps under `/workspace/app` (read the
  interactive-app skill, check with `test_app`; an app can call an
  agent of its own), `ui` for showing data, and how to reply;
- `web` and `media` when the settings hold an OpenRouter key, or a
  line saying they need one;
- `pdf`, and delegation with ws-git (separable work only; don't poll;
  read the diff, then merge or check out; `ws-git tag --store`);
- in a session the person made, the others and leaving them notes;
- with vision off, how to check an app without screenshots.

The world appends its own tool instructions after it.

## Delegation

The agent hands separable work to delegates with `ws-sessions ask`:
forks of the session, each a dotted branch (`<session>.<name>`) that
runs its own turns in the page, on the person's model. The mechanics
(asking, forking, answers as notes) are the world's `Sessions` and
agex-ts's; `delegates.js` adds the rest for the page
(`delegation.svelte.js`) and the Hub (`headless/delegation.mjs`):

- **`StudioRunner`**, the runner the session's helper uses, in place
  of agex-ts's `Runner`. It opens the delegate's fork with the
  parent's settings, runs it with `untilSettled` (a turn, then woken
  turns while its own delegates are out, up to `DELEGATE_WAKES`, 3,
  unless the ask sets a budget), and streams each turn: to `doing`
  (the strip's "doing" line) and to the `ChatSession` open on the
  delegate, if one is (`observe` / `observed`). A delegate's first
  message is a brief from the mechanism, then the task.
- **The delegate's agent** is the parent's, with `maxToolCalls: 60`
  (`DELEGATE_TOOL_CALLS`). It has `test_app` in a hidden page of its
  own (`live` is refused), `ws-sessions` at its depth, and the
  parent's tool options (`view_image` when the model takes images,
  `agex`'s guide).
- **A depth cap**: `DEPTH_CAP`, 2. At that depth `ws-sessions ask` is
  refused, saying to do the work itself (`StudioSessions`).
- **Published apps** are tags to start from: `ws-git tag --store` lists
  the store's `published/<slug>/<n>` tags with their titles.

With `--allow-nothing`, a delegate can answer `NOTHING` on the first line.
The job strip shows “nothing to report” and the reason stays available
through `ws-sessions result`. A quiet answer never wakes the parent.

The Studio plane records collected answers by run so undo can return
an answer even when a pipeline redirected the entire result. Older
transcripts still identify reads through the dedicated `sessions` tool.

Each `ChatSession` owns one `Sessions` helper for its workspace, so
its delegates outlive each turn's agent. The helper keeps their runs
in the session's call table (`store.calls(name)`) and puts each answer
in the session's inbox (`ws.inbox()`); both live in the store's KV,
outside the session's branch, and every tab open on the session
shares them. The table is attached to the workspace (`ws.attachCalls`).
A delegate's runner gives its child the same: the child's own inbox,
where its parent's follow-ups land, and a table its helper keeps.
The helper's jobs are copied into `jobs`, and those running or whose
answers wait unread in the inbox into `unread`, for the strip and the
session list, read again every second while a turn or a delegate
runs or a message waits, every few seconds otherwise (for what another
tab starts), and at once when something lands in the inbox. The strip's elapsed time ticks
on its own clock, which only whether any delegate runs starts and
stops: the poll copies the jobs afresh each time.

**Waking.** While a session is open, a loop watches its inbox. When
something waits there and the session is idle (a delegate's answer, a
message another tab queued), the world's wake policy (`Wake`) decides
whether it starts a turn; one it starts runs with no prompt
(`RunStream` with `wake: true`) and opens with what woke it. The loop
waits for a sync of the session in flight, and starts nothing without
a model, after a stop, interruption or failed principal turn, or once
`WAKES` (10) automatic turns have run since the person last wrote.
A failed automatic turn retries after a minute, then five minutes.
Three failures in a row stop automatic turns until the person writes. Any message
from the person, a note mid-turn included, refills the wakes. A check
that starts nothing waits for a turn's end or the person's next
message, or a few seconds, before it looks again.

**Stopping and undoing.** A turn that ends stopped stops the
delegates it asked, on the call table attached to the workspace; those
of earlier turns go on. Undoing a turn unsays the turns it takes away
before the checkout: `calls.unsay` of their runs stops what they
asked, which the agent is then never told of and `ws-sessions list` no
longer shows. The answers those turns had read (a delegate's note in
the turn, or a `ws-sessions result`) go back in the inbox, unread, for
the turn that replaces them, unless their own ask was unsaid too; a
redo, bringing those turns back, takes them out again while they still
wait. After an undo nothing wakes the session until the person writes.
Closing a session cancels its delegates.

**Lost delegates.** Delegates run in the page that asked them, so
closing or reloading it stops them. The call table notices a run
whose page is gone (its Web Lock is released) and puts a note saying
so in the inbox, which the strip shows as lost and the next turn
reads. A page just opened starts no model turn on its own. Waiting notes
stay in the inbox until the person writes. While a turn or a delegate runs, leaving
the page asks first (`Studio.working()`, a `beforeunload` handler in
`LocalStudio.svelte`).

### On the Hub

The Hub's sessions delegate the same way, in its own process, so closing
a device stops nothing and restarting the Hub does.
[hub.md](hub.md#queue-and-wakes) says what wakes a session. Its other
differences:

- **Notes mid-turn** wait after a stop or a restart, shown in the chat,
  and open the owner's next message.
- **What a device sees** is the `activity` capability (`protocol.js`):
  the delegates, background calls and waiting notes, read each second
  while any goes on. A delegate's transcript is read and followed from
  the Hub (`HubDelegate`). It isn't copied to the device, and its files
  and app aren't shown.
- **The context meter** reads the Hub's own measure and fold budget,
  behind the `context` capability. **Fold now** is the `fold` one
  (`Chat.foldNow`): the session's chosen model writes the summary, a
  message sent meanwhile opens the next turn, and `activity` tells every
  device it's folding. The chat's bands come from the device's copy.
- **Retention** is fixed at the `retentionHours` default. Sessions in
  the trash keep theirs.
- **`agex.task` in code** is refused in a schedule's own command, which
  would otherwise get round the allowance, and in a helper's code.

## Other sessions

A session the person made can find the others and leave one a note
(`peers.js`, on the world's `sessionDirectory`, `sendTo` and `wakePeer`):

- **`ws-sessions directory`** lists the top-level sessions, newest first,
  and under each what it offers: its committed folders `shared/NAME/` with
  an `ABOUT.md`. The `shared-libraries` skill has a library add one.
- **`ws-sessions send`** leaves a note in another's inbox. A turn running
  there reads it with its next tool result. An idle session starts a turn
  for it. The sender is told whether a turn is running, starting or has to wait.
- **`ws-sessions send --no-wake`** starts nothing in an idle session: the note
  opens its next turn, before the person's message. So does one that had to
  wait. On a Hub, once the oldest such note has waited a day, a turn starts
  with all of them (`hub/mail.js`). The person can make that an hour or never.
  It draws on the allowance, and stops after three in a row until they write.

On a Hub it can also ask another session's app (`headless/services.mjs`):

- **`ws-service call SESSION:shared/NAME GET /api/PATH`** runs a handler the
  app keeps in `app/api/` and lists in `shared/NAME/service.toml`. The
  committed code answers in a Chromium worker, with that session's `db` and
  nothing else of the Hub's. No agent wakes. `ws-sessions directory` lists the
  routes. Why a call failed goes to the Hub's log, not to the caller.
- **`services` in code** calls one by the name `ws-service use` linked it
  under, from `run_ts`, a `run-ts` script or another handler. A page, a
  schedule and a delegate can't. The `app-services` skill teaches both sides.
- **`ws-env run --copy-live COMMAND`** tries one command on a throwaway copy of
  the session and of its database. Services it calls answer on copies of theirs,
  and it can call its own. Without `--copy-live` the databases start empty.
  A run has `db`, `services`, `run-ts`, `esbuild` and `ws-service`, and none of the hosts
  that spend, browse or send. Everything it changed is deleted when it ends.

**Waking is limited.** Each start another session causes is one of the
recipient's ten (`allowance.js`), the count its schedules use: one returns
each hour, and a message from the person restores all ten. That is what
stops two agents waking each other without end. Nothing wakes after a stop
or an interrupted turn until the person writes. Local Studio opens the
session in the page first, and there the turn counts against `WAKES` too.
Pausing a Hub's background work stops these turns as well.

Its delegates and schedules get neither. The store is the boundary, as for
reading: sessions in this browser, or on one Hub.

The person sees a note that waits: a card above the composer
(`PeerNote.svelte`) and a ✉ on the session's row. Local Studio reads the
inboxes as it lists the sessions (`Studio.noted`). A Hub says which in its
roster (`noted`), and the notes themselves in `activity`. Undoing the turn
that read a note puts it back (`DelegateAnswers`).

## Schedules

The resident Hub and Local Studio both use the world's `Scheduler`.
The terminal can write schedules on a fork.
Only definitions committed to the session's `cron/` take effect.

```sh
ws-at --name review +20m 'ws-wake "Review the results"'
ws-cron add --name check --every 5m 'run-ts check.ts | ws-wake -'
ws-cron ls
ws-cron log check
ws-cron pause check
```

### Resident Hub

After checkpoint recovery and listener setup, one `HubClock` scans all
top-level sessions on startup and every three seconds. The Hub owns the
clock regardless of how many Spokes are connected. It uses the Hub's
time zone by default. World handles claims, late runs, committed changes
and history. After a crash a claimed command with an uncertain outcome
can be recorded as lost. Inspect its effects before retrying. Use
`$CRON_FIRE` for idempotency when writing to external services.

A committed job can run commands and use `ws-sessions` automatically.
Scheduled delegates use the managed Chromium worker and the session's
live database. Their file edits stay on their branches. They cannot
delegate further, schedule work, restore databases or use interactive
tools. Previews cannot start scheduled delegates.

Each session has ten starts. Automatic turns and scheduled delegate
starts draw from the same allowance. This includes quiet delegates,
resumed delegates and delegates started by **Run now**. A shell check
alone uses none. Each start can make multiple model calls. One start
returns each hour up to ten. A new owner prompt or Hub restart restores
all ten. Reconnecting leaves the count unchanged.

When the allowance is empty, new delegate requests fail and held notes
wait for a later turn. The clock checks the inbox again after each scan.
Automatic turns use the usual admission ledger, checkpoints and site
approvals. An interrupted turn needs an explicit resume or abandon.

A question to the owner waits as long as it takes in a turn they started,
and a Spoke can reconnect to answer it. An automatic turn (one a schedule,
a delegate's answer or a background call's end started) waits ten minutes.
The agent is then told that nobody answered and to carry on without. The
rest of that turn's questions don't wait, until the owner writes or
answers one. Taking over a tab the agent asked for help with starts the
ten minutes again. **No answer is never a yes.** Sites that went unanswered
stay on a card in the chat, to allow for later turns. A step that commits
or a handoff can't be allowed late, since its page has moved on. The
transcript says what was asked, and the agent can ask again.

A device's **Schedules** panel and settings store holds outside the
workspace, in `schedules.sqlite`. A job hold follows
its session and name across edits. Both Hub-wide and job holds block
automatic and manual runs and request cancellation of matching running
commands. A file pause only blocks automatic runs. The Hub-wide pause
also blocks new automatic turns. Use **Stop** for a turn already
underway. Pausing cannot undo an external write. Published apps have
no independent clock.

### Local Studio

`SessionClock` in `schedules.js` drives each open top-level chat.
The clock needs Web Locks. One tab leads each open session under
`agex-studio:clock:<session>`. It ticks on acquisition and every three
seconds. Dispatch requires the session's turn lock. A tab holding that
lock for a turn ticks locally too, so a long turn can run beside a
scheduled command. Only this tab can dispatch until both the turn and
the commands finish. A session closing stops the timer, drains accepted
work and yields leadership to a waiting tab. A discarded tab simply
loses its locks. The next tick reconciles durable claims and catches up
from the local heartbeat, subject to the world's lateness rules.

The **Schedules** panel reads committed definitions and retained
outcomes through `scheduleStatuses`. Pause sets a browser-local hold
by session and schedule name in `localStorage` before requesting a
stop for the matching running call. The shared hold policy checks on
each admission and reports the reason in `ws-cron ls`. A file pause
is independent. Run now admits a manual `runFire` under the session
gate and retains the turn lock through settlement, sharing the clock's
file refresh and inbox delivery paths.

A scheduled shell runs on a fork with the session's grants. It needs
no model unless a command uses one. A nonempty `ws-wake` or a failure
can leave a held inbox note. Only the existing watcher starts a turn,
under the same lock and wake budget as delegate answers. Notes go at
the opening, including before a new prompt. Opening a chat disarms
automatic turns until the person writes there. The wake budget and
stop state are local to each open chat in each tab.

### Local scheduled delegation

A schedule can use `ws-sessions` with no approval, in automatic runs and
**Run now**, but not in a terminal preview. Pausing it cancels a running
one through the shared call table. The SDK installs `ws-sessions`
only for this occurrence. Its delegates fork from the command's current
snapshot. Studio uses the configured model and delegate tool-call limit
with a short unattended primer, no nested delegation, no browser control,
no scheduling commands, database restores or interactive Studio tools. The delegate
inherits the session's grants for secrets and network access. Its file
edits stay on its branch. External writes can take effect immediately.

The run waits for its delegates. Uncollected reports join the schedule's
note. Quiet replies stay in the job history. Inspect them with
`ws-sessions list -a` and `ws-sessions result NAME`. A cancelled run
discards staged reports. A timeout still follows failure notification
policy.

Each session has ten delegate starts for its schedules, counted as [the
Hub's](#resident-hub) are by the same `Allowance` (`src/lib/allowance.js`):
quiet and resumed delegates and **Run now** each spend one, one returns
each hour, and a message from the person restores all ten. An ask with
none left fails and says so. The count is in `localStorage`, so every tab
shares it and neither a reload nor an undo refills it. Schedules shows
what's left once any is spent. Turns that a note wakes have their own
limit (above). A limit on [cost](../../roadmap/scheduled-delegation.md)
is future work.

### Local availability

This is local to open chats on one browser origin. Hidden tabs can
run late. Closed chats wait until reopened. Use `$CRON_FIRE` as an idempotency key for outside
writes. A published app has no clock of its own.

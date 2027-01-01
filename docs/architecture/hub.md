# The Hub

A Hub is a Node process that runs sessions on one computer, so that
their turns go on with every browser closed. A Spoke is a browser page
that shows those sessions and sends it what the person does. This is how
the two are built and where the boundary between them lies.

See [CLI.md](../../headless/CLI.md) to run one,
[pairing](../../headless/pairing/README.md) to pair a device and
[REPLICAS.md](../../headless/REPLICAS.md) to use one offline.

## What runs where

| | Hub (`headless/`) | Spoke (`src/lib/hub/`) |
|---|---|---|
| Turns | the agent loop, delegates, schedules | shows them live |
| Models | calls, keys, the choice per session | the picker |
| The agent's code | a sandboxed Chromium | |
| The agent's browser | a Chromium with a window and a lasting profile | questions about sites and steps |
| `test_app` | another Chromium, which keeps nothing and closes when unused | |
| Sessions | the only writable copy | a read-only copy of those downloaded |
| Apps | database, model calls, tasks | the preview, a replica of the database |
| Calls | starts them, keeps their record | microphone, playback, the voice's connection |

**One Hub owns a session.** It has one writer, and any number of Spokes
can watch and act on it. A Spoke syncs with its Hub only, never with
GitHub, so there is one answer to what a session holds.

**One page shows both, one at a time.** `App.svelte` mounts
`LocalStudio.svelte` for this browser's own sessions and
`HubStudio.svelte` for the Hub's, and `places` (`places.svelte.js`) says
which is shown. The menu above the session list (`PlaceMenu.svelte`)
switches, and connects a Hub. Studio opens at the one used last, and
`/hub/`, once the Spoke's own address, opens the Hub's.

- **Each keeps running once started.** One that isn't shown draws
  nothing, but its turns, connection and marks go on, and the menu says
  how it's doing.
- **Local Studio starts the first time it's shown**, so a page only ever
  used for a Hub starts no store writers or clocks. Local
  schedules wait with it.
- **A session can have the same name in both.** What the two share says
  which place it means: a notification, `liveCall`, a call (`CallView`)
  and what counts as looked at (`away` on `studio` and `HubSessions`).

Both compose the same `Shell`, `SessionPane`, `Chat` and `Workbench`,
which take any session with the members in `session-view.js`:
`ChatSession` for one this page runs, `HubSession` for one a Hub runs.
`session.can` hides what a session doesn't offer.

## The path of a request

A person presses Send in a session on the Hub:

1. The composer calls the session's chat, in `hub-session.svelte.js`.
2. That calls `RemoteHub` (`remote.js`), which gives the call an ID, and
   a mutation a request ID, and posts it to a `MessagePort`.
3. A transport carries it to the Hub's end of the port.
4. `PortHost` (`port-host.js`) checks the call, admits it to the ledger
   and dispatches it to what `headless/runtime.mjs` put together.
5. `Chat` in `headless/sessions.mjs` starts the turn or queues the
   message, and the reply says which. The turn itself arrives through a
   watch.

Local Studio's own chat speaks the same contract (`contract.js`) through
`LocalHub`, with no port.

### Operations and capabilities

Each operation is one entry in `operations` (`protocol.js`): its
capability, the service that answers it, its scope and what its arguments
may be. The rest comes from there: `PortHost` asks the service, `RemoteHub`
has a method for it, and a capability is offered when the Hub has what
answers all of it. It is an explicit allowlist: nothing looks up a method
by a name from the wire unless it's listed. Both ends run the check
(`checkCall`), so a Spoke fails before it sends.

A connection opens with `hello` and `welcome`. The Spoke says its
protocol version, the capabilities it needs and those it knows, and,
on reconnecting, which Hub it expects. `negotiate` runs at both ends. A
capability added since the first Spokes is offered only to one that says
it knows it, because those reject a name they don't. `HubSession` reads
the capabilities it got and hides the controls for the rest, so an older
Hub and a newer page work together.

**Capabilities narrow what a port offers. They do not authenticate
anyone.** The transport decides who gets a port.

### Mutations and the ledger

Every mutation carries a request ID. The ledger (`headless/ledger.mjs`,
`admissions.sqlite`) writes the call down before it runs and its reply
after. The same ID with the same call returns the recorded reply. The
same ID with another call is refused. One still pending when the Hub
stopped is reported as uncertain. A reply is the admission, not how the
turn ended.

**Nothing uncertain is retried by itself.** A dropped connection resumes
its watches, never a prompt. The Spoke says to check the history before
sending again. A turn may have spent money or written somewhere outside
the session, and neither can be taken back.

Calls that carry a secret or a lot of data aren't mutations, so that the
ledger never holds them: call tokens, WebRTC offers and upload parts.

### Watches and journals

Each open session has one `TurnJournal` (`journal.js`) for all its
Spokes. A watch starts with the turn so far, then follows it with no gap
or overlap. The journal keeps the last 256 updates, so a Spoke that
reconnects within them picks up from its cursor. Otherwise it gets a
fresh snapshot. The cursor names the Hub process, since a restart starts
a new sequence.

`Spoke` (`spoke.svelte.js`) is one view of a turn. When it ends, the
device's copy is updated before the live view goes.

### Port channels

`port-channels.js` opens further `MessagePort`s over the same
connection, for an app (`appPort`), what the agent does in it (`livePort`), a
voice call (`callPort`) and the Hub's own browser (`browserPort`).
Messages go in small acknowledged parts, so a large one doesn't hold up
the chat.

## Transports

Both end in a `MessagePort` that carries CBOR frames, 16 MB at most.
Past its backlog a transport closes. It never drops a frame silently.

**Loopback** (`headless/transport/`). A WebSocket on 127.0.0.1 only. The
Hub checks the exact `Host` and `Origin`, then takes the secret in the
first frame, before it decodes anything else. The launch token is new
each time and the page keeps it in memory only.

With the `studio-reload-v1` subprotocol the Hub also issues a one-use
ticket. On `pagehide` the tab puts it in `sessionStorage` with the URL
and both IDs, then closes the socket with a special code. Only this close
releases the ticket, for one minute on that listener. An ordinary close
invalidates it. The next page removes it from storage and only tries it on
reload or return from the browser's back/forward cache. It checks the Hub
process at the handshake and the installation when it receives the roster.
An older Hub refuses this subprotocol before any secret is sent, so the
page can still connect manually using the original handshake.

**WebRTC** (`headless/pairing/`, `src/lib/hub/pairing/`). A data channel
straight between the device and the Hub. It uses STUN to find a route.
There is no relay, so some networks can't connect. The Hub's end runs in
a Chromium of its own, whose page holds no key and no token.

**Signaling** finds the peer. A private GitHub repository holds one file
with the Hub's name and a few short-lived offers and answers. The Hub
looks every second. Finding nothing new doesn't count against GitHub's
limit. **GitHub access grants nothing on the Hub.**
What does is a key pair on each side, whose proofs are bound to that one
offer and answer. The first time, both ends show the same eight digits
and the owner approves the device in the Hub's terminal. After that the
device reconnects unattended. GitHub being down doesn't drop a live
connection.

A lost device needs revoking twice: its key in the Hub's terminal, and
its token on GitHub.

`HubLink` (`link.svelte.js`) holds the page's connection and reconnects
it while the page is visible and online.

**A phone's sleep only silences a connection.** Both ends keep a silent
one for five minutes. On waking the page asks the Hub something. If
nothing comes back within a second it dials again beside the old
connection and keeps whichever answers first. The old one gets two more
seconds, so the page doesn't wait on it for long. A Hub that closes a
connection says so. Once a device is back on a new one, the Hub drops
those it left silent.

## Replicas

A Spoke reads from its own copy, so what it has opens offline.
`ReplicaSync` (`replica-sync.svelte.js`) keeps it:

- **The roster**, every session's name, title and head, comes by itself.
- **A session** comes once the person downloads it, and is kept up to
  date from then on: at a turn's end, on focus and every ten seconds.
- **A copy is dropped** only when the Hub names its session as deleted.
  One that is merely missing is kept. It may be the last copy.

A download is the current state, not the history: the device only reads
the chat and the files, and one session's history can be many times
their size. kvgit has no partial history, so the Hub sends keys, not
commits (`replica-source.js`). The device names the revision it has, the
Hub streams what differs, and the device commits that to a branch of its
own and publishes it once complete (`session-replicas.js`). A digest over
every key and its stored size checks the result. It leaves the values
out, since covering them would mean reading the whole session after each
turn. A copy that fails the check is fetched whole. Undo, fork and
anything else that needs the history run on the Hub.

**Old history goes** (`headless/expiry.mjs`). Once a day, and ten minutes
after it starts, the Hub lets go of what sessions held more than
`HUB_HISTORY_DAYS` ago (7), with World's `store.expire`. The commits stay,
without their contents. A turn that began in one can't be undone
(`turn-start.js`), and a device whose copy is of one gets the session
whole. The store can't see what a redo would go back to, or which old
versions agents have mounted, so the Hub names those. After the first commit goes, kvgit before 0.6 can't open the store.
A Spoke from before `replicaChanges` asks for commits, which its kvgit
can't read once some have expired, so it's told to reload. A database
exchange refuses an expired commit's record, since that doesn't show the
sender ever had what it held.

**Screenshots a fold covers become thumbnails** (`headless/thumbnails.mjs`),
since the model is no longer sent them and they were most of a long
session's download. The Hub makes them after the turn or the fold, in a
commit of their own. The full pictures stay in the commits before it, so
undoing past the fold brings them back, and compacting the store lets them
go. A page that hasn't heard of that commit yet can still undo. A session
folded before this gets its thumbnails when its next turn ends.

A fork made here starts from this device's copy of its parent: that
revision is in the fork's history, so the Hub sends only the difference,
and the two copies share what they store. A **current state** fork has no
history to find it in, and is sent whole, as is one made on another
device.

One browser profile keeps one Hub. Drafts stay in the tab.

**Changes go to the Hub, never into the copy.** Uploads (`uploads.js`)
go in parts of 1 MB, stay in the Hub's memory with the connection, and
are committed together at the end under `uploads/`. A dropped connection
leaves no part of a file. The Hub refuses edits during a turn, whose
commits would take them in as the agent's.

The production build's service worker (`scripts/shell-worker.js`) keeps
the page and no session data, so Studio opens with no network, for this
browser's sessions too. The page itself comes from the network when there
is one, so a deploy shows at the next load, and its assets, named by their
hash, from the cache. `/docs/` and published links don't install it.

## A turn on the Hub

`Chat` in `headless/sessions.mjs` holds one session: its workspace, its
turn and its inbox. A turn outlives everyone watching it.

**Local Studio has a turn loop of its own**, `ChatSession` in
`src/lib/session.svelte.js` ([agent-loop.md](agent-loop.md)). The two are
separate. A change to how a turn runs usually has to be made in both.
They share agex-ts's `Agent` and `Session`, the delegate runner
(`delegates.js`), its answers (`delegate-answers.js`), the start
allowance (`allowance.js`), the primer's text (`primer-text.js`) and
`abilities.js`. What differs on the Hub:

- **Names.** The session's own model names it as in local Studio
  (`titles.js`), but beside the turn, not after it, so the name is in the
  turn's commits and an undo right after finds the head it expects.
- **Model settings.** The Hub assumes every model can see images and
  has no thinking level control. Each session inherits `HUB_MODEL` and
  `HUB_FOLD_BUDGET` independently until pinned. `autoFold` lets a Spoke
  change the session threshold using the same revision and admission
  checks as model selection. The Hub applies the 75% cap from its own
  catalog, including for delegates and scheduled runs.
- **Recovery.** Checkpoints and a ledger, below. A page that closes loses
  its delegates.
- **Browser tabs** are in the Hub's own browser, signed in only where the
  person signed in there. The person sees and uses them in Studio's
  Browser tab ([how](../../headless/browser/README.md#seen-from-a-device)).
- **Database checkpoints** can be taken by the agent, not restored.
- **Export** is local Studio's only.
- **Publishing** is done by the Hub (`headless/publish.mjs`), on its own
  GitHub sign-in: `HUB_GIST_TOKEN`, else what `gh` is signed in with. No
  device holds a token for it. The page and the record kept are local
  Studio's ([sessions-and-storage.md](sessions-and-storage.md#gists-and-links)),
  except that a version's tag keeps a snapshot, not the session's history,
  so compacting the store still lets that go. A published link always
  opens in the visitor's own browser, not on the Hub.

### Queue and wakes

A message sent during a turn goes to the session's inbox. It rides the
next tool result or starts a turn of its own. Until then any device can
take it back.

A turn also starts with nobody writing, when a note is waiting: an answer
from a delegate, the end of a background call, a schedule, or a note
from another session's agent
([Other sessions](agent-loop.md#other-sessions)). Answers start at most ten
turns until the owner writes, and none after a restart until some turn has
run. Schedules, other sessions' notes, and answers to work either began,
draw on the session's allowance: ten starts, one back each hour, full again
when the owner writes or the Hub restarts. **This limits starts, not cost.**
One start can make many model calls.

### Checkpoints and recovery

As a turn runs, `Chat` stores a checkpoint of its record beside the
session. The final commit replaces it. On startup the Hub recovers every
checkpoint before it accepts a connection. The turn then shows as
interrupted, and the owner chooses to resume it or set it aside. The Hub
never resumes one by itself, for the reason above.

### Undo and delegates

Each turn records where it began. Undo checks that out as a new commit,
takes back what the turn asked of delegates and hands back the answers it
read. The Spoke passes the head it shows, and the Hub refuses if the
session has moved on. Redo is held in memory, so a restart loses it.

Files in a folder named `tmp` are kept in memory while the Hub has the
session open (`scratch` in `@agex-ts/world`), and no commit holds them, so
neither undo, a fork nor a device's copy has them. They go when the Hub
stops.

A delegate is a forked session with a dotted name. It makes at most 60
tool calls a turn, has tabs of its own and can't ask the owner anything.
A device reads its transcript from the Hub and keeps no copy.

### Schedules and the clock

One `HubClock` (`headless/clock.mjs`) runs every session's committed
schedules, every three seconds, whoever is connected. Pauses are kept
outside the workspace in `schedules.sqlite`, so that the agent can't lift
one and neither an undo nor an edit does. **Pausing stops what comes next
and cancels a running command. It can't undo what one already did
elsewhere.** The rules are in
[agent-loop.md](agent-loop.md#resident-hub).

Deleting a session everywhere records it in the trash first, then stops
its turn, schedules and app, so that nothing starts it again if that is
cut short. Emptying the trash is for good, though the ledger still holds
the text of past messages.

## What the agent can do

`headless/agent.mjs` puts together the Hub's agent: its profile, primer
and tools. `src/lib/abilities.js` lists what local Studio's agent has and
what the Hub's lacks, and `src/lib/hub/abilities.test.js` holds both to
it. The two have the same tools and skills but for `HUB_ONLY`. A skill's text can have
passages for one only, between `<!--tab-->` or `<!--hub-->` marks.

Separate Chromium processes keep kinds of trust apart:

- **The agent's code** ([chromium](../../headless/chromium/README.md))
  runs offline, in a new context per run. Host objects run in the Hub's
  process and are checked there.
- **Sites, and app tests** ([browser](../../headless/browser/README.md)),
  each in one of its own, run through a proxy that refuses private addresses. Opening a site needs a
  grant, and a step that commits needs the owner's yes
  (`headless/approvals.mjs`). Grants last until the Hub restarts, and so
  do requests nobody answered. A turn nobody started doesn't wait long for
  an answer ([agent-loop.md](agent-loop.md#resident-hub)).
- **WebRTC** runs only the pairing page.

### Python

Where the owner has [installed it](../../headless/CLI.md#let-agents-run-python),
agents have a `run_python` tool and a `python` command (`headless/python/`), for
data work with pandas, pyarrow, Plotly and matplotlib. A script reads and
writes the session's files, has its `cache` and the app's `db`, and shows
charts with `ui["name"] = figure`. The tool shows its last line's value, and
runs on a fork, as `run_ts` does. The command is for saved scripts, pipes and
schedules. Why it is built this way is in nontainer's
[design](https://github.com/ashenfad/nontainer/blob/main/docs/roadmap/hub-python.md).

- **One Python program serves the whole Hub** (`program.py`). It starts with
  the first script, which takes a few seconds, and ends after ten minutes
  without one. `program.mjs` starts it and answers it.
- **Each script gets a new worker process,** four at once. Stop kills that
  worker and no other.
- **Files, `cache` and `db` stay in the Hub.** What a script opens or queries is a
  message, answered from the call that is running. So a delegate, a schedule
  and `ws-env run` each reach what their other commands do.
- **`run_ts`, apps and Python share one cache.** `values.mjs` says how a value
  crosses. Python stores a DataFrame as Parquet and never as a pickle, since
  loading one runs code, so it refuses other objects, such as a fitted model. A
  value from Python has at most 32 MB, since the history keeps every version.
- **A script has two minutes of its own time and 4 GB.** The program looks at
  each worker's memory once a second, so one that grows very fast can get past
  the limit.
- **It guards against mistakes, not hostile code.** nontainer checks what code
  imports and calls, and that is what keeps it offline and off the disk. The
  operating system doesn't limit it. The program gets none of the Hub's
  environment, so no keys.

Its agents are told of it, and have the `python-data` skill, only where it's
installed. The check runs that skill's examples as they're written.

The libraries are an exact list, `requirements.lock`. To change it, edit
`requirements.in`, which says how to make the list again. A Hub with an older
list has no `python` until its owner runs the install again.

## Apps

The Spoke builds an app's page from its copy and shows it on the apps
origin, as local Studio does ([app-preview.md](app-preview.md)).
`HubApp` (`hub-app.svelte.js`) answers the app's calls:

- **Database.** The device has a replica (`session-db.js`) that the app
  reads and writes with or without the Hub. Rows sync both ways: a
  device's go 0.3 seconds after the app's last write, or 2 seconds into
  writing that doesn't pause, and what is waiting goes before a message
  does, so that a turn starts with it (`HubSession.sendEdits`). **Only
  the Hub changes tables**, so that every replica agrees on the schema: a
  device sends such a statement once its own rows are in. Rows that
  conflict are refused as a whole batch, after the device sets aside a
  copy the person can recover.
- **Model and tasks** run on the Hub, on the session's model
  (`headless/apps/agent.mjs`). The person is asked in the preview when
  the app came from elsewhere or calls too often. An app can't use a
  ChatGPT plan.
- **Keys for services.** A Hub keeps none for apps, so a request that
  names a secret is refused.
- **Preferences and notifications** are the device's own.

On the Hub, `HubDatabases` owns the databases and `HubPreviews` serves
the open apps. `test_app` runs on a copy that is then deleted.

With `live`, `test_app` acts on the preview a person has open. A device
showing an app keeps a `livePort` to `LivePreviews`
(`headless/apps/live.mjs`), and says when it's used. The Hub asks the one in
sight that was used last whether it's there, then sends it the actions,
which run as local Studio's do (`live-app.js`). A device that says nothing
is passed over before any are sent, so one that wakes later does none. The
preview has the app as of the last turn, and the result says when that
differs. Only the session's own agent can do this, not a delegate, and only
in a turn the person started, since what it writes there stays.

## Models

`headless/providers/registry.mjs` builds the providers the Hub's `.env`
enables. `HUB_MODEL` is the default. `choices.mjs` keeps each session's
own choice with a revision, so that two devices can't overwrite each
other unseen. A turn keeps the model it started with, and the choice
can't change during one. `catalog.mjs` asks each provider for its models
with the Hub's key and keeps the list a day. A device gets
only the fields it shows, and errors in the Hub's own words.

## Voice calls

The Hub (`headless/calls.mjs`) keeps the services' keys and starts each
call: a short-lived token for Phonic and Nuance, or the device's WebRTC
offer passed to OpenAI. The device (`hub-calls.svelte.js`) has the
microphone and the voice, straight to the service, so a call survives
losing the Hub. While they're connected the turn has `say` and `view`
tools that reach the device over a `callPort`. The Hub writes the recap
and keeps the call's record. Sites can be allowed on screen only. See
[calls-design.md](../../roadmap/calls-design.md#calls-about-a-hubs-sessions).

## The Hub's folder

`~/.studio-hub` unless `--dir` says otherwise. It must belong to the user
and be closed to others (0700).

| File | Holds |
|---|---|
| `.env` | the configuration, and the keys for providers and services |
| `workspace.sqlite` | the kvgit store: sessions, the Hub's ID and name, checkpoints, the trash, app database logs |
| `databases/<id>/` | each app's database |
| `admissions.sqlite` | the request ledger, message text included |
| `schedules.sqlite` | pauses |
| `models.sqlite` | each session's model and auto-fold overrides |
| `pairing.sqlite` | the Hub's signing key, approved and revoked devices |
| `chatgpt.json` | the ChatGPT plan's sign-in |
| `browser/` | the Hub's own browser: its profile, with any sign-ins made there, and what it blocks |
| `memory.jsonl` | what the Hub and its browsers held, and each app test's size and session, for `cli.mjs memory`; the one before is `memory.old.jsonl` |
| `owner.sqlite` | the lock that keeps it to one process, freed even by a crash |

`serve` refuses a folder without a store, so a typo or a missing disk
can't start an empty Hub.

**Browsers are let go of** (`headless/browser-pool.mjs`). Chromium's
graphics process can keep gigabytes after the pages that used them have
closed. So the ones for `test_app` and for code close after five minutes
without a page, and are replaced when they hold over 1 GB with none open,
or 3 GB with some: new pages go to another browser, and the old one ends
with its last. `headless/memory.mjs` logs all of it. On a Mac it reads
`footprint`, since `ps` leaves out graphics memory.

## Security boundaries

- **Keys stay in the Hub's process.** None may go to a Spoke, a session,
  the agent's code, the ledger or a log. The `.env` is parsed without
  being put in the environment, and only the names the Hub knows are
  read.
- **A service's errors are rewritten** (`safeProviderError`). The history
  and the device get a status, never a body, which could echo a key or a
  request.
- **The Hub's browser holds real sign-ins,** in one profile for every
  session. A session's tabs load only the sites it was allowed, and that
  is what keeps it from the others. On a site it was allowed, an agent
  can do what the person can. So can anyone using a paired device, from
  its view of that browser.
- **A paired device acts as the owner.** There are no roles. Its own
  credentials are encrypted in IndexedDB, under a secret its page can
  read and a worker can't.
- **Generated apps** run on another origin and get only the ports for
  their own session. A database ID from the wire is a label. The grant
  comes from the Hub.

## Adding an ability

1. Build it for local Studio and add its name to `LOCAL` in
   `src/lib/abilities.js`.
2. Give it to the Hub in `headless/agent.mjs`, or in `sessions.mjs` when
   it needs the session. Or list it in `HUB_LACKS`, with what to tell the
   agent.
3. Share its text. Mark a passage that holds on one side only.
4. If it reaches the network, use the Hub's public fetch, which refuses
   private addresses. If it needs a key, keep it in the Hub's process.
5. Run `abilities.test.js`.

## Adding an operation

1. Add it to `operations` in `src/lib/hub/protocol.js`. An operation the
   Hub answers and nothing more needs no other line at either end. One the
   ports see to themselves is `own`, with a case in `PortHost` and a method
   on `RemoteHub`.
2. If it changes something, mark it `changes`, so it goes through the
   ledger. If it carries a secret or bulk data, keep it out.
3. Add the method to its service: its type in `port-host.js`, and what
   `headless/runtime.mjs` passes for it.
4. A new method in an old capability takes that capability away from
   Hubs that lack it. Give it a capability of its own, in `capabilities`,
   when older Hubs and Spokes should keep the rest.
5. Use it from `HubSession` or `HubSessions`, behind its capability.
6. Test the arguments and a Hub without the capability.

## Testing

`pnpm test` runs the unit tests, the Hub's included. It skips those that
need a browser.

`pnpm hub:check` runs every Hub check, on a build of its own, against
real Hub processes with a scripted model. Name some to run only those
(`pnpm hub:check app sessions`). It finds Chrome by itself.

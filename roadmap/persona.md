# A live persona: talking to the studio instead of typing

Status: proposed 2026-11-28, a proof of concept on `spike/persona-call`.
A live persona (Nuance Live: a voice and an animated face in a LiveKit
room) as another way into a session. The person talks with the persona;
it hands their requests to the session's agent and tells them what the
agent did, while the preview stays beside it. The chat stays, smaller.
[calls-design.md](calls-design.md) is the design it leads to.

## Why

The studio's loop is a conversation beside a preview: the person asks,
the agent works, the preview changes. Typing is the slowest part of it
when the person is looking at the preview and not at the chat. A voice
in front of the agent keeps them looking at what is being built, says
what the agent is doing while a turn runs, and lets them interject
without reaching for the keyboard.

Nuance Live is built for this split. Its persona talks in real time
and, when the person needs something done, hands the work off, keeps
talking, and says the result when it comes. A turn of the studio's
agent that runs for minutes is that kind of work.

## The pieces

- **The minter** (`minter/`): a local server whose one job is to mint
  Nuance session tokens. Minting needs the account's API key, which no
  page may hold, and Nuance's `POST /session-tokens` refuses every
  page's CORS preflight; the rest of the API (`POST /conversation`,
  the room) answers any origin. The studio is a static site, so the
  key lives on the person's machine and the page asks the minter for
  a token when a call starts.
- **The call** (`PersonaPane.svelte`, `persona-call.svelte.js`): the
  persona's video and captions where the chat was, with the composer
  and a strip of the agent's activity under it. Nuance's SDK is behind
  a channel (`nuance-channel.js`; see
  [calls-design.md](calls-design.md)'s seam).
- **The bridge** (`persona-bridge.js`): a hand-off becomes a message
  to the session (`ChatSession.say`, which makes it a note when a turn
  is running); the turn's progress becomes quiet context for the
  persona; the turn's answer becomes something for it to say.
- **The agent's side**: a primer section while a call is live, a `say`
  tool for what should be spoken, and a marker on each message that
  came by voice.

## Decisions

1. **The persona is a channel, not someone the agent works for.** The
   agent is told the person is on a voice call and an assistant speaks
   its replies to them in its own words. It writes for the person. Told
   it was talking to another agent, it drifts: more literal, less
   deferential, "please tell the user…".
2. **Client delegation, the person's words verbatim.** With `client`
   delegation a hand-off names no task, so the bridge sends the
   transcript since the previous hand-off, both speakers labelled.
   The agent reads what the person said and any clarifying back and
   forth, with no model in between rewording it. A `responses`
   delegation would put Nuance's backend model between them, with its
   own step limits; it is the one way to hand the persona images, so
   it stays the option for that.
3. **One fixed setup per purpose, kept by the minter.** A token fixes
   the persona's prompt and tools, Nuance reviews each new prompt and
   tool set against its policy, and an organization may have only so
   many new ones reviewed a day. So the setups are files beside the
   minter (`minter/setups/*.json`), the page asks for one by name, and
   what changes during a call (what the session is, what the agent is
   doing) goes in as appends. No page, and no agent code running on
   the studio's origin, can mint with a prompt of its own.
4. **Messages that came by voice are marked.** Each starts with a
   first line, `[via: voice call]`, as attachments are named on a
   first line. Sessions mix spoken and typed turns, and the marker
   says which was which through folds, undos and forks.
5. **What is spoken is its own channel.** While a call is live the
   agent of the call's session (never a delegate) has a `say`
   tool: plain English, no code, paths or long numbers, which it
   refuses saying why. Its reply stays whole, for the screen and the
   record. What it says answers the hand-offs its turn has taken,
   which end; said with none open, it is told all the same. A turn
   that ends without `say` has its reply's first lines spoken.
   The persona's appends hold 2,000 characters and are refused when
   they hold another script; a phone number in a tool result can end
   the call.
6. **The chat is demoted, not removed.** Exact text (an address, a
   name, a number) is easier typed, and typed words go straight to the
   agent with a note to the persona. The key, site and confirmation
   cards stay on screen: a key is never said aloud. And Nuance runs on
   shared capacity in preview, so a call can be turned away or end
   early; the chat is the fallback.
7. **The minter trusts only the studio's pages.** It answers on
   loopback only, refuses a `Host` other than its own (a rebinding
   attack's), refuses an `Origin` outside its list on every request
   (not only in its CORS answers), and mints only for a JSON body, so
   a page elsewhere can't post a form to it. It mints at most a few
   tokens a minute: the SDK asks for a new token on each retry after
   a refused start, and every token minted counts against the hour's
   limit. A request without an `Origin` is a local program (curl), as
   trusted as anything that can read the key's file.
8. **The studio asks the minter nothing until the person turns calls
   on.** Chrome asks before a public site reaches loopback; nobody who
   hasn't set up a minter should see that prompt.
9. **A call's transcript is written when it ends.** The workspace is
   had by one thing at a time, and a turn holds it for most of a call;
   the transcript is kept in the page during the call and written at
   hang-up to the session's plane (`calls/<id>`), as a title is: a
   turn running then commits it with its own.

## Slices

1. **This document and the minter**: the handler, a Node server for
   it, the builder setup, tests. A curl proves a mint with a real key.
2. **A bare call**: connect, captions, hang up, no bridge. Proves the
   microphone, the video and Chrome's loopback prompt from a dev
   origin.
3. **The bridge**: hand-off to `say`, turn's end to commentary,
   progress to thinking. The marker came with it: the bridge writes
   the message, and a session's title is the person's words in it.
4. **The agent's side**: the primer section, the `say` tool.
5. **The layout**: the persona in the chat's place, the composer and
   the activity strip under it; then the spike below.

## Found so far

- **The SDK asks for the microphone before it asks for a token,** so a
  call the browser refuses the microphone to mints nothing. It says the
  call failed before `connect()` rejects with why; the reason is the
  rejection's.
- **A dev origin reaches the minter without a prompt**: a page on
  `localhost` asking `127.0.0.1` is local to local, which Chrome doesn't
  ask about. Only a page on `agex.studio` would show its prompt.
- **The studio's CSP needs `wss:`.** The call's room is a LiveKit
  WebSocket, and a CSP `https:` source doesn't match `wss:` URLs, so
  `connect-src` refused it and LiveKit said only "could not establish
  signal connection: Encountered websocket error". The minter and
  Nuance's `POST /conversation` had both answered by then.
- **A real call works, and the persona hands off on its own.** Asked
  to build something, it said it passed the request on, and, with
  nothing answering yet, waited.
- **How the bridge settles what's open** (slice 3): a hand-off goes to
  the call's session (at first it went to the session being looked
  at; [calls-design.md](calls-design.md) bound calls to a session).
  The turn that takes its
  message (the one it starts, the one it reaches as a note, or the
  next when it came after that turn's last tool call) answers it; a
  turn that takes several answers the last with its reply and the rest
  with a line saying so. A turn that fails or is stopped ends every
  hand-off to its session, as it leaves what it missed with the
  person. Progress is a `thinking` line at most every 20 seconds; a key
  or sites asked for on screen are an `instructions` line at once.
  Checked against a real turn on the scripted model, not yet on a
  call.
- **The agent's side** (slice 4): the primer's voice section and
  `say` come and go together, for turns of the call's session while
  a call runs, on hold or not. On the scripted model, a `say` naming a path
  was refused, the next answered the hand-off, and the turn's end
  didn't speak again; a turn with no call has no `say`. Whether a
  real model uses it well is for a call to show.

## Open questions

- **Does a client hand-off wait as long as a turn runs?** Nuance says
  a backend tool call waits as long as the session lasts; it says
  nothing of a client hand-off, and a build takes minutes.
- **Can the persona see the preview?** In `client` delegation the only
  picture it gets is the person's camera track. The preview published
  as that track (the tab captured with `getDisplayMedia`) would let it
  react to what is being built; Nuance only describes a camera.
- **How chatty is progress?** Quiet context may be spoken in a pause.
  How much to send, and how often, is found by trying.
- **A call ends before a build does.** Calls are capped and spend
  credits; a session outlives many of them. Each call opens with a
  recap in appends (the session, the app, the last turns), never in
  the prompt, which would be a new setup to review.
- **Safari**, and Chrome's loopback prompt on a page served from
  `agex.studio`.

# Calls: talking to a session

Status: built, 2026-11-28, on Nuance Live and OpenAI GPT-Live. A first
spike ([persona.md](persona.md)) built a call with one service and
proved the hard part: a voice in front of the agent that hands it the
person's requests and says its answers. This document is the design
that grew from it: what a call is, how it starts and ends, what happens
as the person moves between sessions, how other services fit, and what
was measured on the way.

## What a call is

A call is a way of talking in a session, as the composer is a way of
typing in one: not a session of its own. The person talks while they
watch the preview; what they ask reaches the session's agent; what it
does is told back to them. Everything that lasts is the session's: its
record, its workspace, its history. A call's own memory is the voice
service's, and is thrown away when it ends.

The agent's turns run for minutes, so a voice wired straight to it is
silent while it works: no "got it", no "what's it doing?", no back and
forth. A second, fast model in front of it fixes that: it takes the
turns of the conversation and hands real work to the agent. Handling
interruptions is not what it adds; any voice pipeline can stop
speaking when the person starts.

## The shapes

Three shapes, each a step up from the last, all behind one seam (below):

1. **Direct.** Speech in and out on the agent itself: the person's
   words become a message (held to talk, or an open microphone), and
   what the agent sends through `say` is read out. Speaking while a turn runs is a note, as typing is. Speech
   to text and text to speech run in the browser (Whisper or Moonshine,
   Kokoro or KittenTTS, Silero for voice detection, on WebGPU): no key,
   no server. It is the baseline any front has to beat.
2. **A front.** A conversational model in front of the agent, which
   hands work off and talks meanwhile. Built from a speech-to-speech
   service (OpenAI's Realtime protocol, which xAI's voice API also
   speaks and Azure's Voice Live nearly does; Gemini Live), or from
   parts: speech to text, a small fast model on the person's OpenRouter
   key, text to speech.
3. **A face.** A front with an animated persona: Nuance Live; Tavus and
   Anam work the same way.

Local models fit the direct shape and the parts of a front, not its
brain: open full-duplex models (Moshi, NVIDIA's PersonaPlex, Nemotron
VoiceChat) need a GPU and a server of their own, and trail the hosted
ones as assistants.

## The seam

What the studio needs of a voice service, whichever it is:

- **Out of the call:** what was said, by whom, as it settles; and that
  the front handed something off, with an id.
- **Into the call:** quiet context (the recap, the person stepped
  away), progress on a hand-off, a spoken answer or a quiet close,
  something to say now (a key asked for on screen), something to tell
  unprompted.
- **Media:** the voice's audio, its video when it has a face, and the
  person's microphone, muted and unmuted.

| Service | A hand-off | Quiet context and progress | An answer |
|---|---|---|---|
| Nuance Live | `session.delegation.created` | `thinking` append, with the id | `commentary` append, with the id |
| OpenAI GPT-Live | the same, event for event | the same | the same |
| Phonic | `hand_off`, acknowledged immediately | `add_system_message` | `generate_reply` |
| OpenAI Realtime (and xAI) | a tool the model calls; it talks on while the call is pending | a conversation item, no reply asked | the tool's output, then a reply |
| Gemini Live | a tool call, non-blocking | a function response, `SILENT` | a function response, `WHEN_IDLE` |
| ElevenLabs Agents | a client tool, run in the page | `sendContextualUpdate` | the tool's return |
| Tavus | `conversation.tool_call` | `conversation.append_llm_context` | `conversation.echo` |
| Anam | a client tool | (its own model, or ours) | (its own model, or ours) |

**What the person hears.** Only `say` asks the voice to speak for the
session agent. Use it to answer a spoken question or offer a timely cue.
A final reply stays in chat, even if a hand-off started the turn. An empty
reply makes no announcement either. The front can still converse, greet
the person and handle Studio's prompts for permission or reports of failure.

**How a hand-off ends.** The bridge closes the ids the turn took and
cancels their progress timers. If the agent used `say`, only the latest
id carries its words. Further `say` calls work without an open request.
A late request waits for the next turn. A failed or stopped turn closes
all its session's requests and reports the problem once.

- GPT-Live and Nuance receive an empty `session.thinking.append` for each
  quiet close with its original delegation id. This asks for no speech and
  clears pending automatic acknowledgments across the session. The bridge
  owns completion. The service can still speak independently. See
  [GPT-Live client delegation](https://developers.openai.com/api/docs/guides/live-delegation#suppress-automatic-acknowledgments-while-tools-run)
  and Nuance's SDK documentation for `Conversation.append`.
- Phonic already received its `tool_call_output` when it handed off.
  The adapter drops the saved request without queuing a reply, including
  when the socket is reconnecting.

Where the front writes the request into a tool's arguments, the bridge
still sends the call's own words (the lines since the last hand-off),
and the arguments only as a hint: the agent reads what the person
said, not a model's rewording. The front's own reply to a hand-off ("I'll
get the builder on it") goes with it, not with the next: the bridge
waits a moment for that reply to begin and a few seconds at most for it
to end, so each message, and the chat's bubble of it, ends where its
request was taken.

What the spike built that is the studio's, not Nuance's: which session
a hand-off goes to, the lines it carries, following the agent's turns,
progress at most every 20 seconds, words made speakable, the `say`
tool, the primer's section, the `[via: voice call]` marker and the
title. What is Nuance's: the SDK, its events, the shape of its appends,
the minter's call to it, its words for a failed start. The seam is a
channel object with the calls above, and an adapter per service.

## Keys and servers

A server is needed only where a service refuses pages:

- **Nuance** refuses every page's request for a token, and its key is
  the account's: the local minter holds it and mints one per call.
- **OpenAI and Gemini** answer pages (probed from the studio's page,
  2026-11-28): with the person's own key in settings, beside their
  OpenRouter key, the page mints a short-lived token for each call and
  the live connection never carries the key. No server. (OpenAI's
  WebRTC offer answers pages with a valid key; a fake one's refusal
  carried no CORS headers, which is all the first probe saw.)
- **OpenAI's GPT-Live** answers pages too (`/v1/live/sessions`, checked
  with a real key and a page's `Origin`), but has no short-lived keys:
  the page starts each call with the person's own key, in that one
  request, and the call never carries it. Fine for the person's own
  key; a key that isn't theirs would need the minter. Its WebSocket
  takes no key a page can give, so a page uses WebRTC.
- **OpenRouter** has no live sessions: chat with audio in and out, and
  transcription. It can be a front's model, not a front.

## Decisions

1. **A call belongs to one session.** It starts in the session it was
   called from; its hand-offs go there, whatever the person is looking
   at; the call's band and chip name it. Browsing never changes it;
   only moving it does (decision 7).
2. **The session is the only state kept.** No service lets a call be
   paused and taken up again: Nuance's ends with it, OpenAI's lasts an
   hour at most, Gemini's can be resumed for a couple of hours after a
   dropped connection. So pausing is hanging up and resuming is calling
   again. The hand-off messages and the agent's replies are in the
   record already; what was said on the call besides is logged in the
   session at hang-up (`calls/<id>` on its plane), as a record to read,
   never state to restore.
3. **A call starts fast.** Its token, joining and face take seconds, and
   the recap is made meanwhile. The front greets the person at once,
   told a recap is coming and to say it is catching up: the pattern it
   follows with every answer from the agent.
4. **A call opens with a recap, never written down.** Facts from the
   code, always right: the session's title, whether a turn is running
   and what it is doing. Then, for a session with a history, a few
   sentences for a listener: what is being built, where it stands, what
   was last asked and answered, what is pending. It is one small
   request on the person's model, as a title is, over the latest
   fold's summary, the turns since and the end of the last call's log;
   not a turn, so nothing is committed and the workspace is not held.
   It is kept in the page for the session's head, so calling straight
   back costs nothing. A new session's recap is a fixed line.
5. **Work outlives a call.** A turn still running when the person hangs
   up stays in the session. The next call can cover it in the recap.
6. **Leaving the call's session puts it on hold.** The microphone mutes
   (what is said while looking at another session is likely about that
   one); the front is told the person stepped away, hears nothing, and
   should keep what it says short and ask nothing; it still tells its
   session's news. Coming back unmutes (unless the person had muted)
   and tells the front. A call on hold waits while its session works (a
   hand-off open, a turn running, a delegate working), so it can tell
   the news when the work ends, however long it takes; once all has been
   quiet on hold for a while (15 minutes by default, counted from when
   the work ended), it hangs up: calls are paid by the minute and
   capped.
7. **One call at a time; moving it is explicit.** Calling from another
   session while a call runs offers to move it there or keep it. Moved,
   the front is told the person moved and given the new session's
   recap. New hand-offs go there. Spoken updates from the old session
   include its name. Deleting the call's session ends the call.
8. **The chat stays.** Exact text is easier typed; what is typed during
   a call goes straight to the agent, and the front is told. The key,
   site and confirmation cards stay on screen, and a key is never said
   aloud. While the design settles, the whole chat stays in view, so
   the person sees what the front sends and what comes back.
9. **One face slot.** A service with video fills it with its persona; one
   without fills it with a mark that moves with the audio: a pulse with
   the person's voice while listening, a shimmer while a hand-off is
   open, motion with the voice while speaking, dimmed on hold. A picture
   can sit at its centre.
11. **A voice's name belongs to its call.** The next call may be another
    service or voice, so nothing a session keeps names one: a hand-off's
    message labels its lines `Person` and `Voice`, and the primer
    explains them in any session that has heard by voice, call or no
    call (delegates too, whose history holds them). Within a call, whose
    voice can't change, the voice goes by its own name: its prompt ("You
    are Meridian"), the primer's call-time part, `say`, and the chip and
    captions. Nuance's is its setup's persona (Mira); OpenAI's, the voice
    chosen. The chat shows a voice message as what the person said; the
    voice's side, between their words, is folded behind a toggle on the
    message's label, quieter when opened.
10. **The service is chosen in settings.** Settings has a Calls section:
    calls on or off, then one tab per
    service, the chosen tab being the one calls use. Each holds its own
    options and a Check that tries them: Nuance's minter address (and
    the setups it offers); OpenAI's and Gemini's key, model and voice,
    each key kept in the browser as the OpenRouter key is and checked
    by minting a token; the direct shape's speech models (downloaded on
    first use, their size shown), its voice, and holding to talk or an
    open microphone. Under the tabs, what every service shares: how long
    a hold lasts, whether news is told on hold, whether sites can be
    allowed by voice.
12. **The voice hears of every ask on screen, as it opens.** Whatever
    the session's agent asks the person (a key, sites, a step to
    confirm, a handoff, whether to go on in the browser), the call hears
    it from the page's one queue of asks and tells the voice what waits
    and where, whatever started the turn.
13. **Sites can be allowed out loud, if the person chooses** (a Calls
    setting, off by default). The studio judges the person's own settled
    line, never the voice or the agent: it must name each site it
    allows, with a verb that allows, and neither negate nor ask; only
    while the session is in view, and not over the voice's own words
    (which may be heard back). The band shows what was allowed, with
    Undo for 15 seconds; a hand-off that only carried the answer is
    answered without the agent. Keys, steps to confirm and handoffs stay
    on screen: a misheard yes there can't be taken back.
14. **The agent changes what the person sees** while they're on a call:
    `view` shows the chat alone, the app beside it, or the app full
    screen, when they ask and when it has made something they can't
    see yet. It changes only the session in view. The layout is the
    page's (`layout.svelte.js`), shared by the header, Esc and the tool.
    Neither front can call a function of the studio's itself (client
    delegation hands everything off), so a view asked for by voice is a
    builder turn; a fast path in the bridge, for a line that only asks
    for a view, is for later if that turn feels slow.

## What it looks like

- **The call band**, above the session: the face slot, the captions,
  a microphone that toggles mute, and Hang up. The captions are what
  was said, either side; what the studio told the front (the recap,
  progress, answers, instructions) is kept in the session's record of
  the call, not shown. They follow the latest words unless the person
  scrolls up to read. Sites allowed out loud show there, with Undo.
  Hanging up closes it (the session keeps the call); a
  call the studio or the service ended stays, saying why, with Call
  again and Close. On a phone or a window short of height it is a
  strip: a small face, the latest couple of lines, the controls.
- **A chip where the band isn't**: in the header while the person looks
  at another session ("On hold · Clock app", with Back, Move here and
  Hang up; on a narrow screen, where the session list is a closed
  drawer, it is the only sign), and in the app's bar while the app's
  pane is on its own (full screen, or a phone's app pane), where the
  header and the band step aside: "On a call with Sabrina",
  the microphone and Hang up, or on hold, Back and Move here. A call
  that ends there says why, with Call again and Close. In the call's
  own session the band has the controls, and the header has no chip.
- **A phone mark in the session list**, after the title of the call's
  session: the accent colour while live, muted on hold. Its row opens
  the session, which takes the call off hold.
- **The call button**, beside Send: the phone starts a call as the last
  one was, and the arrow next to it opens the service and voice. It shows
  whenever there is a key to call with: the Hub's, or on this device the
  OpenAI key in **Settings → Calls** and those of a paired helper. (Until
  2026-12-22 it was in the header, behind a switch in the settings.)
- **Later:** the face in the chat's place, with the activity and the
  composer under it (the first spike's parked layout).

## Plan

1. **Calls belong to a session** (done): the
   call's session, hold on leaving it (muted, the front told), the
   chip, the mark in the list, move or keep when calling from
   elsewhere, the hold timeout, the front's notes in the captions
   (taken out again once calls settled: the record keeps them). The
   chip offers the move (Move here) rather than the call button, which
   shows only when no call runs. On a phone's header it fits only the
   phone, Back and End: the muted phone says it holds, and moving waits
   for a wider screen. In a phone's app bar it says only "On a call" or
   "On hold", words that give way to the controls when the bar is full.
2. **Starting fast** (done): the greeting at
   once, the facts, the recap and its cache (`call-recap.js`). A recap
   in time is told with the greeting; a late one as a note and an
   instruction to tell it, unless the person has started talking; a
   failed one, an instruction to say the front couldn't catch up. A
   moved call is told it moved, then given the new session's recap.
   Without a model (or on the scripted one) the recap is the person's
   last request and the agent's last words.
3. **Calls end and the session remembers** (done): the call's log at
   hang-up, work outliving a
   call, the recap reading the last call's end. The log is on the
   session's plane (`calls/<id>`, the latest's id at `calls/last`),
   not a file: the agent's code and tools never see it, and commits,
   forks and undos carry it. A moved call leaves its part in the
   session it left. The bridge follows the call's session from the start
   and passes what the person types to the front (decision 8).
4. **The seam** (done): the channel object
   and a Nuance adapter; the minter's setups name their service;
   Settings → Calls with its tabs, Nuance's the first. `calls.js` holds
   the channel's terms: its events (words heard and said, a hand-off,
   the call's course) and the six notes the studio sends (context,
   progress, a quiet close, an answer, something to tell, something to
   say now).
   `nuance-channel.js` maps them to Nuance's events and appends, and
   holds its words for a failed start or an end; `call-services.js`
   lists the services. Nuance's SDK (with LiveKit, a few hundred
   kilobytes) loads only as a call on it connects: the service is
   known without it (`nuance-service.js`), and its channel is deferred
   (`deferredChannel` in `calls.js`). The call, the bridge, the transcript and the
   views name no service. Of the shared settings, the hold time came
   now; news on hold waits for a service that can use it.
5. **A second front** (done): OpenAI's Realtime protocol on the
   person's key, minted
   in the page, with the moving mark and its settings tab
   (`openai-channel.js`, `VoiceMark.svelte`). The microphone is asked
   for first, then a short-lived key is minted (`client_secrets`) for a
   session carrying the persona's instructions, input transcription and
   one tool, `hand_off`; the call is WebRTC to `/v1/realtime/calls` on
   that key alone. A hand-off is a `hand_off` call, left pending while
   the builder works (the realtime models' async function calling) and
   answered with its output. Other notes are system messages. What
   should be spoken asks for a response at the next opening: not while
   the person speaks, nor while a response is under way. The mark reads
   both directions' audio with the Web Audio API.
   Realtime was dropped once GPT-Live proved the better front (below):
   its adapter (`src/lib/openai-channel.js`) is in the history of the
   pull request that brought calls in, and a saved choice of it falls
   back to the first service. Reasons that
   could bring it back: a key without GPT-Live access, xAI's voice API
   (which speaks Realtime's protocol), or a voice that should see
   images, which GPT-Live's can't.

   **OpenAI's GPT-Live** came after it (`live-channel.js`), and is the
   better front (below). It speaks client delegation's protocol, as
   Nuance does: the two adapters share `live-protocol.js`, and the
   bridge is unchanged. The page starts the call on the person's key,
   WebRTC to `/v1/live/sessions`; the greeting and recap go as appends
   once `session.started` comes. Its transcripts have no ends, so a
   speaker's words settle on a pause (1 s for the person, 1.2 s for the
   persona; within a turn its deltas come under half a second apart).
   Its settings tab checks the key with an empty offer, which GPT-Live
   refuses after checking the key and model, so nothing starts. Its
   prompt follows OpenAI's template for GPT-Live (backchannel,
   interruption and delegation policies, the builder as its one backend
   tool). The bridge drops the person's filler words ("uh", "um",
   "hmm") from a hand-off's lines, on every service: the agent gets
   what they asked, not how they paused.
6. **Direct**: speech in and out in the browser, the baseline, with its
   tab.
7. **Later**: Gemini Live; a front built from parts on OpenRouter; the
   layout with the face in the chat's place; showing the front the
   preview.

## GPT-Live against Realtime

Measured 2026-11-28 from Node over WebSockets, one scripted
conversation on each (the person's side speech synthesized and streamed
at real-time pace, the builder's notes sent on cue): a build request, a
progress note and "what's it doing?", the answer, a correction spoken
over it, small talk, "change it", and a second request while the first
was pending. Two runs of the main script and four of the second request
on each.

- **Both** answered in about a second, stopped when spoken over and
  handed off the correction, told an answer within half a second, and
  kept out of small talk.
- **GPT-Live** handed off within a second of the person stopping, before
  its own transcript of them was done; Realtime after saying it would,
  two or three seconds on. GPT-Live's replies were short ("They're
  writing the timer's page right now."); Realtime's padded, with
  suggestions nobody asked for.
- **A second request while the first ran**: Realtime refused one ("I
  can't send an update mid-flight") and refused "change it" twice;
  GPT-Live once said the pending one was done, inventing how it worked.
  One sentence in each prompt fixed both, in every run after: each
  request is its own task, hand off new ones while others run, never
  say one is done before its own answer. Every service's prompt has it
  (Nuance's setup too, which Nuance reviews again on its next mint).
- **Cost**: about 4¢ for 50 seconds of talk on GPT-Live ($0.05 a
  minute), about 10¢ on Realtime (most of it its own speech, $64 per
  million audio tokens). Silence costs Realtime next to nothing and
  GPT-Live its minute rate, or $0.02 on standby.

What it didn't cover: WebRTC in a browser, a real microphone, playback
(over a WebSocket the server doesn't know what was heard), and more
than a handful of runs.

## GPT-Live in a browser

Measured 2026-11-28 with the studio's own `liveChannel` over WebRTC in
the studio's page, its session request sent on through a loopback relay
that added the key (so the page never held it), the person's side
synthesized speech played into the microphone track:

- **A call works end to end**: started in under a second, greeted,
  handed off, told the answer and answered "what's it doing?" from it.
- **The timeline runs on the microphone.** Appends are delivered along
  the session's timeline, which input audio drives: a microphone track
  sending nothing (a Web Audio destination with no source) left the
  greeting, a `tell` and an instruction all unspoken, each failing at
  close with `context_injection_incomplete`. With a noise floor, as a
  real microphone has, all three were spoken. A muted track still sends
  silence and keeps it running: an answer and a `tell` sent while muted
  (as on hold) were both spoken.
- **Standby** (`wake_policy: speech`, `idle_timeout_s`, WebRTC only;
  `session.update` can't change either once started):
  - the greeting, asked for at once, is spoken;
  - it pauses that many seconds after the last transcript, and wakes
    within a second of the person speaking;
  - an open hand-off keeps it awake: 16 quiet seconds with one open and
    a 5-second timeout, no pause; it paused 5 seconds after the answer
    was told;
  - once paused, nothing sent is spoken until the person speaks: not a
    `tell`, not an instruction (`response.create` is for Responses
    delegation only). A held `tell` was folded into the reply to the
    person's next words.

  So standby saves only on stretches with nothing in flight ($0.02 a
  minute instead of $0.05), and on those the voice can't speak up on
  its own: news the builder tells unprompted (`say` in a turn the
  person typed), or a recap that comes after the greeting, waits for
  the person.

## Phonic

A third service, measured 2026-11-29 (`phonic-service.js`,
`phonic-channel.js`, `pcm-audio.js`, the helper's `minter/phonic.js`;
user docs in `public/docs/calls.md`): Phonic's speech-to-speech model
over a WebSocket, billed by the minute. A real call on it went well.

- **Keys: the helper mints, the page connects.** Phonic's REST API sends
  CORS headers to `https://phonic.ai` alone (not localhost, not its own
  subdomains), so a page can't mint a session token on a key, as it
  does for GPT-Live. Its conversation socket takes any origin, with
  `?session_token=` (or `?jwt=`, `?conversation_token=`); an API key
  only goes in a header, which a browser can't set on a socket. So the
  helper holds `PHONIC_API_KEY` and mints a token per call (`POST
  /phonic/token`, behind pairing), and the page opens the socket with
  it. The token is checked only as the socket opens: a call outlasts
  it. Audio never passes through the helper.
- **The seam maps nearly one to one.** The voice's one tool, `hand_off`,
  is defined inline as an `async` `custom_websocket` tool, answered at
  once ("the builder has it"); quiet context and progress are
  `add_system_message`; an answer, a `tell` and an instruction are
  `generate_reply` with a system message; the person's words arrive
  word by word (`input_text`), and the voice's with its audio chunks,
  paced as it speaks. Hand-off latency was low: the tool call came as
  the person's last word did, and the voice spoke 50 ms later.
- **Audio is raw PCM**, base64 in JSON, both ways: the page sends 16-kHz
  PCM16 in 20-ms chunks (Phonic refuses more than 40 ms), all the time,
  silence included, or the socket closes after a minute
  (`websocket_timeout_sec`); a muted microphone sends silence. Phonic
  sends 24-kHz audio all the time too, silence between replies: about
  60% of a test call's chunks were silent, so "still playing" counts
  only chunks with sound.
- **`generate_reply` cuts the voice off** mid-sentence (and a second one
  cuts the first's reply), so replies the studio asks for are held
  until the voice and the person are quiet, the voice's last sound has
  played, and any reply of its own that is due (after the person spoke
  or a hand-off came) has begun.
- **The voice hands off on its own.** Greeting with a recap of a request
  that failed, it handed the request off again, unasked, whatever its
  prompt said. So a reply the studio asks for can't hand off: the tool
  is taken away for it (`update_tools_subset`, which takes an inline
  tool's name) and given back as the person starts speaking, and the
  reply's request says it can't hand off, or it says it will anyway.
  With both, it offered ("would you like me to pass that along
  again?"), and the person's "yes, and make the header blue too" was
  handed off as one request.
- **Talking over the voice** stops it at once (`interrupted_response`,
  which carries what it had said), and it answers the new words.
- **Price**: $0.07 a minute on Starter ($0.065 on Pro, with a $200
  monthly minimum), no per-token charges, so a long call doesn't cost
  more per turn as its context grows (what kept Gemini Live out), and
  silence past 10 seconds bills at 95% off: the quiet while the builder
  works is nearly free. `no_input_end_conversation_sec` is raised to an
  hour, or Phonic ends a call after three quiet minutes.
- **Not yet tried**: echo with speakers (the page plays through Web
  Audio, not WebRTC, so the browser's echo canceller may not have the
  voice as its reference); resuming a dropped socket (written, with
  `reconnect_conv_id` on a fresh token within Phonic's 30 seconds, but
  not exercised); a real builder's minutes-long hand-offs; voices other
  than Sabrina; Safari.

## Calls about a Hub's sessions

On the Hub's sessions the call is the same (`PersonaCall`, the bridge, the band and
chip). The audio stays between the device and its service, and the rest
goes to the Hub (`headless/calls.mjs`, `hub/hub-calls.svelte.js`):

- **The Hub starts the call** on a key it keeps. For Phonic and Nuance
  Live it mints a token, as the helper does. GPT-Live has none, so the
  device's WebRTC offer goes to the Hub, which sends it to OpenAI and
  returns the answer. The Hub builds the session too, so a device
  chooses only its model and voice. None of these are mutations, so
  they stay out of the request ledger, and an offer is never sent twice:
  each starts a call.
- **It says which services it has keys for** (`callServices`), and the
  settings list those. An earlier Hub, without the `voices` capability,
  has Phonic alone. A service's refusal keeps its status and code, never
  its words, which could quote the key.
- **A hand-off is a message**, sent under one request ID however often
  the connection drops. Its session's turns are followed whichever
  session shows. After a drop the bridge settles any hand-offs that
  ended in the meantime from the record, without reading replies aloud.
- **`say` and `view` reach the device over a port** it holds open while
  the call is about the session. A turn has them if the port is open as
  it starts. The port closes with the connection, and the agent is then
  told that nothing was said. The latest device on a call takes over.
- **The Hub makes the recap and keeps the call**, on the session's model
  and in its workspace. A call that ends offline is kept once the Hub is
  back, if the page is still open.
- **Sites are allowed on screen only.** The Hub can't take one back, so
  an undo would have nothing to do.

## Open questions

- **How long a hand-off waits.** Nuance says nothing of how long a
  client hand-off waits for its answer, and a build takes minutes.
- **What is said on hold.** Whether news waits until the person is
  back, and how long a hold lasts before the call ends.
- **How chatty progress is**, and whether the recap's few sentences are
  the right size, are for calls to show.
- **The recap's model.** The person's model, as titles use, or a cheaper
  one for speed.
- **Calls in two tabs.** One tab's call, told to the others
  (`BroadcastChannel`), which offer to take it over.
- **Showing the front the preview**, as the camera's track: only some
  services take video in, and Nuance checks the camera for a face.
- **Safari.**
- **GPT-Live's standby**: worth it only if idle stretches are long and
  held news is acceptable (above). If taken, a long timeout (60
  seconds), and the call shown as standing by, so the person knows to
  speak.
- **A hold through a long build** (deferred 2026-11-28). Waiting on the
  builder bills at the active rate, and nothing but speech wakes a
  paused session. What would save it: close the GPT-Live session after
  a quiet stretch on hold while the builder works, keeping the call in
  the studio, and start another when news comes (the news in its
  opening developer message, so it speaks first, and the call's lines
  as text history) or when the person comes back. Each start bills at
  least 15 seconds. The costs: no one listens while it's closed (a
  resume button, or speech detected in the page with the first words
  kept), and hand-offs still open don't carry into the new session.

## References

- OpenAI: [Realtime with WebRTC](https://developers.openai.com/api/docs/guides/realtime-webrtc),
  [async tool calling](https://developers.openai.com/api/docs/guides/async-tool-calling),
  [conversations](https://developers.openai.com/api/docs/guides/realtime-conversations)
- Gemini: [Live API tools](https://ai.google.dev/gemini-api/docs/live-tools),
  [session management](https://ai.google.dev/gemini-api/docs/live-api/session-management)
- xAI: [Grok Voice Agent API](https://x.ai/news/grok-voice-agent-api)
- ElevenLabs: [client tools](https://elevenlabs.io/docs/eleven-agents/customization/tools/client-tools),
  [JavaScript SDK](https://elevenlabs.io/docs/agents-platform/libraries/javascript)
- Tavus: [interactions](https://docs.tavus.io/api-reference/interactions-protocol)
- Anam: [custom LLMs](https://anam.ai/docs/personas/llms/custom-llms)
- OpenRouter: [audio](https://openrouter.ai/docs/features/multimodal/audio)

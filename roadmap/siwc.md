# The agent on a ChatGPT plan: Sign in with ChatGPT

Status: a spike, 2026-11-28, on `spike/siwc`. Not adopted. The question
was whether the studio's agent can run on a person's ChatGPT Plus or
Pro plan through OpenAI's Sign in with ChatGPT (SIWC), with no API
key, and what it would take.

**The short answer: yes, with a local helper doing both halves.** A
real sign-in, the plan's model list and real agent turns (the
studio's own tools, several steps, reasoning carried between them) all
worked from the studio's page. But the page can't talk to OpenAI with
a plan's token: OpenAI's answers to it carry no CORS headers. So the
helper doesn't only receive the sign-in (which SIWC requires anyway);
it also has to carry every model request. And it has to carry them
over a WebSocket: the plan route caches prompts only within one
WebSocket connection, never over HTTP, and an agent that resends its
whole history every step is only viable with that cache. With a
WebSocket per session, 91% of a real session's input came from the
cache.

## How it works in the spike

- **The ChatGPT helper** (`minter/chatgpt.js`, run by
  `minter/chatgpt-serve.mjs` as `pnpm chatgpt`, on
  `http://127.0.0.1:8792`). A sibling of the minter with the same
  trust model. It answers only its own `Host`, only the studio's
  pages' `Origin`s, and only JSON bodies. It does:
  - **Sign-in.** OAuth with PKCE and dynamic client registration: the
    first sign-in sends `client_id=dynamic_agent_client`,
    `agent_name_hint=agex studio` and this install's
    `ext_agent_host_id` (a `urn:uuid:`, made once and kept). The
    redirect is `http://127.0.0.1:8792/auth/callback`. The helper
    checks `state`, exchanges the code with the issued client id
    (`oaiapp_…`, kept before the exchange so a failed code doesn't
    register a second client), and verifies the ID token. It checks
    the RS256 signature against OpenAI's JWKS (Web Crypto, no
    dependency), plus issuer, audience, expiry and nonce. It also
    checks that `chatgpt.tokens.use.direct` was granted.
  - **Credentials** in `~/.config/agex-studio/chatgpt.json`, mode 0600
    in a 0700 directory, written whole (temporary file, renamed).
  - **Refresh**, serialized (the refresh token rotates), when a token
    has under 5 minutes left. The rotated refresh token is written
    before anything else can fail.
  - **The two routes plan usage takes**, forwarded with the token:
    `GET /v1/models`, and `POST /v1/responses`, whose body it reshapes
    (`planBody`, below). The stream comes back as it arrives, with the
    CORS headers for the studio's page. Neither the access token nor
    the refresh token ever reaches a page. `POST /chatgpt/token` hands
    the access token only to a request without an `Origin` (curl, a
    script), never to a page.
  - **A WebSocket to OpenAI per session** (`minter/chatgpt-ws.js`).
    The page names its session (`x-agex-session`), and the helper
    sends that session's requests as `response.create` events on one
    connection to `wss://api.openai.com/v1/responses`, relaying the
    events back as SSE. A plan caches prompts only within one
    connection (below). Details:
    - one request at a time per connection;
    - a connection is replaced before OpenAI's 60-minute limit, closed
      after 30 idle minutes, and at most 16 are kept;
    - a page that goes closes its connection, which stops the response;
    - a connection that won't open sends the request over HTTP,
      uncached.
  - **Sign-out**: revokes the refresh token at OpenAI's revocation
    endpoint and forgets the tokens. The registration and host id stay.
- **The page** (`src/lib/chatgpt-plan.js`): the AI SDK's OpenAI
  Responses model (`@ai-sdk/openai`, pinned at 4.0.94, the release on
  the same `@ai-sdk/provider` as the studio's Anthropic provider) with
  its base URL at the helper's `/v1`. Every call goes with
  `store: false`. That makes the SDK send past reasoning whole (its
  encrypted content) instead of as a reference to a stored response.
  agex-ts's `AiSdkProvider` drives it like any other model.
- **The reshaping** (`planBody`, in the helper so any client gets it):
  - `store: false` and `stream: true`, whatever was asked;
  - the fields plan usage refuses dropped (`temperature`,
    `max_output_tokens`, `previous_response_id`, …);
  - system items become developer ones, where they stand. The opening
    developer message is part of the prefix the prompt cache keeps;
    top-level `instructions` come after the input from GPT-6.2 on, and
    are never cached;
  - top-level function tools are grouped in one namespace (`tools`),
    and a past call to one of them names it.

  The AI SDK already sends developer-role system text for GPT-6
  models, and adds `include: ["reasoning.encrypted_content"]` once it
  knows `store` is false.

## What the spike found

Checked against the live service on 2026-11-28, with a ChatGPT plan
account.

- **Sign-in works as documented.** The authorize endpoint took the
  dynamic registration, the consent screen named "agex studio", the
  callback carried the issued client id, and the token response
  granted
  `chatgpt.tokens.use.direct email offline_access openid profile resource.invoke`.
  The access token lasts an hour.
- **A token can only be refreshed in its last minutes.**
  `earliest_refresh_at` came back 54 minutes after issue, so a refresh
  is possible only in the token's last 6 minutes. The helper refreshes
  inside that window. A live refresh at 01:06 UTC worked: the access
  token, the refresh token and the ID token all came back new. The new
  ID token verified as the same account, the scopes were kept, and the
  next earliest refresh was again 54 minutes out.
- **No CORS for plan tokens.** `api.openai.com` answers every
  preflight with `access-control-allow-origin: *`, and an
  unauthenticated request too. But an answer to a request carrying a
  plan's token has no `Access-Control-Allow-Origin` (only
  `access-control-allow-credentials: true`): the model list, a stream
  and an error alike. Chrome blocks the page from reading them ("No
  'Access-Control-Allow-Origin' header is present"), for
  `localhost` and, by the same headers, for `agex.studio`. That is why
  the helper carries the requests.
- **The models.** The list is the Codex app's catalog: twelve models,
  ten meant for a picker (`visibility: "list"`): GPT-6.2-Sol,
  GPT-6.2-Astra, GPT-6.1 Terra, GPT-6.1-Sol, GPT-6-Astra, GPT-6-Sol,
  GPT-6-Luna, GPT-5.6-Sol, GPT-5.6-Terra and GPT-5.6-Luna (two more
  hidden). Each has a `context_window` (500K or 272K) and
  `input_modalities` (text and image for all of them). The 5.6 models
  say they retire on 2026-12-23. The catalog also carries Codex's own
  settings (`shell_type`, `apply_patch_tool_type`, …), which the
  studio can ignore.
- **A real agent turn works.** The studio's own agent, on
  GPT-6.1-Sol, with its nine tools in the namespace: it wrote a file,
  ran code and a command, and answered correctly. A second message in
  the same session worked too, the earlier turn's calls and outputs
  carried whole. With thinking at High, a `reasoning` item (about 2.9
  KB encrypted) went back in the next step's input and was accepted:
  reasoning round-trips under `store: false`. The stream starts in
  about 0.6 s.
- **What the route enforces today, against what the docs say.**
  `temperature` is refused (400, `{"detail":"Unsupported parameter:
  temperature"}`), and so is `store: true`
  (`{"detail":"Store must be set to false"}`). But `max_output_tokens`,
  a system-role item and a top-level function tool were all accepted,
  though the docs list each as refused. The helper follows the docs:
  a preview may tighten.
- **Errors before a stream aren't the API's usual shape:**
  `{"detail": "…"}`, not `{"error": {…}}`. The streamed answer has no
  `Content-Type` (the helper adds `text/event-stream`) and no
  `x-request-id`.
- **Prompt caching works only over a WebSocket.** With
  `store: false` and no `previous_response_id`, every step of a turn
  sends the whole history again, so caching decides what a session
  costs. Over HTTP, the plan route caches nothing:
  - Every request reported `cached_tokens: 0` and
    `cache_write_tokens: 0`, byte-identical repeats included. That held
    on GPT-6.2-Sol, GPT-6.1-Sol, GPT-6-Luna and GPT-5.6-Sol, at 6K and
    52K tokens, with or without a `prompt_cache_key`.
  - The caching controls the regular API offers these models are
    refused: `prompt_cache_options` and `prompt_cache_breakpoint` both
    answer "not supported on this model".

  Over the Responses API's WebSocket mode (`wss://api.openai.com/v1/responses`,
  the plan's token as the bearer), caching works, but only within one
  connection:
  - A repeat on the same connection read 7,424 of its 7,625 input
    tokens from cache.
  - A new connection started cold, even while the first was still open.
  - An agent-shaped run on one connection (a growing history of tool
    calls, the whole history resent each step, no
    `previous_response_id`) read the previous step's entire input from
    cache every step: 0, 36, 61, 72 and 77% of input over five steps,
    and rising with the history.
  - Cache writes were never reported.

  A connection lasts at most 60 minutes, and its cache goes with it.
  The catalog marks every model `prefer_websockets: true`, presumably
  how Codex talks to it.
- **With a WebSocket per session, the studio's agent is cached.** The
  agent turns earlier in this list went over HTTP, uncached. After the
  helper moved each session onto a connection of its own, two real
  turns ran in one session on GPT-6.1-Sol (build a small app, then
  change it):
  - The first step was cold (a new connection). The second read 50%
    from cache: step one had brought in about 8.5K new tokens. Every
    step after read 96 to 99%.
  - The second turn's first step read 99%, its connection kept from
    the first turn.
  - Across both turns' 16 model calls, two small title calls among
    them, 235,136 of 257,117 input tokens came from cache: 91%.

  A session pays in full only for what's new, plus one cold step per
  connection: the first, after 30 idle minutes, and once an hour. One
  question stays open: whether cached tokens weigh less against a
  plan's limits, as they cost less on the API (0.05× for GPT-6.1-Sol
  and 6.2). The plan doesn't say; ChatGPT's usage page shows only
  percentages.
- **Agent code can reach the helper.** Code the agent runs executes
  in the world's worker, on the studio's origin, with the network's
  `fetch`. Asked to read `http://127.0.0.1:8792/chatgpt/status`, it
  got the answer. To the helper it is the page. So a session's code,
  a prompt-injected agent's included, could run prompts of its own on
  the plan, or sign the person out. It could never read the tokens.
  The minter has the same exposure for call tokens. See the open
  decisions.

## The access mode in Settings → Model

The spike adds a third service, **ChatGPT plan** (`accessMode:
"chatgpt"`, the model in `chatgptModel`):

- While the helper isn't answering: run `pnpm chatgpt`, and why it's
  needed.
- Not signed in: **Continue with ChatGPT** (OpenAI's label), which
  opens OpenAI's sign-in in a tab. The settings notice the helper's
  status change when it's done.
- Signed in: the account, **Using ChatGPT plan** and a **Manage
  usage** link to `chatgpt.com/settings/usage` (OpenAI's UI guidelines
  ask for both), and a model picker from the plan's list, with each
  model's context window.
- Thinking applies as for any model.

Left for an adopted version:

- a sign-out button (the helper's route exists);
- the one-time "You're using your ChatGPT plan" notice the
  guidelines ask for;
- a usage-limit error (`subscription_sharing_usage_limit_exceeded`,
  429, documented but not provoked here) shown with **Manage usage**
  as its action;
- the `{"detail"}` errors put into words;
- the context window feeding the fold budget and the context meter,
  as OpenRouter's catalog does;
- vision taken from `input_modalities`;
- the OpenRouter key for web and media, as the custom endpoint offers
  it (the spike doesn't show it);
- the helper's URL as a setting.

## The cost of the helper, against the interest form

Today a person who wants their plan in the studio has to:

1. have Node 22 or later and the studio's repository (the helper lives
   in it), and run `pnpm chatgpt`, keeping it running while they use
   the studio;
2. allow Chrome's prompt the first time agex.studio reaches their
   machine (a page on `localhost` doesn't ask). The studio's CSP
   already allows `http://127.0.0.1:*`;
3. sign in once. The refresh token lasts 30 days and each refresh
   renews it, so a helper that runs at least monthly stays signed in.

An OpenRouter key is a paste. So this is for people who already run
something locally (the minter, a local Meridian), not a first-run
path. What would bring the cost down: one helper for the minter and
ChatGPT (one process, one port), published so that one `npx` command
runs it without a clone, and optionally a login item so it's always
there.

**The interest form** is OpenAI's path for "a paid or remotely hosted
app". The docs offer plan usage without it to open-source tools and
personal projects that run locally. The studio is open source and
free, and its requests leave the person's own machine through their
own registration. But its page is served from agex.studio. Whether
that counts as remotely hosted is OpenAI's call, and the form is how
to ask. Approval alone wouldn't remove the helper, though:

- Hosted partners get the website flow: a registered redirect, and a
  code exchanged by the partner's server.
- The plan route sends no CORS headers, so a static page would still
  need something outside the browser for every request: the
  person's helper, or a server of the studio's own. The studio has no
  server, and one would see every person's tokens and conversations.

The form is worth sending for both questions: whether agex.studio
qualifies, and whether a public client (PKCE, an `https` redirect to
agex.studio) with CORS on the plan route is possible. That would make
the helper unnecessary.

## What stays off a plan

- **Apps' model calls.** An app's agent tasks and `agex.model()` run
  on the viewer's model. On a plan, that would be someone else's code
  (a bundle, a published link) spending the person's plan, under the
  studio's registration, inside limits the whole studio shares. The
  spike refuses them on a plan (`ON_PLAN` in `app-tasks.svelte.js`)
  before asking the person or metering anything.
- **Voice calls.** Plan usage takes no audio input, so GPT-Live calls
  keep the person's OpenAI key, and Nuance calls the minter. A call's
  recap is text about the person's own session, and can run on the
  plan.
- **Image generation**, which plan usage doesn't offer: `media` stays
  on OpenRouter, and so does `web`. Hosted web search on the plan is
  "subject to model and account/workspace policy", untested here.
- What runs on the plan: the session's agent, its delegates, and
  tasks its own code defines (`agex.task`): all the person's own agent.

## Open decisions

- **Keep agent code from spending the plan.** The helper can't tell
  the page from the agent's code. Options:
  - a pairing secret the page keeps in `localStorage`, which a
    worker can't read, sent with every request (it has to stay out of
    IndexedDB, which a worker can read);
  - the world refusing loopback addresses in its `fetch` (code has
    other ways out: `XMLHttpRequest`, `WebSocket`, `import()`);
  - running agent code on an origin of its own.

  The first is cheap and covers the minter too.
- **One helper or two.** The spike keeps the ChatGPT helper beside
  the minter, so as not to touch the calls work in flight. Adopted, it
  belongs in the minter's process.

## Recommendation

Adopt it as a fourth service for people running the local helper, not
as a way to start on agex.studio. It works, and for someone who
already has a plan it replaces paying per token. In order:

1. Keep the WebSocket per session the spike built. Without it, every
   agent step bills its whole history uncached, and the plan isn't a
   viable model. Then measure on ChatGPT's usage page what a typical
   session spends, against a Plus plan's five-hour limit.
2. Fold the helper into the minter (one `pnpm helper`, one port) and
   decide how the helper tells the page from agent code: the pairing
   secret above.
3. Ship the access mode with the missing pieces above. Keep apps'
   agents and voice off the plan.
4. Send OpenAI's interest form, describing the studio: a static page,
   a local helper, the person's own registration. Ask whether
   agex.studio qualifies, and for a public client with CORS.
5. Package the helper (`npx`) so the setup is one command.

Until the form is answered, present it in the docs as the way to use
a ChatGPT plan when running the helper, not as the studio's default.

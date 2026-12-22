# The local helper

A local server the studio's page talks to for what a static page can't
do itself. It has two jobs, each optional:

- **The minter**: it mints [Nuance Live](https://docs.nuancelabs.ai/)
  session tokens, so a call with a live persona can start from a static
  page (`handler.js`).
- **The ChatGPT plan**: it signs you in with ChatGPT and carries the
  agent's model requests to OpenAI on your ChatGPT Plus or Pro plan
  (`chatgpt.js`, `chatgpt-ws.js`).

Both answer on one port, behind one gate: pairing (`helper.js`,
`pairing.js`). How to use it from the studio is in the in-app docs
([public/docs/openai.md](../public/docs/openai.md)).

Minting takes the Nuance account's API key, which no page may hold, and
Nuance's `POST /session-tokens` refuses every page's CORS preflight.
The rest of a call (creating the conversation, its room, its events)
the page does itself with the token. So the key stays on your machine,
and the studio asks the helper for a token each time a call starts. A
token starts one conversation, within 60 seconds of being minted.

A ChatGPT plan needs the helper for two reasons. OpenAI's sign-in
redirects only to an HTTP loopback callback on `127.0.0.1`, and its API
answers a plan's token without CORS headers, so a page can neither
receive the sign-in nor read the answers. The helper does both, and no
token reaches the page.

The designs behind it are in [roadmap/persona.md](../roadmap/persona.md)
and [roadmap/siwc.md](../roadmap/siwc.md).

## Run it

Node 22.9 or later:

```sh
pnpm helper        # or pnpm minter: the same helper
```

It answers at `http://127.0.0.1:8791` and prints a pairing code, the
pages it answers, whether it has a Nuance key, and where it keeps the
ChatGPT sign-in. In the studio, type the code under Settings → Model
(ChatGPT plan) or Settings → Calls (Nuance Live) to pair the browser.

For calls on Nuance Live:

1. Make an API key on the [Nuance platform](https://platform.nuancelabs.ai).
   It asks you to verify a mobile number and accept its developer
   agreement and acceptable use policy first.
2. Put it in `.env` beside `package.json` (git ignores it):

   ```sh
   NUANCE_API_KEY=nk_...
   ```

   Never name it with a `VITE_` prefix: Vite puts those in the page.
3. Restart the helper.

For the ChatGPT plan, nothing to set up here: sign in from the studio
(Continue with ChatGPT).

Try it without the studio:

```sh
curl -s http://127.0.0.1:8791/health
curl -s -X POST http://127.0.0.1:8791/token \
  -H 'content-type: application/json' -d '{"setup":"builder"}'
```

A token in the answer is a real mint: it counts against your
account's hourly limit, and spends no credit unless a conversation
starts with it.

And the ChatGPT side, once you've signed in from the studio:

```sh
curl -s http://127.0.0.1:8791/chatgpt/status
curl -s http://127.0.0.1:8791/v1/models
```

curl sends no `Origin`, so it needs no pairing: a program on this
machine is trusted as anything that can read the helper's files.

## Routes

| route | answers |
|---|---|
| `POST /pair` | `{"code"}` in, `{key}` out: pairs a browser with the code the helper printed |
| `GET /pair` | `{paired}`: whether the key sent is one the helper gave |
| `POST /pair/forget` | forgets the key sent, as its browser unpairs |
| `GET /health` | `{ok, key, setups}`: whether it has a Nuance key, and its setups' names |
| `GET /setups` | each setup's `name`, `description`, `persona` and `delegation` |
| `POST /token` | `{"setup": name}` in, `{token, setup, warnings}` out: a Nuance session token |
| `GET /phonic/health` | `{ok, key}`: whether it has a Phonic key |
| `POST /phonic/token` | `{token, expires_at}`: a Phonic session token for one call (Phonic's API answers only its own site's pages, so a page can't mint one) |
| `GET /phonic/voices` | `{voices}`: the account's Phonic voices, its own among them, each with an `id`, `name` and `description` |
| `GET /chatgpt/status` | whether someone is signed in with ChatGPT and allowed plan usage; no tokens |
| `POST /chatgpt/sign-in` | `{authorize_url}`: OpenAI's sign-in, for the page to open; `{"open": true}` opens it in the system browser |
| `GET /auth/callback` | where OpenAI's sign-in returns; exchanges the code |
| `POST /chatgpt/sign-out` | revokes the sign-in at OpenAI and forgets the account, so another may sign in |
| `GET /v1/models` | the plan's model list, from OpenAI |
| `POST /v1/responses` | a Responses request, reshaped as plan usage takes it, streamed back as SSE |
| `POST /chatgpt/token` | the access token itself, for a local program only (no `Origin`), never a page |

A browser's request needs the key from pairing in `x-agex-helper-key`;
the pairing routes, the sign-in callback and preflights don't.

A refusal is JSON with an `error` code. When Nuance refuses a mint, the
answer is 502 with Nuance's `status` and its answer as `nuance`: a
`legal_required` until the agreements are accepted, a policy review's
reason for a prompt it won't run, a `start_limit` past the hour's
limit. A refusal from OpenAI comes back as `{error: {message, type,
code, param}}`, its message in words: plan usage's codes (a usage limit,
an account that can't use its plan) and its bare `{"detail"}` refusals
alike. A usage limit comes back as 403, not 429: retrying doesn't get
past it. The helper's own log has the same.

## The ChatGPT plan

- **Sign-in**: OAuth with PKCE and dynamic client registration. The
  first sign-in registers the studio (`agent_name_hint=agex studio`)
  with this install's `ext_agent_host_id`, made once and kept; OpenAI
  issues a client id, which later sign-ins reuse. The helper verifies
  the ID token against OpenAI's keys, and checks the plan scope
  (`chatgpt.tokens.use.direct`) was granted.
- **Kept** in `chatgpt.json` under `HELPER_HOME`, readable by your
  account only (0600, in a 0700 directory), written whole each time.
  An access token lasts an hour; the helper refreshes it in its last
  minutes, one refresh at a time, since each one rotates the refresh
  token.
- **Requests**: `planBody` (in `chatgpt.js`) makes a Responses request
  what plan usage takes. It is streamed and unstored, without the
  fields plan usage refuses (`temperature`, `max_output_tokens`, …), its
  system items as developer ones, and its function tools in one
  namespace.
- **A WebSocket per session** (`chatgpt-ws.js`): a plan caches prompts
  only within one WebSocket connection to OpenAI, never over HTTP. A
  request naming its session (`x-agex-session`) goes on that session's
  connection, so an agent's steps read most of their input from the
  cache. A connection is replaced before OpenAI's hour, closed after 30
  idle minutes or when the page goes, and one that won't open sends
  the request over HTTP instead.

## Setups

A setup is a JSON file in `setups/`, named for its file: the body sent
to `POST /session-tokens` as `token` (the persona's prompt, which
persona it is, its delegation and tools), a `description` for the
studio, and the `service` its calls are made on, which the studio lists
it under (`"nuance"`, the only one this minter mints for; left out, the
same). The minter adds `end_user_id`. The studio asks for a setup by
name and can't send a prompt of its own: Nuance reviews each new prompt
and tool set against its policy, and an organization may have only so
many new ones reviewed a day.

The minter refuses to start over a setup Nuance would refuse: a prompt
outside plain ASCII (the persona speaks English only and refuses any
other script), a persona id it doesn't offer, a key `interface_setup`
doesn't take, top-level `tools` (a Nuance Live session never runs
them). Prompt and tool changes are worth making rarely, and a setup's
first mint takes a few seconds longer while Nuance reviews it.

`builder.json` is the persona that fronts a session: `client`
delegation (the studio does the work it hands off), no camera, and the
persona may end the call after its goodbye.

## What it trusts

- **Only loopback.** It listens on `127.0.0.1`, and refuses a request
  whose `Host` isn't `127.0.0.1:<port>` or `localhost:<port>`, which is
  what a page that rebinds its own name to this machine sends. The
  sign-in callback answers only on `127.0.0.1:<port>`, the address
  OpenAI returns to.
- **Only the studio's pages.** Every request with an `Origin` outside
  its list is refused, not only answered without CORS headers. The list
  is `https://agex.studio` and the dev and preview servers on
  `localhost:5173` and `:4173`; `MINTER_ORIGINS` (comma-separated)
  replaces it.
- **Only a paired browser.** Code the agent runs is on the studio's
  origin too, in a worker with the network's `fetch`, so the origin
  alone would let it mint tokens or spend the plan. A browser's request
  (one with an `Origin` or `Sec-Fetch-*` headers, which no page can
  leave off) needs a key from pairing. The helper prints a code; the
  person types it into the studio, whose page trades it for a key and
  keeps it in `localStorage`, which a worker can't read. The code never
  reaches a browser, a code pairs once, and five wrong guesses retire
  it. The helper keeps the keys' digests in `paired.json`.
- **A local program as itself.** A request with neither an `Origin` nor
  `Sec-Fetch-*` headers is a program on this machine, like curl, as
  trusted as anything that can read `.env` or the helper's files.
- **Only JSON.** A page anywhere can post a form without asking first;
  it can't send a JSON body without the preflight the origin check
  refuses.
- **A few tokens a minute** (six). The persona's SDK asks for a new
  token on each retry after a start Nuance turned away, and every token
  minted counts against the hour's limit.

Chrome asks you before a page on a public site reaches loopback; the
helper answers its preflight's private-network question.

## Environment

| variable | |
|---|---|
| `MINTER_PORT` | `8791` unless set; the ChatGPT sign-in returns to `http://127.0.0.1:<port>/auth/callback` |
| `MINTER_ORIGINS` | the pages it answers, in place of the studio's |
| `HELPER_HOME` | where it keeps the ChatGPT sign-in and the paired browsers' keys; `~/.config/agex-studio` unless set |
| `NUANCE_API_KEY` | the Nuance API key; without it every mint answers 503 |
| `NUANCE_API_URL` | `https://api.nuancelabs.ai` unless set |
| `PHONIC_API_KEY` | the Phonic API key (`ph_…`); without it every Phonic mint answers 503 |
| `NUANCE_END_USER_ID` | your id for Nuance, so its policy pauses stop you and not the account; a hash of your user name and machine unless set |
| `CHATGPT_HTTP_ONLY` | set: ChatGPT requests over HTTP only, none on a session's WebSocket (no prompt cache) |

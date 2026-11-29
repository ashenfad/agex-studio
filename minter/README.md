# The minter

A local server whose one job is to mint
[Nuance Live](https://docs.nuancelabs.ai/) session tokens for the
studio, so a call with a live persona can start from a static page.

Minting takes the account's API key, which no page may hold, and
Nuance's `POST /session-tokens` refuses every page's CORS preflight.
The rest of a call (creating the conversation, its room, its events)
the page does itself with the token. So the key stays on your machine,
and the studio asks the minter for a token each time a call starts. A
token starts one conversation, within 60 seconds of being minted.

The design behind it is in [roadmap/persona.md](../roadmap/persona.md).

## Run it

1. Make an API key on the [Nuance platform](https://platform.nuancelabs.ai).
   It asks you to verify a mobile number and accept its developer
   agreement and acceptable use policy first.
2. Put it in `.env` beside `package.json` (git ignores it):

   ```sh
   NUANCE_API_KEY=nk_...
   ```

   Never name it with a `VITE_` prefix: Vite puts those in the page.
3. Start it (Node 22.9 or later):

   ```sh
   pnpm minter
   ```

   It answers at `http://127.0.0.1:8791` and prints its setups, the
   pages it answers and whether it has a key.

Try it without the studio:

```sh
curl -s http://127.0.0.1:8791/health
curl -s -X POST http://127.0.0.1:8791/token \
  -H 'content-type: application/json' -d '{"setup":"builder"}'
```

A token in the answer is a real mint: it counts against your
account's hourly limit, and spends no credit unless a conversation
starts with it.

## Routes

| route | answers |
|---|---|
| `GET /health` | `{ok, key, setups}`: whether it has a key, and its setups' names |
| `GET /setups` | each setup's `name`, `description`, `persona` and `delegation` |
| `POST /token` | `{"setup": name}` in, `{token, setup, warnings}` out |

A refusal is JSON with an `error` code. When Nuance refuses a mint, the
answer is 502 with Nuance's `status` and its answer as `nuance`: a
`legal_required` until the agreements are accepted, a policy review's
reason for a prompt it won't run, a `start_limit` past the hour's
limit. The minter's own log has the same.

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
  what a page that rebinds its own name to this machine sends.
- **Only the studio's pages.** Every request with an `Origin` outside
  its list is refused, not only answered without CORS headers. The list
  is `https://agex.studio` and the dev and preview servers on
  `localhost:5173` and `:4173`; `MINTER_ORIGINS` (comma-separated)
  replaces it. A request with no `Origin` is a local program like curl,
  as trusted as anything that can read `.env`.
- **Only JSON.** A page anywhere can post a form without asking first;
  it can't send a JSON body without the preflight the origin check
  refuses.
- **A few tokens a minute** (six). The persona's SDK asks for a new
  token on each retry after a start Nuance turned away, and every token
  minted counts against the hour's limit.

Chrome asks you before a page on a public site reaches loopback; the
minter answers its preflight's private-network question.

## Environment

| variable | |
|---|---|
| `NUANCE_API_KEY` | the API key; without it every mint answers 503 |
| `NUANCE_API_URL` | `https://api.nuancelabs.ai` unless set |
| `MINTER_PORT` | `8791` unless set |
| `MINTER_ORIGINS` | the pages it answers, in place of the studio's |
| `NUANCE_END_USER_ID` | your id for Nuance, so its policy pauses stop you and not the account; a hash of your user name and machine unless set |

## The ChatGPT helper (a spike)

`pnpm chatgpt` runs a sibling of the minter on `http://127.0.0.1:8792`:
it signs you in with ChatGPT and carries the studio's model requests to
OpenAI on your ChatGPT plan, so no token reaches the page
(`chatgpt.js`, `chatgpt-serve.mjs`). Its credentials are in
`~/.config/agex-studio/chatgpt.json` (`CHATGPT_HOME` moves them), and it
answers the same pages the minter does (`MINTER_ORIGINS`). It carries
each studio session's requests on a WebSocket to OpenAI of the session's
own, since a plan caches prompts only within one connection
(`chatgpt-ws.js`); `CHATGPT_HTTP_ONLY=1` sends everything over HTTP,
uncached. What it is
and what it found: [roadmap/siwc.md](../roadmap/siwc.md).


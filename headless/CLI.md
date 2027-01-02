# Running a Hub

How a Hub works is in [hub.md](../docs/architecture/hub.md). To run one,
use Node 24. From the Studio checkout, run these commands in a private
terminal.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
node headless/cli.mjs init "Home Studio"
node headless/cli.mjs serve --origin http://127.0.0.1:5173 --scripted
```

The first command after installation creates `~/.studio-hub/` with one
session named `home`. Pass `--dir PATH` on both commands for a different
location. Give each installation a new directory outside any served
source tree. Init refuses existing directories and serve refuses a
missing store.

Set the exact origin of the Studio page you'll use, including its port
and without a trailing slash. This one is the dev server's
(`pnpm dev --host 127.0.0.1`). The Hub binds only to 127.0.0.1. Use
`--port 8877` for a fixed port. Each launch prints one JSON line
with the WebSocket URL and a new secret token. Open that origin, choose
**Connect a Hub** in the menu above the sessions and enter them under
**Use a Hub on this computer**. Keep the
token out of URLs and shared logs. Reloading this tab reconnects it to
the running Hub. A new tab or Hub restart needs the current URL and
token. This connection works on the Hub's computer only.
[Pair](pairing/README.md) any other device.
[REPLICAS.md](REPLICAS.md) covers what the page keeps for offline use.

With `--scripted` the model is a local fixture. Pairing still reads the Hub's
`.env`. Sending `demo` exercises the Chromium worker through `run_ts`.
It creates `hello.txt` if missing and returns 42.

Send `schedule demo` for a one-shot reminder. Once it appears in the
session's **Schedules** tab, close the page. Leave the Hub running.
Reconnect after about 20 seconds to see the reminder in the saved
conversation and nine starts left in **Schedules**. Other prompts get a
fixed greeting.

Set `CHROME` in the shell to use an installed Chromium
executable instead of Playwright's. Its sandbox must work. Google's own
Chrome won't do: it doesn't load the extension agents browse through.

## Make the store smaller

A session's history is every version its files and chat have had. The Hub
keeps 7 days of it. Older versions go for good once a day, so turns from
before then can't be undone. What each session holds now stays, and so do
versions its agent tagged with `ws-git tag`, and app databases. Set
`HUB_HISTORY_DAYS` in the Hub's `.env` to keep more, or 0 to keep it all.

The store reuses the space, so its file stops growing but doesn't shrink.
To shrink it, and keep only what each session holds now, stop the Hub and
run

```sh
node headless/cli.mjs compact
```

Images in the chats are made smaller too. Earlier turns can no longer be
undone, and an agent's own `ws-git` commits go. App databases stay as they
are, and so does a session with a helper or an unfinished turn. Devices
download each compacted session once more, by themselves.

The work happens in a copy, which needs free space of twice the store's
size. It's compared with the store before it takes its place. The store as
it was stays beside it as `workspace.before-compact.sqlite`. Delete that
once you've seen the Hub is fine. To go back, stop the Hub and rename it
to `workspace.sqlite`. What happened since is then lost.

## See where its memory goes

The Hub logs what it and its browsers hold: around each app test, and every
minute while it's busy. This sums it up, with the Hub running or not:

```sh
node headless/cli.mjs memory
```

It names the sessions whose app tests added the most, and says what the
browser held once they were closed. The log stays beside the store, in
`memory.jsonl` and `memory.old.jsonl`, 4 MB each at most. It has sizes and
sessions' names, and nothing from their chats or apps.

## Let agents run Python

With Python, agents can work on data with pandas, pyarrow, Plotly and
matplotlib. It needs [uv](https://docs.astral.sh/uv/getting-started/installation/).
Run this once, then restart the Hub:

```sh
node headless/cli.mjs python install
```

It puts an exact list of libraries into `python/` in the Hub's folder, about
400 MB. Python itself goes where uv keeps it. **Agents then run Python on this computer as you.**
Their code is checked, and can't reach the network or files outside its session,
but the operating system doesn't limit it.

When an update changes the list, the Hub says so as it starts, and agents have
no Python until you run the command again. To remove it, stop the Hub and delete
`python/` in its folder.

## Use real providers

Stop the Hub. Copy the [empty template](providers/.env.example) once,
then edit the Hub's private file. On macOS or Linux with the default directory,
run the following from the checkout.

```sh
cp -n headless/providers/.env.example "$HOME/.studio-hub/.env"
chmod 600 "$HOME/.studio-hub/.env"
```

The Hub reads this file on startup. Set one `HUB_MODEL=provider:model`,
enable that provider and optionally configure others. Omit `--scripted`
when serving. Calls can incur charges. Keep the file outside the checkout
and out of shared logs. Only use endpoints you trust with conversation
history and tool results. Custom URLs require HTTPS except on loopback.

| Prefix | Hub configuration |
| --- | --- |
| `meridian:` | `MERIDIAN_BASE_URL` and optional `MERIDIAN_API_KEY`. Use the server root or its `/v1` path. The Hub sends Anthropic Messages with conversation affinity once a tool call is in history. |
| `openrouter:` | `OPENROUTER_API_KEY`. Use the full model slug including its vendor and any suffix. The agent's web searches, images, speech and music run on this key too, whichever model it uses. |
| `chatgpt:` | `CHATGPT_ENABLED=true` and a local sign-in with plan access. |
| `openai:` | `OPENAI_API_KEY` for the Responses API with `store: false`. Choose a model that supports function calls. |
| `anthropic:` | `ANTHROPIC_API_KEY` for direct Messages. |
| `compatible:` | `COMPATIBLE_BASE_URL` including the API path and optional `COMPATIBLE_API_KEY`. Can coexist with direct OpenAI. |

Voice calls about a session run on whichever of these have a key here:
[Phonic](https://phonic.ai) (`PHONIC_API_KEY`), OpenAI's GPT-Live
(`OPENAI_API_KEY`, unless `OPENAI_BASE_URL` gives it to another server)
and Nuance Live (`NUANCE_API_KEY`, with the personas in
[minter/setups](../minter/README.md)). The device's microphone and the
voice go between it and the service directly. The Hub starts each call,
with a short-lived token for Phonic and Nuance or by sending OpenAI the
device's offer, and never gives a device the key.

For a local Meridian listening on port 3456, replace the model ID below
with a model served there.

```dotenv
HUB_MODEL=meridian:your-model
MERIDIAN_BASE_URL=http://127.0.0.1:3456
```

**Existing configurations** can keep an unqualified model ID. By default
it uses direct OpenAI. A custom `OPENAI_BASE_URL` instead assigns both
the ID and `OPENAI_API_KEY` to that compatible endpoint exclusively.
Use only one custom compatible endpoint. To use a legacy ID beginning
with a reserved provider prefix, explicitly add `compatible:` before it.

### ChatGPT plan

In a connected Studio, **Settings → ChatGPT plan** shows the Hub's
status and setup steps. You can check the saved sign-in and configuration
with `node headless/cli.mjs chatgpt status` while the Hub runs. This reads
the files without refreshing credentials or making a network request.

For sign-in, stop the Hub and run the following from the checkout on the
Hub computer. Include the same `--dir PATH` as for serve if you use one.

```sh
node headless/cli.mjs chatgpt login
node headless/cli.mjs chatgpt status
```

Open the private link on that computer within ten minutes. Approve plan
access. A temporary loopback listener accepts the callback. Keep
`chatgpt.json` private. Enable `CHATGPT_ENABLED=true` and restart the Hub.
Keep the existing default model if you want to opt in per session.
Open the model picker or use **Refresh models** in Settings to ask for the
current list. During a temporary outage, the Hub keeps its last list for
this sign-in. A missing selection stays selected until you change it.

A plan limit or account refusal pauses automatic ChatGPT turns and
scheduled delegates on the running Hub. Check [usage](https://chatgpt.com/settings/usage)
or restore access, then send a message. A successful reply allows
background work again. An interrupted stream may already have consumed
usage. Inspect the conversation before sending again.

To remove access, stop the Hub, run `node headless/cli.mjs chatgpt logout`
and update the default if necessary. Check the output for revocation status.
If ChatGPT is enabled without a usable sign-in, the Hub prints a reminder
and starts without it, or refuses to start when it is the default.

### Change a session

In [connected Studio](REPLICAS.md), open a downloaded chat while connected.
Click its current model beside **Send**, then search every configured
provider's models and pick one, or type any model ID.
Sessions follow `HUB_MODEL` until someone chooses a model beside Send.
That pins the session even if the model matches today's default. **Use default**
restores inheritance. Forks copy the parent's choice. The selection applies
to future turns and scheduled work across all trusted Spokes.
All trusted Spokes can change it. Future turns can send existing history
to the new provider. Changes during an active or interrupted turn are
refused. Wait for it to finish or resume or abandon the interrupted turn.

The Hub asks each provider for its models with that provider's own key when
someone opens the picker. It keeps each list except ChatGPT's for a day. OpenAI lists only IDs,
so its image, audio and other models that don't chat are left out by name.
Set `HUB_MODELS` to a comma-separated list of qualified suggestions to show
first. Every configured provider can accept custom IDs. The Hub checks provider
configuration at startup. A provider may still reject a model ID or
credential when used. The picker requires a connected, compatible Hub
and is hidden in scripted mode.

Long chats fold. Once a request reaches `HUB_FOLD_BUDGET` tokens (150000
by default), the selected model summarizes earlier turns and continues
from the summary. The full history stays readable. Set the default in the Hub's private
`.env` and restart. Use 0 to disable automatic folding or at least
10000 tokens to enable it. Each session can override this independently
of its model, including for scheduled delegates. The Hub caps the
threshold at 75% of a known context window. If the provider omits the
window or discovery fails, the requested threshold applies. Choose a
safe size for unlisted models. Folding adds model calls.

Sessions follow `HUB_MODEL` until explicitly changed. Choices persist in
`models.sqlite` across restarts. Keep this file with the Hub. If a saved
provider disappears, pick a replacement or restore the provider. Until
then, scheduled notes for that session wait without starting turns and
the Hub prints one warning. If the default itself is unavailable, fix the
configuration before serving.

## Browser access

No browsing domains are enabled by default.
Repeat `--site example.org` to let sessions on this Hub open specified
domains and their subdomains in its own browser. See the [browser
limits](browser/README.md) and [execution policy](chromium/README.md)
before trying tools. Use only trusted test workspaces.

The Hub's browser is a Chromium of its own, apart from yours. It starts
the first time an agent browses or you do, with its window minimized.
Use it from Studio, in **Browser** beside the chat, on a phone too: sign
in to a site there, and agents are signed in there as well, after a
restart too. If a site refuses a sign-in made that way, open the window
from the Dock and sign in there. **An agent
you allow on a site you're signed in to can see and do there what you
can.** It asks before a step that reads as committing (book, pay, send),
going by the control's name, which misses some.

The sign-ins are in `browser/profile` in the Hub's folder. Like the keys
in `.env`, they're protected by your computer's account and not
encrypted further. To sign out everywhere, stop the Hub and delete
`browser`. With `--no-window`, or on a computer without a screen, the
browser has no window, and Studio is the only way to sign in.

It blocks ads and trackers, by lists it fetches from GitHub each week. If
a site won't work with that, start the Hub with `--no-ad-blocker`.

For remote devices, see [pairing a Hub](pairing/README.md).

## Publish a session

**Publish…** in a session's menu puts it in a secret gist, and gives links
anyone can open, to the whole session or its app alone. The Hub does
this with what `gh` is signed in with, or with `HUB_GIST_TOKEN` in its
`.env`. Settings in Studio says whose gists
they are, or what's missing. If `gh` can't make gists yet, run
`gh auth refresh -s gist`.

## Unattended work

Serving a directory enables committed schedules in **every top-level
session**, including sessions you haven't opened. No extra grant is
required. Schedules can change files and databases and start paid model
work while all Spokes are closed. New wakes and scheduled delegates use
the session's selection, including catch-up after a restart. A run in
progress keeps the model it started with. Use a separate `--dir` for scripted experiments.

A scheduled turn that asks you something waits ten minutes, then goes on
without it. Sites it asked for stay on a card in the chat, to allow for
next time. Allowed sites last until the Hub restarts.

Open a session's **Schedules** tab to inspect the next run or pause a
job. Pause background work across the Hub in **Settings**. Holds survive
restart. The shared allowance of ten starts per session refills
gradually and resets on restart. It limits how often agents start, with
no limit on total charges. See [resident Hub
scheduling](../docs/architecture/agent-loop.md#resident-hub) for the
exact rules.

Stop with Ctrl+C. Closing a connected page leaves the Hub running.

`pnpm hub:check` runs every check of the Hub. It takes names to run some
([Testing](../docs/architecture/hub.md#testing)).

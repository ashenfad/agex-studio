# Your OpenAI account

An OpenAI account can do two things in the studio, each optional and
each separate from the other:

- **Your ChatGPT plan runs the agent.** With ChatGPT Plus or Pro, the
  agent's model requests count toward your plan's usage instead of
  costing per token. No API key. It needs a small helper running on
  your computer.
- **An OpenAI API key runs voice calls.** GPT-Live calls (Settings →
  Calls) use an API key from your OpenAI platform account, billed by
  the minute. Your ChatGPT plan doesn't cover them.

---

## Your ChatGPT plan for the agent

OpenAI's **Sign in with ChatGPT** lets tools that run on your own
computer use your ChatGPT plan for their AI requests. The studio uses
it for the session's agent: its turns, its delegates, and the tasks
its own code hands off.

On a Plus plan, usage counts toward the same five-hour limit as your
other apps that use the plan; Pro has no five-hour limit. You can see
and limit what agex studio uses in
[ChatGPT's usage settings](https://chatgpt.com/settings/usage).

### With a Studio Hub

The Hub has its own sign-in. In a connected Studio open **Settings →
ChatGPT plan**. On the Hub computer, stop the Hub and set
`CHATGPT_ENABLED=true` in its `.env`. From the Studio checkout run
`node headless/cli.mjs chatgpt login` with the same `--dir` if you use one.
Open the private link on that computer and grant plan access. Restart
the Hub, reconnect and pick a ChatGPT model beside **Send**. The default
model can stay as it was.

Use **Refresh models** in Settings to refresh the choices without
another sign-in. These steps apply to the Hub. For sessions that run
in this browser, follow the local helper instructions below.

### Why a helper

The studio is a webpage with no server behind it, and OpenAI's
sign-in won't come back to a webpage: it returns only to a program on
your own computer. OpenAI's API also won't answer a webpage that uses
a plan's sign-in. So the studio uses a **local helper**: a small
program you run yourself, like a local proxy. It signs you in, keeps
your sign-in on your computer, and carries the agent's requests to
OpenAI. Nothing goes through agex.studio. The helper is part of the
studio's open-source repository, so you can read what it does.

It's the same helper that starts Nuance Live and Phonic voice calls
(see [Voice calls](#calls)).

### Run the helper

You need [Node.js](https://nodejs.org/) 22 or later and pnpm, then a
copy of the studio's repository:

```bash
git clone https://github.com/ashenfad/agex-studio
cd agex-studio
pnpm install
pnpm helper
```

It answers at `http://127.0.0.1:8791`, and prints a **pairing code**.
Keep it running while you use the studio. (`pnpm minter` runs the same
helper.)

### Pair this browser

Open **Settings → Model**, choose **ChatGPT plan**, and type the
pairing code the helper printed. You do this once per browser.

Pairing keeps the helper to the studio's own page. Code the agent runs
shares the page's address, and without pairing it could use the
helper too. The code only ever appears in the helper's terminal, so
only you can type it in. Each code works once: the helper prints a new
one for the next browser, and after five wrong tries.

If your browser asks whether agex.studio may reach devices on your
local network, allow it: that's the helper.

### Sign in

Click **Continue with ChatGPT**. OpenAI's sign-in opens in a new tab:
sign in, choose your account and workspace, and allow agex studio to
use your plan. The tab then says **ChatGPT connected**, and Settings
shows your account with **Using ChatGPT plan**.

If you sign in without allowing plan usage, the studio can't use your
plan: click **Continue with ChatGPT** again and allow it.

### Pick a model

The **Model** list is your plan's own models, each with its context
size. The studio folds the conversation within that size and knows
from the list whether the model takes images. **Thinking** works as it
does for other models.

### What stays off the plan

- **Apps' agents.** An app's agent tasks and `agex.model()` don't run
  on a plan: they would spend your plan on code that someone else may
  have written. Choose OpenRouter or an endpoint of your own to run
  them.
- **Web search, page reading, images, speech and music.** These run on
  OpenRouter whatever the model. Add an OpenRouter key under
  **Advanced** to keep them.
- **Voice calls.** A plan doesn't take audio. Use Phonic or Nuance
  Live (the helper, with their keys) or GPT-Live with an API key
  (below). See [Voice calls](#calls).

### Usage and limits

**Manage usage** (in Settings, beside your account) opens ChatGPT's
usage settings. There you can see what agex studio has used, set a
limit for it, and choose whether it may use credits after the plan's
limit.

When you reach a limit, the turn stops with a message linking there.
The studio never switches to another way of paying.

Every step of a turn sends the whole conversation. The helper keeps
one connection to OpenAI for each session, so OpenAI can reuse what it
has already seen, and a step is mostly read from its cache. A
session's first step starts fresh, as does its first after half an
hour idle, and one each hour.

### Sign out

**Sign out** (in Settings, beside your account) has the helper revoke
the sign-in at OpenAI and forget it. Sign out first to switch to
another ChatGPT account. You can also disconnect agex studio in
ChatGPT's settings. **Unpair**, under the helper's address,
makes this browser forget its pairing.

### Where things are kept

- The helper keeps your sign-in in `~/.config/agex-studio/chatgpt.json`
  and the paired browsers' keys, as digests, in `paired.json` beside
  it. Both are readable only by your account (`HELPER_HOME` moves
  them).
- The page keeps only its pairing key, in this browser.
- Your ChatGPT tokens never reach the page.

### Troubleshooting

- **"The local helper isn't answering"**: start it with
  `pnpm helper`. Check its address under **Advanced → Helper**; to run
  it on another port, start it with `MINTER_PORT=8800 pnpm helper` and
  change the address to match. Check, too, that your browser was
  allowed to reach your local network.
- **"This browser isn't paired"**: type the code the helper shows now.
  It prints a new one after each pairing and after five wrong tries.
- **"You're not signed in with ChatGPT, or the sign-in expired"**:
  click **Continue with ChatGPT** again. A sign-in lasts as long as
  you use it at least once a month.
- **"This ChatGPT account or workspace can't use its plan in other
  apps"**: plan usage is for ChatGPT Plus and Pro, and a workspace may
  turn it off.
- **A usage limit**: see **Manage usage**. The limit may be your
  plan's, or one you set for agex studio.
- **A model that isn't supported**: pick one from the list. Plans
  change which models they offer.

---

## An OpenAI API key for voice calls

Calls let you talk to a session instead of typing: a voice hands your
requests to the session's agent and tells you what it did. To use
OpenAI's **GPT-Live** for them:

1. Make an API key at
   [platform.openai.com/api-keys](https://platform.openai.com/api-keys).
   This is your OpenAI platform account, billed separately from a
   ChatGPT plan.
2. Open **Settings → Calls**, paste the key under **OpenAI GPT-Live**,
   and choose **Save changes**.
3. A call button now shows beside Send. Open the arrow next to it to pick
   a voice.

Connected to a Studio Hub, the key goes in the Hub's `.env` instead
([With a Studio Hub](#calls)).

The key stays in this browser. The page sends it in the one request
that starts each call, and the call itself never carries it. OpenAI
bills calls by the minute. Your browser asks for the microphone the
first time a call starts.

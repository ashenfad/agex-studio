# Hub branch handoff

`feat/hub-providers` in `ashenfad/agex-studio` began as [provider
choice](hub-providers.md) and now also brings the regular Studio to
sessions on a Hub ([the plan](hub-ux.md)). It is ready for a pull request
into `main`. **Merging deploys to agex.studio.** Keep desktop packaging
separate.

## What it brings

- **Providers.** The owner configures them once on the Hub. A session's
  model can be changed from any connected device.
- **The regular Studio at `/hub/`.** The same shell, chat, workbench,
  schedules and session actions as Local Studio, over a session a Hub
  runs. Downloads hold the current state, not the history.
- **An agent put together from the same list** as Local Studio's
  (`src/lib/abilities.js`): charts and tables, `test_app`, npm packages,
  delegates, `agex.task`, background calls, messages mid-turn, and the
  Hub's own browser. What it lacks is `HUB_LACKS` there.
- **App previews** on `/hub/`, with their database, model and tasks. They
  open offline once an app has opened online in that browser.

## What changes in Local Studio

- Schedules can ask delegates without an approval toggle. A schedule that
  failed for want of one starts working. Each session has ten starts,
  regaining one an hour.
- The shell, chat and workbench are now shared with `/hub/`.
- An app shown full screen has no "back to the chat" card. The rail does
  that.
- Previews ask `apps.agex.studio` for `/installed/v1/` first and fall
  back to its root page. That page is live there since December 2026, from
  the separate `agex-studio-apps` repository.

## Start on the Mac

Use a local checkout and Node 24. Keep credentials on the Mac.

```sh
git fetch origin
git switch feat/hub-providers
git pull --ff-only origin feat/hub-providers
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm build
pnpm preview --host 127.0.0.1 --port 4173 --strictPort
```

Leave preview running. In another terminal in the same checkout, create
a new installation once. Skip init if you already have a Hub.
Use a fresh directory for tests if you have live schedules.

```sh
node headless/cli.mjs init "Home"
cp -n headless/providers/.env.example "$HOME/.studio-hub/.env"
chmod 600 "$HOME/.studio-hub/.env"
```

1. To try the connection without credentials, add `--scripted` to the
   serve command below. Send `demo` and expect 42. The picker is hidden
   in this mode. Stop the Hub with Ctrl+C.
2. Edit `~/.studio-hub/.env` using the [provider guide](../headless/CLI.md#use-real-providers).
   Choose one `HUB_MODEL`. For local Meridian, set `MERIDIAN_BASE_URL` to the
   running server and use `meridian:<model-id>`. For OpenRouter, set
   `OPENROUTER_API_KEY` and suggest `openrouter:<vendor>/<model>` in
   `HUB_MODELS`. To add ChatGPT, run `node headless/cli.mjs chatgpt login`
   on the Mac while the Hub is stopped, verify with
   `node headless/cli.mjs chatgpt status` and set `CHATGPT_ENABLED=true`.
3. Start the Hub. The commands assume the default directory. Pass the same
   `--dir PATH` to every Hub command if you chose a different one.

```sh
node headless/cli.mjs serve --origin http://127.0.0.1:4173
```

Open [connected Studio](http://127.0.0.1:4173/hub/). Choose **Use a Hub
on this computer** and enter the printed URL and token separately. Keep
the token private. Download **home**. All paired devices act as the owner
and can choose any configured provider. Prompts, history and scheduled
work can incur charges.

The Hub runs from source, so restart it after a change under `headless/`
or to anything there it imports. A change to the page needs only
`pnpm build` and a reload.

## What to verify by hand

The automated checks use scripted models, a simulated sign-in and one
computer. These they can't show:

- **A real model** using delegates, background calls and messages sent
  mid-turn, in a Hub session and in a Local Studio schedule.
- **Two browser profiles.** Use **Session model** in one to switch
  providers between turns. The other follows within a few seconds and can
  continue the conversation. Use harmless prompts, since switching lets
  the new provider see history.
- **A restart.** Reconnect with the new URL and token. The selection
  survives. Disable a selected non-default provider and restart: it reads
  **Unavailable**, history is readable, and a replacement can be chosen.
- **ChatGPT** authorization, model visibility and one short turn. Model
  suggestions are hints, and there is no automatic fallback. Leave
  credentials and private login URLs out of reports.
- **A call on each service** about a Hub session: Phonic, GPT-Live and
  Nuance Live, with `PHONIC_API_KEY`, `OPENAI_API_KEY` and
  `NUANCE_API_KEY` in the Hub's `.env`. The checks stand in for Phonic
  and OpenAI, and follow a Nuance call only as far as its token.
- **A physical phone**, by [pairing](../headless/pairing/README.md) with a
  trusted HTTPS Spoke build containing this branch. A phone cannot reach
  the Mac through its own loopback URL. Test Wi-Fi and cellular, offline
  reading, reconnect and revocation. GitHub provides discovery. Direct
  WebRTC can fail on restrictive networks. There is no TURN relay.
- **Safari and Firefox**, opening an app offline above all.

## Checks

`.github/workflows/test.yml` runs them all on a pull request. Locally,
from the checkout, with sandboxed Chromium:

```sh
pnpm typecheck
pnpm vitest run
pnpm build
node headless/studio-check.mjs
node headless/sessions-check.mjs
node headless/calls-check.mjs
node headless/app-check.mjs
node headless/delegates-check.mjs
node headless/replicas-check.mjs
node headless/providers/studio.mjs
```

They use fixtures and temporary Hub directories. The checks after the
build drive the production page against a Hub with a scripted model.

## Opening the pull request

When the owner requests integration, open it from `feat/hub-providers` to
`main`, request `@codex review` and wait for clear review and green CI on
the final head. After the merge, follow the [deploy
checklist](../docs/operations/deploy.md#the-checklist).

## Next

The Hub's agent has all that local Studio's has (`HUB_LACKS` is empty).
[hub-ux.md](hub-ux.md) lists what its chat still lacks.

Voice calls run on Phonic, GPT-Live and Nuance Live
([how](calls-design.md#calls-about-a-hubs-sessions)). Desktop packaging (M6c) and migration (M7) remain in the
[Hub/Spoke roadmap](hub-spoke.md).

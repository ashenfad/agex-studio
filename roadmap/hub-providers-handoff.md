# Hub providers handoff

Continue from `feat/hub-providers` in `ashenfad/agex-studio`. The
[provider plan](hub-providers.md) follows M6b pairing. The next checkpoint
is hands-on testing on the owner’s computer. Keep the integration PR into
`main`, voice work and desktop packaging separate.

## Start on the Mac

Use a local checkout and Node 24. A Hub initialized in a cloud workspace
does not create a directory on the Mac. Keep credentials on the Mac.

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

Open [connected Studio](http://127.0.0.1:4173/hub/). Enter the printed
URL and token separately. Keep the token private. Download **home**.
All paired devices act as the owner and can choose any configured
provider. Prompts, history and scheduled work can incur charges.

## What to verify by hand

- Open the same URL in a second browser profile. Use **Session model**
  in one view to switch providers between turns. Check the other view
  updates within a few seconds and can continue the conversation. Use
  harmless prompts since switching lets the new provider see history.
- Restart the Hub. Reconnect with its new URL and token. Confirm the
  selection survives. Temporarily disable a selected non-default provider
  and restart. Look for **Unavailable**, confirm history is readable
  and choose a replacement. Restore your configuration afterwards.
- Check real ChatGPT authorization, model visibility and one short turn
  per provider you want to use. Model suggestions are hints. A configured
  provider can still reject an ID or credential. There is no automatic
  fallback. Leave credentials and private login URLs out of reports.
- For a physical phone, follow [pairing](../headless/pairing/README.md)
  with a trusted HTTPS Spoke build containing this branch. A phone cannot
  reach the Mac through its own loopback URL. Test Wi-Fi and cellular,
  offline reading, reconnect and revocation. GitHub provides discovery.
  Direct WebRTC can fail on restrictive networks. There is no TURN relay.

## Code and checks

| Area | Entry points | Pull request |
| --- | --- | --- |
| Durable choice and revision | `headless/providers/choices.mjs`, private `models.sqlite` | [#387](https://github.com/ashenfad/agex-studio/pull/387) |
| Turn, wake and scheduled delegate binding | `headless/sessions.mjs`, `headless/delegates.mjs` | [#388](https://github.com/ashenfad/agex-studio/pull/388) |
| Negotiated `models` capability | `src/lib/hub/protocol.js`, `port-host.js`, `remote.js` | [#389](https://github.com/ashenfad/agex-studio/pull/389) |
| Local plan login and Responses | `headless/providers/chatgpt.mjs`, private `chatgpt.json` | [#390](https://github.com/ashenfad/agex-studio/pull/390) |
| Provider routing and safe errors | `headless/providers/registry.mjs` | [#391](https://github.com/ashenfad/agex-studio/pull/391) |
| Connected Studio picker | `src/lib/hub/ModelPanel.svelte`, `session-model.svelte.js` | [#392](https://github.com/ashenfad/agex-studio/pull/392) |
| Hub startup, controls and configuration | `headless/cli.mjs`, `headless/runtime.mjs`, `headless/store.mjs` | [#393](https://github.com/ashenfad/agex-studio/pull/393) |

Run these checks from the checkout. They use fixtures and temporary Hub
directories. The browser test needs a production build and sandboxed
Chromium.

```sh
pnpm typecheck
pnpm vitest run
node --test headless/providers/runtime-check.mjs headless/cli-check.mjs
pnpm build
node headless/providers/studio.mjs
```

The local integration checks passed with two independent Chromium
profiles, one at phone width. They covered the authenticated CLI, model
changes and history across compatible and Meridian fixtures. After stopping
the process, the saved answer was still visible. Restarting without
Meridian showed the unavailable choice and allowed an explicit replacement.
The runtime check also covered busy and stale updates and isolation between
sessions. Sign-in tests use a simulated issuer.
Live accounts, billable requests and physical-device connectivity remain
unverified.

## After hands-on testing

Collect any setup or UX issues first. When the owner requests integration,
open a PR from `feat/hub-providers` to `main`, request `@codex review` and
wait for clear review and green CI on the final head.

The next proposed work is voice. Keep microphone, playback and live media
on the Spoke with a direct provider connection. Investigate Hub-mediated
session setup for GPT Live and short-lived credentials for Phonic. Dispatch
agent work, tool calls and permissions to the Hub. Keep long-lived keys off
the Spoke. Desktop packaging (M6c) and migration (M7) remain in the
[Hub/Spoke roadmap](hub-spoke.md).

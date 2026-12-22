# Hub provider parity and session model selection

After M6b and before voice and desktop packaging, let the owner configure
providers once on the headless Hub. Any connected Studio can see the
available choices and change the model for one session. Keep Local Studio
independent. Keep credentials, sign-in state, routing and endpoints on
the Hub.

See the [branch handoff](hub-providers-handoff.md) for the local setup,
what else the branch brings, automated checks and remaining field tests.

## Owner setup

- Read the private Hub directory's `.env` at startup. Accept
  `HUB_MODEL=provider:model` as the default. Preserve the unqualified
  `HUB_MODEL` plus `OPENAI_BASE_URL` and `OPENAI_API_KEY` setup and the
  isolated `--scripted` mode. Allow optional comma-separated
  `HUB_MODELS` suggestions. Model IDs can themselves contain colons.
- Detect OpenRouter, direct OpenAI, OpenAI-compatible endpoints, direct
  Anthropic, and local Meridian with Anthropic Messages and per-conversation
  session affinity. Keep each credential scoped to its provider. Permit
  HTTP only on loopback.
- Support optional ChatGPT plan access through a local Hub sign-in command
  using Studio's existing sign-in and Responses implementation. Keep the
  callback temporary and bound to loopback. Never ask a Spoke for tokens.
- Offer model IDs for configured providers, including a way to specify a
  custom model on an available provider. No unrestricted remote URL entry,
  account management or automatic paid fallback from the Spoke.

## Session behavior

The Hub owns the choice for a top-level session. Advertise an optional
capability to compatible Spokes. Read and update it over the existing
authenticated port. Include a revision so a stale tab cannot overwrite
a newer choice. A switch takes effect between turns and keeps history.
Decline changes during active or interrupted work. Apply the choice to
new scheduled wakes and delegated checks as well. Once started, a run
keeps its own model. Reconnects and Hub restarts retain explicit choices.
Surface unavailable selections and require an explicit replacement.

A picker in connected Studio shows the active model and provider choices.
Refresh on reconnect and when other devices change the selection. Disable
changes offline. Keep old Hubs, older clients and ordinary local sessions
working without the new feature.

## Reviewed changes

Target `feat/hub-providers` for each implementation PR. Request Codex
review on the latest revision, resolve findings and require green CI
before merging. Integrate into `main` separately.

1. Implement environment discovery, model adapters and Meridian affinity.
2. Reuse ChatGPT sign-in and plan transport in the Hub.
3. Extend negotiated Studio ports with model reads and guarded updates.
4. Bind sessions and scheduled work to the selected model at run time.
5. Store choices privately and persist revisions across restarts.
6. Integrate the Hub CLI, authenticated runtime controls and Spoke picker.
7. Verify end to end with two views, mocked providers and a restarted Hub.
   Publish setup and recovery instructions and a safe example environment.

## Acceptance

Use distinct fake endpoints to verify request shapes and credential
isolation. Switch between providers in one chat and verify the history
and the other view. Check stale updates, busy and interrupted sessions,
reconnect, restart, removed providers, scheduled work and no credential
exposure. Test sign-in with fixtures. Leave real account authorization
and paid model traffic to the owner.

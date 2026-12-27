# Roadmap

Forward-looking design proposals — work not yet shipped. Once a
proposal lands, its durable parts move into [`docs/`](../docs/) (which
documents how things work *today*) and the proposal is pruned or marked
done.

- [Scheduled delegation budgets](scheduled-delegation.md): what the
  limit of ten starts doesn't cover yet, chiefly cost.
- [hub.md](hub.md): what a Hub doesn't do yet: installed apps, moving a
  Studio to one or sessions between two, backup, a desktop app, networks
  with no direct route, and the gaps beside local Studio.
- [remove-github-sync.md](remove-github-sync.md): taking out local
  Studio's sync through a GitHub repo, now that a Hub does that job: what
  goes, what stays, and the order.
- [rebuild.md](rebuild.md): the studio rebuilt on the new agex-ts (one
  TypeScript kernel, the world's sessions and tools): what goes, what
  stays, and the steps.
- [app-db.md](app-db.md): `agex.db`, a SQLite database for apps, kept
  in an OPFS file with a changeset log in kvgit for checkpoints and
  sync between devices.
- [app-agents.md](app-agents.md): agents in apps (agex-ts in the
  page, on the viewer's model through `agex.model`), then an app's
  needs and secrets, the agent's secrets and variables (the rebuild's
  S6).
- [site-filters.md](site-filters.md): a second browser extension
  whose agent, running inside it, writes a filter for each site the
  person submits a page from (native ads, a site's own clutter), which
  they preview, accept, and turn on or off.
- [persona.md](persona.md): the first spike of a live persona (Nuance
  Live, a voice and a face) as another way into a session: why, the
  local minter for the tokens a static site can't mint, and its
  decisions that still hold.
- [calls-design.md](calls-design.md): calls as built: a way of talking
  in one session, its shapes (direct, a front, a face), the seam voice
  services fit (Nuance Live, OpenAI GPT-Live), how a call starts with a
  recap, holds as the person moves between sessions, ends with the
  session remembering, and what the voice may do for the person.
- [siwc.md](siwc.md): the studio's agent on a person's ChatGPT plan
  through Sign in with ChatGPT (adopted): why it takes the local helper
  for the sign-in and every model request, a WebSocket per session for
  the plan's prompt cache, pairing to keep agent code from the helper,
  the spike's measurements, and what's left.

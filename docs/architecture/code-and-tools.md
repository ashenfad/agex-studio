# Code and tools

What the agent can do in a session: the tools a turn hands the model,
the TypeScript kernel behind `run_ts`, the studio's host objects, the
skills, and `ui` artifacts. The tools and the kernel are the world's
(`@agex-ts/world`); `PROFILE` in `profile.js` is what the studio grants
every session. A Hub's agent is put together in `headless/agent.mjs`.
`abilities.js` lists what each has, and `abilities.test.js` holds both to
it: give a new ability to the Hub, or say there that it lacks it.

## The tools

A turn's tools come from the world (`worldTools`, inside agex-ts's
`Session`), with the studio's added:

| tool | what it does |
|---|---|
| `terminal` | a termish shell over the session's files; the profile's commands beside its own |
| `file_write`, `file_edit` | write a file; replace a quoted passage in one |
| `view_image` | show the model an image file (only when the settings say the model takes images) |
| `run_ts` | run TypeScript in the kernel (below) |
| `sessions` | delegate: ask, list, result, cancel, keep, resume, published (see [agent-loop.md](agent-loop.md)) |
| `test_app` | act on the app in a browser (see [app-preview.md](app-preview.md)) |
| `request_secret` | ask the person for a key, granted to the session's agent by name (see Keys below) |
| `browser` | work in the session's browser tabs, through the studio's extension, while it's here (see [browser.md](browser.md)) |
| `request_sites` | ask the person for sites the session's tabs may open (see [browser.md](browser.md)) |
| `set_variables` | set or remove the session's variables, configuration anyone may read (see Variables below) |

Every call that changes the workspace commits, stamped with its tool,
so the history and undo follow the tool calls.

### Terminal commands

The profile extends termish with these commands.

- **`esbuild <entry> --outfile=<out>`** (`esbuild-terminal.js`):
  bundles JSX/TSX under `app/` (and `helpers/`) into a module the
  preview loads. esbuild-wasm loads on the first use
  (`esbuild-bridge.js`).
- **`ws-git`**: the world's agent git over the session: commits with
  messages, diffs and logs, tags, stashes, and bringing a delegate's
  work back (`ws-git merge <name>`, `ws-git checkout <name> --
  <paths>`). It reads store tags too, so `ws-git checkout
  published/<slug>/<n> -- app/` takes a published version's app.
- **`curl`** (the world's `curlCommand`): requests from the studio's
  page, sent without its cookies or other credentials (`agentFetch` in
  `profile.js`), so a site that allows only some origins answers with
  a CORS error. A key the agent has goes in as `$NAME`; see Keys below.
- **`ws-ps`** lists the session's running calls and lets the agent stop one.
- **`ws-at` and `ws-cron`** manage [schedules](agent-loop.md#schedules).
  New definitions use the browser's time zone unless given `--tz`.

## The kernel

`run_ts` runs the code as the body of an async function in a Web
Worker: the world's worker, which Vite bundles (`import workerUrl from
"@agex-ts/world/worker?worker&url"`) and the profile names
(`code.worker`). Code has the session's files as `fs`, a cache, the
host objects by name, and `ui`. A module of the session's has the host
objects, `fs`, `cache` and `env` as `import { … } from 'host'`.

- **Types are stripped**, not checked: the world's default transform,
  ts-blank-space, which loads (with the TypeScript compiler) on the
  first run, in a chunk of its own, so the studio's first load doesn't
  carry it.
- **Bare imports** load from esm.sh (`code.resolve`); a module of the
  session's own is imported by path.
- **The result** the model reads is what the code printed, its
  returned value, an error with its stack, and the `ui` artifacts it
  wrote.

## Host objects

Typed host objects (`typedHost`, their arguments checked against zod
schemas before the method runs) that code calls with `await`:

- **`web`** (`web.js`): `web.search(query, { deep })` answers from a
  web search, with numbered sources (Perplexity's Sonar on
  OpenRouter, the pro search model when `deep`);
  `web.fetch(url, question)` reads one page and answers a question
  from it (a small model with OpenRouter's `web_fetch` server tool),
  refusing an answer given without the page read.
- **`media`** (`media.js`): `media.image`, `media.speech` and
  `media.music`, each taking its arguments as one object (`{ prompt,
  path, … }`), writing the file into the workspace (in the code's own
  commit), and returning facts read from it (size, length, lyrics,
  cost). Images on OpenRouter's images endpoint (transparency, aspect,
  quality, references), speech on Gemini TTS (a `style` for
  delivery), which arrives as PCM and is written as Opus in Ogg
  (`ogg-opus.js`: the browser's WebCodecs encoder and a small Ogg
  muxer; WAV for a `*.wav` name, or where Opus can't be encoded),
  music on Lyria as MP3.
- **`pdf`** (`pdf.js`): `pdf.pages(path)`, `pdf.text(path, { pages
  })` (text with the spacing its layout implies), and
  `pdf.render(path, { pages, scale, dir })`, which writes pages as
  PNGs for `view_image`. pdf.js runs on the page (it needs a canvas),
  loaded from a CDN on first use.
- **`db`** (`agent-db.js`): the session's app database, the one its
  app reaches as `agex.db`: `db.query(sql, params?)` and
  `db.transaction([[sql, params], ...])`, and `db.tables()` (the
  app's schema, without SQLite's and the log's own tables), through
  the same client,
  worker, lock and log as the app's (`appDbs.dbFor`). Its
  checkpoints are kvsql's: `db.checkpoint(label)`, `db.checkpoints()`,
  and `db.restore(id)`, which waits for the person to allow it (a
  question in the app's tab, `db-restore.svelte.js`; a no if the turn
  that asked ends first) unless the database is at the checkpoint
  already. A delegate's
  code reaches its lead's database. A world that isn't a studio session
  (a task's scratch world) is refused rather than given a database.
- **`http`** (the world's `httpHost`): `http.fetch(url, { method,
  headers, body, as })`, `curl`'s requests from code, without
  credentials as `curl`'s are. A key goes in as `secret('NAME')`.
- **`browser`** (`browser-host.js`, only while the browser extension
  is here): the session's browser tabs from code, `await
  browser.open(url)` a tab to read and act in, for searching many sites
  at once; it never asks the person, and refuses as an error what would
  need them (see [browser.md](browser.md)).
- **`agex`** (agex-ts's `agentTasks`): tasks the agent's code defines
  (`agex.task({ name, instructions, params, returns })`, the types as
  JSON Schema) and calls like a function, or `.map`s over a list. Each
  call runs a helper agent on the person's model (`currentModel` in
  `profile.js`, a provider built from the settings at each
  request, since one agent serves every session for the page's life),
  in a scratch world of its own in memory: not a delegate, so no
  branch, no strip and no waking. `run_ts`'s description carries
  agex-ts's `AGEX_GUIDE` (`toolOptionsNow`).

`web` and `media` run on the settings' OpenRouter key, `routerKey`
(`openrouter-api.js`), whatever model runs the turns: it's the model's
key on OpenRouter, and an optional one beside a custom endpoint, whose
own key (`endpointKey`) goes only to that endpoint. Without one, a call
says it needs one, and the primer tells the agent so. Settings saved
with the single `apiKey` of before are read as the two (`migrate`): an
OpenRouter key, the service's or one that looks like it (`sk-or-`) left
behind on a custom endpoint, goes to `routerKey`, and is never sent to
the endpoint again. A host object belongs to the
agent's code: an app's code runs in the preview, which has none of
them. Delegates inherit the profile, so they have them too.

## Keys

A session's world is opened with `profileFor(name)`: `PROFILE` and a
`secrets` function, which the world calls at each use (a request, the
shell's environment, the tools' descriptions), so a key granted or
revoked while the session is open counts from the next tool call. It
returns `vault.agentSecrets(name)` (`vault.svelte.js`): each vault
entry made available to the person's agents, by its name for agents,
to its own origins; then the session's agent's grants (`agent:<name>`),
each to the origins the person approved, in place of one made
available under the same name. The agent sees names, never values: the
world fills `$NAME` and `secret('NAME')` in at a request to those
origins, and replaces an echo with the reference.

A fork's agent starts with its parent's agent's grants (`#copyApp`),
and the fork is opened again with its own profile, since a world's
fork opens with its parent's settings. A delegate opens with its top
session's settings, so it has that session's keys, and its grants are
the top session's (`agentKeyOf`). Removing a session forgets its
agent's grants; removing a delegate leaves its top session's. An
agent's grants are apart from its app's (`session:<name>`), so granting
one gives the other nothing.

**`request_secret`** (`request-secret.js`): the agent asks for a key by
`name`, `origins` and `why`. One it has already for those origins is
answered at once. Otherwise the question shows under the turn
(`KeyRequest.svelte`, its state in `key-requests.svelte.js`): the
vault's entries that cover the origins, or a new key, which goes into
the vault (`KeyChoice.svelte`, shared with an app's "This app needs…"
panel). Give it grants the entry to the session's agent for the origins
asked (`vault.grantAgent`), and the tool's result names the secret and
how to use it; Not now answers so the turn goes on; the turn ending
takes the question back. A delegate's call is refused, telling it to
say in its answer which key it needs, so the session that asked it can
ask the person.

## Variables

A session's variables (`variables.js`) are configuration anyone may
read: a service's URL, a public key. They are kept on its plane under
`variables`, so a checkout rewinds them, a fork copies them and a
bundle or a publish carries them. `profileFor(name)` gives the world a
`variables` function beside `secrets`, read at each use (`env.NAME` in
code, `$NAME` in the shell, the tools' descriptions): a top session's,
as `ChatSession.reload` last read them or `setVariables` set them, and
a delegate its top session's.

The person sets them in the session dialog's Variables section
(`SessionDialog.svelte`), the agent with `set_variables`
(`set-variables.js`), without asking, since they are public. A
delegate's `set_variables` is refused, telling it to say in its answer
which to set, as `request_secret` does. Both go through
`setVariables(changes)`, which sets or removes them (a value sets, null
removes), checked first: names as the world takes them, values strings
of 4 KB at most, 64 at most. A name is a key or a variable, not both:
it refuses a name the session's agent has as a key or the app declares
as a secret (`app/agex.json`), and `request_secret` refuses a
variable's name. A key made available to agents later under a
variable's name wins, and the variable is left out of the world. A
change is committed at once (`studio.variables`), a turn running or
not, and the studio told, so sync takes it. A record read from the
plane (a bundle's, a gist's, a sync's) is held to the same limits.
The app's page has them as `window.env` (see app-preview.md), and its
build fails on a secret `app/agex.json` declares under a variable's
name.

## Skills

`PROFILE.skills` mounts the studio's skills read-only under
`/workspace/skills/<name>/`, in every session and its forks. Each is a
directory under `src/lib/skills/` (`skills/index.js` gathers them; a
passage between `<!--tab-->` and `<!--/tab-->` is for local Studio only,
and `<!--hub-->` for a Hub's):
its `SKILL.md`, and any files beside it (references, examples) the
agent reads when the skill points to them.

- **agex-ecosystem**: what the studio is built from (agex-ts, world,
  termish, kvgit), how they fit, and each one's README with its
  version as `references/<name>.md`. The READMEs aren't files of the
  skill's directory: `packageReadmes` in `vite.config.js` reads them
  from `node_modules` at build time (`virtual:package-readmes`), since
  a package's `exports` don't offer its README to an import.
- **interactive-app**: building an app under `/workspace/app`, the
  JSX path with `esbuild`, data from the agent to the app, checking it
  with `test_app` (and checks that mean something), browser features,
  assets, workers, an agent in the app (`agex.task`, and designing
  one), and what doesn't work.
- **making-videos**: a video as an app on the HyperFrames runtime:
  the page (runtime first, a 1920×1080 stage, its own controls over
  `window.__player`), scenes and crossfades, CSS and Anime.js on the
  video's clock, what breaks scrubbing, narration and music from
  `media`, scenes as modules, long videos with delegates, and the
  `test_app` checks (`#root` frames in a grid, the backwards scrub,
  the voice's sync), and exporting a file. References: a working page,
  its exporter (`export.js`: frames drawn with html-to-image, the
  clips mixed offline, encoded with WebCodecs and muxed with mp4-muxer,
  or webm-muxer where H.264 or AAC can't be encoded, all in the
  viewer's browser), a narrated scene module, and two HyperFrames
  guides (Apache-2.0, with their license).
- **pixel-art**: sprites, scenes, animations and sheets as code with
  [pxl](https://github.com/crsolver/claude-pxl) (MIT): its DSL, the
  workflow (build only what changed, look at the upscaled preview, fix
  by palette keys with `ascii`), using the files in an app, and pxl's
  habits for clean pixel art. References: `pxl.js`, which does what
  pxl's Node CLI does from `run_ts` (pxl's engine imported from esm.sh
  at a pinned commit, art files run at their own line numbers so
  errors point into them, PNGs from OffscreenCanvas, GIFs with pxl's
  encoder), and pxl's API reference and lighting guide, with its
  license.
- **media**: the `media` calls, their options, voices, costs, and
  how an app uses the files.
- **scheduling** covers [reminders and recurring checks](agent-loop.md#schedules),
  including a TypeScript example that wakes the agent only when an item
  comes into stock, safe previews and diagnosing failed runs.

The world lists the skills in the tool instructions; the agent reads
one with `cat`. The Files tab hides `skills/`.

## `ui` artifacts

With `code.ui` on, code gets a fresh `ui` object each run; when the
run ends the world writes what it holds under `/workspace/ui` by kind
(a Plotly spec as `.plotly.json`; records or an Arrow table as
`.table.json`; stat and callout cards as `.cards.json`; image bytes, a
data URL, a Blob or an OffscreenCanvas as an image; a `/path` as a
pointer to a file the code saved), committed with the run, and names
them in the result (`[ui artifacts: name -> path, …]`).

A reply embeds one with markdown image syntax,
`![revenue](/workspace/ui/revenue.plotly.json)`. `artifacts.js`:

- `splice(text)` splits a reply at its embeds, leaving those inside
  code blocks and code spans as text;
- `artifactsOf(results)` reads the artifacts a run's tool results
  name; `unembedded` lists those the reply doesn't embed, shown after
  it.

`Artifact.svelte` renders a file by its kind (`artifactKind`): a chart
(`PlotlyChart`), a table (`DataTable`, its cells escaped unless
they're strings, which render as sanitized inline markdown), a row of
cards, an image, HTML in a sandboxed iframe, or text. It reads the
file as the reply's run left it: at the commit the next turn started
from (`ChatSession.endOf(i)`, a frozen view from `viewAt`), and as it
is now for the latest reply. So a name the agent reuses (`ui.chart`
every turn) changes only the replies after.

## Files the person adds

The Files tab's Upload and From Drive (`drive-import.js`, Google
Identity Services and the Picker, the token held only for the
downloads) write into `/workspace/uploads` as one commit
(`ChatSession.importFiles`, `{tool: "import"}`); a Google Doc, Sheet
or Slides deck is exported as text, `.xlsx` or PDF. The primer tells
the agent where uploads land.

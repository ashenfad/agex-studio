# Deploy

How the studio gets from `git push` to `agex.studio`, and the checklist
for a deploy.

## Where it lives

GitHub Pages serves the static `dist/` from `main`; the custom domain is
`public/CNAME` (`agex.studio`). There's no backend.

The preview's apps run on a second origin, `apps.agex.studio`, served by
GitHub Pages from [agex-studio-apps](https://github.com/ashenfad/agex-studio-apps):
a static bootloader (and the OAuth relay page) the studio's preview
iframe loads, then posts the built app to. It deploys on its own; the
studio only needs it up. The bootloader takes an app only from a studio
at `agex.studio`, or from `localhost` on port 5173 or 4173 (dev and
`vite preview`).

`test_app`'s hidden tests load the same bootloader from a third origin,
`https://agex-studio.github.io` (the build's `VITE_TEST_APPS_ORIGIN`),
published by [agex-studio.github.io](https://github.com/agex-studio/agex-studio.github.io)
as a copy of agex-studio-apps' `main` without its `CNAME` and OAuth
relay. agex-studio-apps asks it to redeploy on each push to `main`
(`repository_dispatch`, with the secret `TEST_ORIGIN_DISPATCH_TOKEN`),
and it redeploys daily besides. Both must serve the same bootloader:
a change the studio relies on has to reach both before the studio
ships.

## Build

```
git push origin main
    ▼
GitHub Actions: .github/workflows/deploy.yml
    ▼
build: install, then vite build → dist/   (Google ids from repo secrets)
    + the site-filter extension: its zip into dist/, its crx build
    ▼
sign: from a fresh checkout, nothing installed   (EXTENSION_CRX_KEY, FILTERS_CRX_KEY)
    both extensions' signed packages into dist/extension/
    ▼
actions/deploy-pages publishes dist/
    ▼
agex.studio
```

What `vite.config.js` adds to a plain Vite build:

- **`dist/run/index.html`**, a copy of `dist/index.html`. A published
  session's link is `/run/?gist=…`; Vite's dev server answers any path
  with the page, GitHub Pages doesn't, so the page has to exist there.
  Assets load by absolute path (`/assets/…`), so it works from `run/`.
- **The world's worker**, imported as
  `@agex-ts/world/worker?worker&url` and bundled as a worker entry
  (`dist/assets/worker-*.js`), its URL passed in each session's
  profile.
- **`dist/extension/agex-studio-extension.zip`**, the browser
  extension's site build zipped, which the help page offers for
  loading unpacked (see [browser.md](../architecture/browser.md)).
- **Chunks:** the entry (`index-*.js`, about 390 KB gzipped) loads
  first; the TypeScript type stripper and its compiler (about 1 MB
  gzipped) come in a chunk of their own on the first code run, and
  esbuild-wasm on the first `esbuild`.

`deploy.yml` installs with pnpm (`pnpm install --frozen-lockfile`)
and runs `pnpm build`, taking agex-ts's packages from npm.
`.github/workflows/test.yml` runs the same install, then the typecheck,
the tests and the build, on pushes to `main` and every pull request, so a
pull request's checks build what the deploy would; its `extension` job
runs the extension's end-to-end tests in Chromium.

The Google ids stay as they are: `VITE_GOOGLE_CLIENT_ID` and
`VITE_GOOGLE_API_KEY`, from the repo's secrets.

The extensions' downloads, beside the browsing extension's zip in
`dist/extension/`:

- **The site-filter extension's zip** (`agex-site-filters.zip`), made by
  the build job (`extensions/filters/build.mjs --site --download dist`),
  since that extension bundles packages. The build job also makes its
  crx build, unpacked, for the sign job.
- **Both extensions' signed packages** (`agex-studio.crx`,
  `agex-site-filters.crx`) and their update manifests (`updates.xml`,
  `site-filters-updates.xml`), made by the `sign` job:
  `node extension/build.mjs --sign dist --filters <the filter extension's
  crx build>`, from a fresh checkout with nothing installed, so the keys
  meet no package or install script. Each extension has its own key, in
  the secrets `EXTENSION_CRX_KEY` and `FILTERS_CRX_KEY` (PEM). The sign
  job takes the site from the build job, adds the packages, and uploads
  it for the deploy. Without either secret it fails, and with it the
  deploy.

The dev server and `pnpm build` make neither the filter extension's zip
nor any package. The keys' public halves are `extension/crx-key.pub` and
`extensions/filters/crx-key.pub`; the keys themselves are kept only as
those secrets and wherever the maintainer backs them up. Lost, a key
can't be read back: a new one means a new extension id, and people who
installed the old package have to install afresh.

## The checklist

For a larger change, before merging:

- [ ] `pnpm build` locally: `dist/run/index.html` is there, and
      `dist/assets/` has the entry, the type-stripper chunk and the
      worker.
- [ ] `pnpm preview` (port 4173, which the bootloader accepts): a turn
      on a real model works, and the preview shows an app.
- [ ] The pull request's Tests run passes: its build is the deploy's
      (above).

Then, once Pages has deployed, on **agex.studio** in a fresh browser
profile, the checks the change touches (all of them for a release of
agex-ts):

- [ ] **First load.** The network panel: the entry chunk about 390 KB
      gzipped; the type-stripper chunk not loaded until the first code
      run.
- [ ] **A turn** on a real model (OpenRouter key; Muse Spark or the
      default model): it streams, runs code, writes files, and a reload
      shows it again.
- [ ] **The preview**, through `apps.agex.studio`: ask for a small app;
      it renders beside the chat and rebuilds as its files change.
- [ ] **`test_app`**, through `agex-studio.github.io`: the agent checks
      the app it built; with vision on, its screenshot comes back.
- [ ] **Rich replies**: ask for a chart and a table; both render in the
      reply.
- [ ] **Sync** with a real fine-grained token: a private repo with a
      README, a token with Contents read and write on it alone, connect
      in settings, then two browsers: a session made in one appears in
      the other, a turn in either syncs, and an app's saved data
      follows. *Not verified before the switch: every live run used a
      classic token.*
- [ ] **Publish** a session with an app to a gist, then open its
      `/run/?gist=…&play=1` link in a fresh browser with no model key:
      the app alone shows; "how it was made" shows the conversation.
      *Not verified before the switch on the real host: `/run/` was
      checked in dev only.*
- [ ] **An app that calls an agent**: publish an app using `agex.task`;
      in a fresh browser with a model key, its first call asks ("This
      app needs…", your model), and allowing it runs the task.
- [ ] **Google Drive import** (the Files tab, "From Drive"): sign-in, the
      Picker, a file lands in `uploads/`. The OAuth client must list
      `https://agex.studio` among its JavaScript origins. *Not verified
      before the switch: sign-in can't run headless.*
- [ ] **The leave warning**: with a turn running, closing the tab asks
      first.

## Watching, and rolling back

There's no telemetry: what goes wrong shows in the browser's console
and the chat's error line. After a deploy, watch the console on the
checks above, and the Actions run.

Roll back by reverting and pushing:

```bash
git revert <bad-commit>
git push origin main
```

Pages redeploys in a couple of minutes. The studio before the rebuild
stays in `main`'s history (and its packages on npm): the rebuild came
in as one merge commit, `c3bf570`, and `git revert -m 1 c3bf570` would
bring the old studio back. Sessions don't move between the two: each
keeps its own IndexedDB data (the rebuild's database is
`agex-studio`), so going back leaves the rebuild's sessions in place
for when it returns.

Hashed asset names make a new deploy's files new URLs; a tab open
across a deploy keeps its old code until it reloads.

## Conventions

`main` deploys on every push; there's no staging. Larger changes go
through a pull request into `main` (Codex reviews it).

## Design notes

**Why GitHub Pages?** Free, fast for a static app, the custom domain
works without a paid tier, and Vite's output fits it as it is.

**Why a second origin for apps?** An app's code runs in a page that
can't reach the studio's storage, its keys or its DOM: the preview's
iframe loads from `apps.agex.studio`, and the two talk only by
`postMessage`, each checking the other's origin.

**Why a third for tests?** `apps.agex.studio` is same-site with
`agex.studio`, so the browser runs its frames in the studio tab's
process, on its main thread. A test's screenshot, which can take
seconds on a large page, would freeze the tab, and the decoded images
it leaves would stay in the tab's memory. A `github.io` origin is at
another site (`github.io` is on the Public Suffix List), so Chrome and
Firefox run test frames in a process apart from the studio's, which
exits once no test is using it. Tests that overlap in one tab share
that process, and as frames of one origin they can reach each other,
as every app frame at `apps.agex.studio` already can. GitHub Pages
can't send the `Origin-Agent-Cluster` header that would isolate a
subdomain instead.

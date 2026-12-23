# Chromium execution worker

Use one runner per Hub. Pass `runner.worker` as the world's
`profile.code.worker` and await `runner.close()` during shutdown. Studio uses
the worker factory in `@agex-ts/world` to start the Chromium transport.

`createChromiumRunner({ executablePath })` takes the path of a Chromium.
The default is Playwright's (`pnpm exec playwright install chromium`).
Chromium must be able to start its sandbox as an unprivileged user.

Playwright starts one headless browser on demand. Give it no profile,
personal tabs, Studio settings or Hub environment. Each run gets a new
offline context, a tiny trusted page on an intercepted origin and the
installed world module worker. The worker exchanges typed messages with
the kernel. Only the kernel handles workspace and host calls. Keep the
execution browser separate from app tests and authenticated browsing.

**npm packages** load by `import` from esm.sh, and only from there
(`packages.js`). The Hub fetches them and hands them to the worker, whose
context stays offline: code has no `fetch` or socket. The Hub keeps what
it fetched for ten minutes. An import's address is still something code
can send out, to esm.sh alone.

**PDFs** for the agent's `pdf` open in this browser too (`pdf.js`), each in
an offline context of its own (`page.js`), with the pdf.js release local
Studio uses. **Speech** from `media` is encoded as Opus in one too
(`opus.js`). It stays a WAV if that fails. **Images** are re-encoded
in one (`images.js`): a large one a tool returns, before the session keeps
it, and any still too large for a model, on its way out. An agent's own
files stay as it wrote them.

**`esbuild`** bundles an app's JSX in one as well (`esbuild.js`): local
Studio's own bridge and esbuild-wasm, at the pinned release. It's handed the
source under `app/` and `helpers/`, and has no files or network to reach
beyond that. Each build starts it afresh, in about half a second.

**The network** is the kernel's, not the worker's: `http` and `curl` run in
the Hub's process on `headless/browser/public-fetch.js`, which connects only
to public addresses, on port 443.

Local world modules travel over the kernel protocol. The Hub must
authorize every host operation independently, including calls that could
access the network, and only send public profile values to code. Run only
work you trust: resource limits and a review of the isolation are [still
to come](../../roadmap/hub.md#isolation).

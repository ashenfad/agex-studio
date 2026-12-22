# Hub Chromium tools

This browser is for sites and app tests. The agent's code runs in
[another](../chromium/README.md), for the reason in
[hub.md](../../docs/architecture/hub.md#what-the-agent-can-do).

A Hub owns one managed browser and opens it on first use. Install
the pinned Playwright Chromium with `pnpm exec playwright install chromium`,
or point `executablePath` at a compatible local executable. Chromium's process
sandbox must work. No extension, personal profile or display is needed.

```js
import { createManagedBrowser } from "./browser/index.js"

const managed = createManagedBrowser()
const tools = managed.tools({ ws, allowedSites: () => ["example.org"] })
try {
    // Include these tools in the session's Agent.session options.
} finally {
    await managed.close()
}
```

Keep one tool pair per session. A synchronous `allowedSites` returns the
session's current grants as bare domains, including their subdomains.
Omitting it denies every site. The Hub supplies grants and must handle
owner approval before adding sites. `asks.confirm(name, { step, title, url },
signal)` resolves to the owner's yes or no to a step that commits. Without
`asks`, such steps are refused.

`browser` is local Studio's own tool (`src/lib/browser-steps.js`). It reads,
clicks, types, chooses, scrolls and takes screenshots on public HTTPS sites,
which show as in any browser. `pages.js` answers the calls the
[extension](../../extension/README.md) answers for local Studio, with the
extension's code for reading a page and taking a step in it (`outline.js`,
`steps.js`). A change to either reaches both. On the Hub:

- **Each tab is signed out.** A session has up to eight, each with an empty
  context of its own. The person can't reach them, so there's no `handoff`.
  A CAPTCHA or a login ends the way there. Some sites turn away a headless
  browser, which doesn't hide that it is one.
- **The agent's code reaches the same tabs** (`browser` in `run_ts`), as
  local Studio's does (`src/lib/browser-host.js`), on the same grants. It
  never asks the owner: a step that commits is refused, and so is a site
  that isn't allowed. A delegate's code has the delegate's tabs, and an
  `agex.task` helper has none. Give each `tools()` of a session the same
  `tabs` map, and `browserHost(browserOf(tabs))` finds them.
- **A step that commits** (book, pay, send, …) waits for the owner's yes on
  a card in its chat (`../approvals.mjs`). It's the extension's guard rail, by
  the control's name, with the same gaps. The tab stays open and asleep
  until they answer.
- **What a step opens in a new tab** opens as a tab of the session's, if its
  site is allowed. A form sent to a new tab isn't, since what it sent would
  be lost.
- **A page's own dialogs are answered at once:** an alert is accepted, and a
  question gets a no. The agent is told what each said.

- **A grant covers where a tab goes** (`pages.js`), as the
  [extension's](../../extension/README.md) does. Each load of the tab
  itself is checked before it's sent, redirects included, and one to
  anywhere else is stopped, whether the agent or the page sent it there.
  What a page loads for itself, from any public site, isn't held to the
  grants. Popups are blocked, and what one asks for is never sent:
  full Chrome opens a link's new tab even when told not to, where the
  headless shell doesn't.
- **Nothing reaches this machine or its network** (`proxy.js`). Pages run
  their own code here, so all of the browser's traffic goes through a
  proxy in the Hub. It tunnels to port 443 only. It looks up each host
  itself, refuses one with a private, loopback or link-local address, and
  connects to the address it checked. Sites with only IPv6 don't open.
- **A page runs only while it's used.** Its scripts are off between
  calls. A tab unused for 15 minutes closes, as does one still hanging
  when a call on it runs out of time (a minute) or is stopped.

`test_app` (`test-app.mjs`) is local Studio's own (`src/lib/test-app-run.js`),
bundled with Vite on first use and run on a page here. The app loads in a
frame at the apps origin, as in a preview, with the same import map,
actions and stand-ins. Each call has a fresh context.

- **The app is on the public internet**, through the same proxy, which
  keeps it off this machine and its network.
- **What it asks of Studio comes to `reach`:** its session's variables,
  a copy of its database that's deleted after the call, and its agent
  calls on the session's model, metered as in a preview. A request that
  names a secret is refused. A test asks nobody, so a call that would
  need the person's yes fails.
- **Only the test's own page is answered.** Playwright's bindings are
  visible to every frame, the app's too, so each call is checked against
  the page's main frame and address.
- **WebGL draws on a Mac's graphics chip.** The headless shell would draw it
  in software, so `index.js` asks for Metal there. Elsewhere it's what
  Chromium picks, which may be software. When an app under test uses WebGL,
  the result says what drew it, so the agent knows whether its timings mean
  anything. There's no WebGPU. The browser for the agent's code is unchanged.
- **Not here:** `live`, and the person's app storage.

The page is served at `https://agex.studio/hub-test/`, since the apps
origin takes apps only from a Studio it knows. Nothing reaches the real
site. Neither tool exposes a Node binding to a site's page, or shares the
TypeScript worker's browser.

Run `pnpm exec vitest run headless/browser` to check policy and validation.
Set `CHROME` to a Chromium executable for the rendering tests. They run
real Chromium with in-memory test apps on a stand-in apps origin, HTTPS sites served on loopback
(`openssl` makes their certificate), and a server no page may reach.

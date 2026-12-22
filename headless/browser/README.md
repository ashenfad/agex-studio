# Hub Chromium tools

A headless Hub owns one managed browser and opens it on first use. Install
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
owner approval before adding sites.

`browser` opens public HTTPS sites as a browser shows them, with their
scripts, styles and images, to read, scroll and take screenshots of. Each
of a session's eight possible tabs has an empty context of its own, so
it's signed out. Clicking, typing, sign-in and handing a tab to a person
are unavailable. Some sites turn away a headless browser, which doesn't
hide that it is one. A read says when it met a CAPTCHA or bot check.

- **A grant covers where a tab goes** (`pages.js`), as the
  [extension's](../../extension/README.md) does. Each load of the tab
  itself is checked before it's sent, redirects included, and one to
  anywhere else is stopped. What a page loads for itself, from any public
  site, isn't held to the grants. Popups are blocked.
- **Nothing reaches this machine or its network** (`proxy.js`). Pages run
  their own code here, so all of the browser's traffic goes through a
  proxy in the Hub. It tunnels to port 443 only. It looks up each host
  itself, refuses one with a private, loopback or link-local address, and
  connects to the address it checked. Sites with only IPv6 don't open.
- **A page runs only while it's used.** Its scripts are off between
  calls. A tab unused for 15 minutes closes, as does one still hanging
  when its call runs out of time (a minute) or is stopped.

`test_app` (`test-app.mjs`) is local Studio's own (`src/lib/test-app-run.js`),
bundled with Vite on first use and run on a page here. The app loads in a
frame at the apps origin, as in a preview, with the same import map,
actions and stand-ins. Each call has a fresh context.

- **The app is on the public internet**, through the same proxy, which
  keeps it off this machine and its network.
- **What it asks of Studio comes to `reach`:** its session's variables, a
  copy of its database that's deleted after the call, and its agent calls
  on the session's model, metered as in a preview. A test asks nobody, so
  a call that would need the person's yes fails.
- **Only the test's own page is answered.** Playwright's bindings are
  visible to every frame, the app's too, so each call is checked against
  the page's main frame and address.
- **Not here:** `live`, the person's app storage, and keys.

The page is served at `https://agex.studio/hub-test/`, since the apps
origin takes apps only from a Studio it knows. Nothing reaches the real
site. Neither tool exposes a Node binding to a site's page, or shares the
TypeScript worker's browser.

Run `pnpm exec vitest run headless/browser` to check policy and validation.
Set `CHROME` to a Chromium executable for the rendering tests. They run
real Chromium with in-memory test apps on a stand-in apps origin, HTTPS sites served on loopback
(`openssl` makes their certificate), and a server no page may reach.

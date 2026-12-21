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
Omitting it denies every site. An empty browser profile and a script-free
document make this first browser useful for anonymous **reading**. It
fetches the top-level HTML or text over HTTPS, checks the grant and a
public IPv4 destination at every redirect, then renders offline. Each of
the session's eight possible tabs has its own context. Close unused tabs.
Scripts, external assets, login, user handoff and committing actions are
unavailable. The Hub supplies grants and must handle owner approval before
adding sites.

`test_app` starts with a fresh context every call. It serves files from
`app/` locally in memory. Use relative references to local assets, CSS
and JS. Each reload keeps this call's local storage. The next call starts
empty. There is no live preview, Studio bootloader, service access,
`agex.db` or network access provided by this tool. Use trusted fixtures
during M4. Browser request controls by themselves do not replace host
network isolation for untrusted content. Neither tool exposes a Node
binding to a page or shares the TypeScript worker's browser.

Run `pnpm exec vitest run headless/browser` to check policy and validation.
Set `CHROME` to a Chromium executable for the rendering test. It runs real
Chromium with an in-memory test app and stubbed HTTPS responses.

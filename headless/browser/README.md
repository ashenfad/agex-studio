# Hub Chromium tools

Two browsers, for sites and for app tests. The agent's code runs in
[another](../chromium/README.md), for the reason in
[hub.md](../../docs/architecture/hub.md#what-the-agent-can-do).

- **The Hub's own browser** (`own-browser.js`), where agents visit sites.
- **`test_app`'s** (`index.js`), which keeps nothing from one call to the
  next. It may have the next call's page
  [set up ahead](../../docs/architecture/app-preview.md#a-page-set-up-ahead).

Each opens on first use. Install the pinned Playwright Chromium with
`pnpm exec playwright install chromium`, or point `executablePath` at
another Chromium. Google's own Chrome won't load the extension the first
one needs. Chromium's process sandbox must work.

```js
import { createManagedBrowser } from "./browser/index.js"

const managed = createManagedBrowser({ directory, window: true })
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

`directory` is the Hub's folder. Without one, the profile is temporary.

## The Hub's own browser

`browser` is local Studio's own tool (`src/lib/browser-steps.js`). It reads,
clicks, types, chooses, scrolls and takes screenshots on public HTTPS sites.
`tabs.js` answers the calls the [extension](../../extension/README.md)
answers for local Studio, by passing them to that extension, loaded in the
Hub's browser.

- **It starts as a person's browser does,** not in Playwright's automated
  mode, which marks the browser as a test tool the whole time, also while
  a person is using it. Our extension's debugger is on a tab only while an
  agent works in it, and 20 s after. Nothing about the browser is
  disguised: a site can still judge by how the agent behaves, and turn it
  away or show a CAPTCHA.
- **Its profile lasts** (`browser/profile` in the Hub's folder), so a
  sign-in made in its window is there after a restart. One profile serves
  every session. The keychain isn't used, so the sign-ins are as private
  as the folder is.
- **Its window starts minimized,** and agents' tabs open in it behind
  whatever is in front, in a group named for the session. Tabs a person
  opens there are never listed to an agent or touched, unless they share
  one. Without a screen, or with
  `--no-window`, the same browser runs headless. More sites turn that
  away.
- **The extension connects out to the Hub** (`extension/hub`). It asks the
  proxy, the browser's only way out, for a name only that proxy knows, and
  sends a token made for this start, from a file of its own that no page
  can read. No port is opened for it, and no page can reach it.
- **A Hub that's killed leaves its browser running,** and the next one ends
  it before it starts its own on the same profile. A Hub that stops in the
  usual way closes it.
- **The agent's code reaches the same tabs** (`browser` in `run_ts`), as
  local Studio's does (`src/lib/browser-host.js`), on the same grants. It
  never asks the owner: a step that commits is refused, and so is a site
  that isn't allowed. A delegate's code has the delegate's tabs, and an
  `agex.task` helper has none. Give each `tools()` of a session the same
  `tabs` map, and `browserHost(browserOf(tabs))` finds them.
- **A step that commits** (book, pay, send, …) waits for the owner's yes on
  a card in its chat (`../approvals.mjs`). It's the extension's guard rail, by
  the control's name, with the same gaps. The tab stays open until they
  answer.
- **A page's own dialogs are answered at once:** an alert is accepted, and a
  question gets a no, unless the owner is using that tab. The agent is told
  what each said. Downloads are refused, and so are the camera,
  notifications and the like. The browser makes no sound.
- **A grant covers where a tab goes,** as in the extension: each load of
  the tab itself, redirects included. What a page loads for itself, from
  any public site, isn't held to it. A tab a page opens is the session's
  too, or is closed at once when its site isn't allowed, though its first
  request may have been sent.
- **Nothing reaches this machine or its network** (`proxy.js`). All of the
  browser's traffic goes through a proxy in the Hub. It tunnels to port 443
  only. It looks up each host itself, refuses one with a private, loopback
  or link-local address, and connects to the address it checked. Sites with
  only IPv6 don't open.
- **It blocks ads and trackers** (`ad-rules.js`), by uBlock Origin Lite's
  rules, fetched from its repository as the browser first starts and again
  once they're a week old. Only the rules that block, or let through, a
  part of a page are taken. Chromium applies them for an extension of ours
  that has no code and can read no page. So an ad's space may stay blank,
  and a site that turns blockers away may turn this one away.
  `--no-ad-blocker` leaves it out. Without the lists, the browser starts
  without it.
- **Eight tabs a session.** One unused for 15 minutes closes, as does one
  still hanging when a call on it runs out of time (a minute) or is
  stopped.

### Seen from a device

`views.js` is the owner's view of this browser from Studio's **Browser**
tab (`src/lib/hub/HubBrowser.svelte`), over a port of the device's own
(`browserPort`). `extension/hub/view.js` draws the pages and passes on what
the owner does.

- **A tab comes as pictures** (`Page.startScreencast`), sent only when the
  page changes. A view has two at most on their way, so a slow
  connection skips some instead of falling behind.
- **A large page is drawn small while it moves,** and sharp once it has
  held still for a quarter of a second. A phone's is always sharp. A view
  that had to skip pictures gets one of how the page ended up.
- **A page that moves comes as video** (`extension/hub/capture.js`) to a
  device that can play it: less data, and more pictures a second. Once it
  holds still, a sharp picture of it follows. Where filming or playing
  fails, and where two devices look and one can't play it, it stays pictures.
- **A device sends each move at once.** None waits for the Hub to say it
  has the ones before (`src/lib/hub/port-channels.js`), or a slow
  connection would play them on after the finger has stopped.
- **Moves that wait are merged** into the latest, and turns of the wheel
  added up, so a page slower than the pointer doesn't go on after it has
  stopped. Clicks and keys keep their place, after the scrolling before
  them.
- **A tab in use has the device's size,** with touch on a phone. One only
  watched keeps its window's, and is drawn smaller.
- **The owner's own tabs are theirs.** They open only https pages, through
  the same proxy. No agent sees one until it's shared with its session,
  to read or to act in too, on the site it's on. A shared tab is never
  closed for the agent.
- **A session shows its own tabs:** its agents', those shared with it, and
  those the owner opened from it, with popups where the tab they came
  from is. The others are in a menu. Agents never see each other's. It's
  one browser all the same, so a sign-in made in one session is there in
  all.
- **An agent's tab is watched until the owner takes it over.** The agent's
  calls on it then wait, its hold to the session's sites is off, since a
  sign-in may go by another, and what the agent had read of it is stale.
  It goes back when the owner says so, when they answer the agent's
  request for it, or two minutes after no device of theirs shows it. A
  step under way as it's taken stops. Code (`run_ts`) doesn't wait: it's
  told the tab is in use.
- **A handoff** (a login, a CAPTCHA) is a question in the session's chat,
  as a step that commits is. Its card opens the tab. In a turn nobody
  started, either one gives up after ten minutes without an answer, and
  the agent goes on without it.
- **What the owner types is passed on and kept nowhere:** not in the
  ledger, a log, an error or the chat. What the page then shows, an agent
  working in it can read.
- **Not here:** passkeys, a password manager's filling in, choosing a file
  to upload, and downloads. Some sites may still refuse a sign-in made
  this way; the browser's own window, at the Hub, is the other way.

The debugger is on a tab while it's looked at, the owner's own too.

## Testing an app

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
- **`live`** acts on no page here but on the preview the person has open
  ([hub.md](../../docs/architecture/hub.md#apps)).
- **Not here:** the person's app storage.

The page is served at `https://agex.studio/hub-test/`, since the apps
origin takes apps only from a Studio it knows. Nothing reaches the real
site. Neither tool exposes a Node binding to a site's page, or shares the
TypeScript worker's browser.

Run `pnpm exec vitest run headless/browser` to check policy and validation.
Set `CHROME` to a Chromium executable for the rendering tests. They run
real Chromium, without a window, with in-memory test apps on a stand-in apps origin, HTTPS sites served on loopback
(`openssl` makes their certificate), and a server no page may reach.

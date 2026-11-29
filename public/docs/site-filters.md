# Site filters

The studio's second extension tidies the sites you choose. On a site,
its toolbar button offers **Filter this site**: the page goes to an
agent that runs inside the extension, which writes a filter for that
site, hiding the clutter and native ads that filter lists miss. The
filter goes on when it's ready, and you can undo it, ask for changes,
or turn it off.

It's apart from the browsing extension, and needs neither it nor the
studio: its agent runs in the extension, on your own model and key.

## What it does with a page

- **A page you submit goes to your model's service,** as anything an
  agent reads does, and stays on this device as one of the site's
  pages until you forget the site. The popup says so before you send
  it, and warns you when the page has a password field.
- **The agent reads only the pages you submit.** It runs in a sandbox
  that can't connect anywhere, and your key never reaches it.
- **A filter goes on only on a site you've given the extension**
  (Chrome asks when you submit its first page), and stays within that
  site. Every one is a click from undone, and **Pause** stops them all.

The agent runs only when you ask it to, and the extension's settings
page lists each run: what it was asked, what it did, and the tokens it
used.

## Installing

It isn't in the Chrome Web Store, so Chrome loads it from a folder:

1. [Download the extension](/extension/agex-site-filters.zip) and
   unzip it. Keep the `agex-site-filters` folder somewhere it can stay:
   Chrome loads it from there each time it starts.
2. Open `chrome://extensions` and turn on **Developer mode** (top
   right).
3. Click **Load unpacked** and choose the `agex-site-filters` folder.
4. Pin it from Chrome's puzzle-piece menu, open its popup and click
   **Model and settings**: choose your model and enter your key.

## Updating

Loaded from a folder, it doesn't update itself, and the studio can't
see it to say a newer one is out. Download it again now and then, put
the new `agex-site-filters` folder where the old one was (replacing
it), and click **↻** on its card in `chrome://extensions`.

## Removing

Click **Remove** on its card in `chrome://extensions`. Its filters,
and the pages and sessions it kept, go with it.

## On Android, in Bare

[Bare](https://github.com/BareBrowser/bare-browser), a Chromium for
Android that runs desktop extensions, installs it from a signed
package (a `.crx` file) as it downloads:

1. Open this page in Bare and
   [download the extension's package](/extension/agex-site-filters.crx).
2. When the download finishes, Bare offers to install it, listing what
   it may do; confirm.
3. Open its popup, click **Model and settings**, and choose your model
   and key.

The package names the studio's update manifest, so Bare should fetch
a newer one on its own, as it starts and every few hours. Remove it
from Bare's **Extensions** page. Running the agent on a phone is new
and little tried.

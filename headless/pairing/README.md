# Pairing a Hub

How the connection works is in
[hub.md](../../docs/architecture/hub.md#transports). Opt in per Hub.
With Node 24, sandboxed Chrome and an initialized Hub, create a private
GitHub repository with a README. In the private Hub directory's `.env`,
set `HUB_SIGNAL_REPO=owner/repository`. Start with a dedicated repo. The
Hub creates the `studio-signaling` branch.

Run `gh auth login` on the host first, or set `HUB_SIGNAL_TOKEN` in
that same file to a fine-grained token scoped to this repo with Contents
read and write. SSH alone cannot authorize the REST calls. Keep the file
and `pairing.sqlite` private. Restart after rotating credentials.

```sh
CHROME=/path/to/chrome node headless/cli.mjs serve --dir /path/to/hub \
  --origin https://agex.studio --scripted
```

Omit `--scripted` for a configured model. The URL and temporary token on
stdout still authorize local development access. The origin flag applies
to that loopback path. Remote access uses the terminal and device keys.

- Compare all eight digits on the requesting device with the terminal.
  Only approve a request you initiated. Type the displayed
  `approve REQUEST CODE` command if they match or `deny REQUEST` to refuse.
  The name is just a label. The device must also confirm the match.
- Use `devices` to list trusted devices and `revoke ID` to disconnect a
  device and prevent that key reconnecting. Revoke its token separately
  on GitHub. Offline copies remain readable. Keep stdin open for new
  approvals. Previously approved devices can reconnect unattended.
- To offer an existing app database to paired devices, add
  `--share-db SESSION` at startup for each approved session. Each
  connection checks the grant against the Hub's registry. This does
  not install the app or copy its assets. No databases are offered by
  default. Paired devices act as the same owner for Studio operations.

Signaling writes short-lived SDP offers and answers, the Hub UUID and
name. This may disclose IP addresses in Git history, even after cleanup.
Google STUN sees the peer's public IP. WebRTC carries Studio data directly.
There is no relay. Restrictive NAT, firewalls or browser policies can
prevent connection. Try another network. Live peers can keep working
during a GitHub outage.

The Hub checks every second. Unchanged responses use conditional
requests, which don't count against GitHub's hourly limit. The Spoke
polls every second only while waiting for an answer, up to 90 seconds.
**Settings** shows how long each step of its last connection took. GitHub
rate limits and retries can add delay. Avoid frequent manual reconnects.

## Connect from Studio

Choose **Connect a Hub** in the menu above the sessions, then **Pair
with GitHub**. Name this device. Use the existing sync token only if that repository
is also the Hub's private signaling repo. Otherwise enter a fine-grained
token scoped to the signaling repository with Contents read and write.
Studio checks writable repositories and offers a choice if needed.
Choose **Request pairing**, compare both codes and confirm on both
devices. Studio then shows the Hub's sessions.

Pairing saves a separate credential. It never enables GitHub session
sync. If already enabled, that feature continues working independently
for the sessions in this browser. The Hub's connects directly and caches
only the roster and requested sessions. The menu above the sessions
switches between the two.

The Spoke reconnects in the foreground with the saved device key.
Closing the tab disconnects. Choose **Settings → Update token** to
replace the pairing token. If a Hub key changes, check
with the owner before removing downloads, forgetting and pairing again.
The Studio window and browser profile are trusted. Keep generated apps
on their isolated origin. The private key and token are encrypted in
IndexedDB with a separate window-only secret. A same-origin worker can
disrupt storage. Code running in the Studio window can access the keys.

A matching installed app database syncs on connection and on Hub
notifications. While the Hub view stays visible, it checks for local
edits every ten seconds. Keep that view open to send offline changes.
A blocked edit needs attention in the app. Studio has no page that
installs an app yet ([roadmap](../../roadmap/hub.md#installed-apps)).

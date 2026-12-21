# Pairing a headless Hub

Opt in per Hub. With Node 24, sandboxed Chrome and an initialized Hub,
create a private GitHub repository with a README. In the private Hub
directory's `.env`, set `HUB_SIGNAL_REPO=owner/repository`. Start with
a dedicated repo. The Hub creates the `studio-signaling` branch.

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

The Hub checks about every five seconds (at most 720 idle checks/hour).
Unchanged responses use conditional requests. The Spoke polls every
1.5 seconds only while waiting for an answer, up to 90 seconds. GitHub
rate limits and retries can add delay. Avoid frequent manual reconnects.

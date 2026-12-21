# M6b · Pair a browser with the headless Hub

Keep This device, one connected Hub and the existing development
loopback path. Add an opt-in path from the trusted Studio page to a
resident Hub over WebRTC. The Hub remains the only authority for turns,
schedules, app grants and the data copied to the Spoke.

## Connection and trust

1. Configure a seeded private GitHub repository on the Hub and use
   GitHub API credentials from local configuration or GitHub CLI.
   Enter the same repository and a repository-scoped Contents read/write
   token on the Spoke. The Hub advertises its UUID and name and polls for
   offers. The Spoke only polls for an answer when connecting. Bound
   requests, expire stale exchanges and honor rate limits. Git history
   retains connection metadata, including possible IP addresses.
2. Establish a direct reliable data channel using ICE and optional STUN.
   Expect failures on some networks without TURN. Surface that limitation
   and allow retry. Keep the established link independent of GitHub.
   No Studio data, backups, access tokens or private keys in signaling.
3. Treat every mailbox entry as untrusted. Prove possession of device
   keys on each channel and bind both ends to this offer and answer.
   Compare a short verification code on the Spoke and Hub terminal before
   approving the first connection. Only then admit a Studio port. Store
   trust locally on the Hub and pin the Hub key on the Spoke. Reject
   substitutions and close all live links for a revoked key. GitHub token
   revocation and removing local copies remain separate operations.
4. Keep generated apps on the existing isolated app origin. Check worker
   access before storing credentials. Keep the offline shell and replicas
   usable during retries. Reconnect a paired Spoke with fresh signaling
   after link loss, without replaying turns or silently changing Hub.

## Reviewed slices

Work on `feat/hub-pairing`. Each implementation PR gets Codex review
and green CI before merging into this branch. Integrate separately into
`main`.

- Exercise synthetic traffic through Chromium peers and a bounded
  MessagePort bridge. Test the GitHub mailbox against a local fixture.
- Implement mutual authentication, terminal approval and revocation,
  and browser identity storage independently.
- Wire the headless listener and Studio connection lifecycle to those
  components. Preserve existing loopback access and offline behavior.
- Exercise the assembled path with real Chromium and a scripted Hub.
  Document setup, recovery, costs and the limits of the network tests.

## Verification

Deny a token holder reads and turns before approval. Approve once, take
signaling offline, run a turn and sync a Calendar edit. Reconnect with
the same keys after losing the transport. Reject substitution and a
revoked device that retains repository access. Check malformed traffic,
timeouts, cleanup and restart persistence. Record cold connection time
and request counts. Separate lab results from field checks on Wi-Fi and
cellular with real GitHub credentials. Leave TURN, desktop packaging,
private-network HTTPS and backups for separate work.

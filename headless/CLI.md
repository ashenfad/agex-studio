# Running a development Hub

Use Node 24. From the Studio checkout, run these commands in a private
terminal.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
node headless/cli.mjs init "Home Studio"
node headless/cli.mjs serve --origin http://127.0.0.1:5173 --scripted
```

The first command after installation creates `~/.studio-hub/` with one
session named `home`. Pass `--dir PATH` on both commands for a different
location. Give each installation a new directory outside any served
source tree. Init refuses existing directories and serve refuses a
missing store.

Set the exact origin of the trusted development Spoke, including its
port and without a trailing slash. The server binds only to 127.0.0.1.
Use `--port 8877` for a fixed port. Each launch prints one JSON line
with the WebSocket URL and a new secret token. Enter them separately
in the Spoke. Keep the token out of URLs and shared logs. This is a
local test connection, with no device pairing or public listener.
Use [connected Studio](REPLICAS.md) to download selected chats and
files for offline reading. The [development Spoke](spoke/README.md)
is also available for testing a connection without retaining sessions.

With `--scripted` the model is a local fixture. Pairing still reads the Hub's
`.env`. Sending `demo` exercises the Chromium worker through `run_ts`.
It creates `hello.txt` if missing and returns 42.

Send `schedule demo` for a one-shot reminder.
Once the schedule appears in the [development Spoke](spoke/README.md),
close the page. Leave the Hub running. Reconnect after about 20 seconds
to see the reminder in the saved conversation and nine starts left in
**Schedules**. Other prompts get a fixed greeting.

Set `CHROME` in the shell to use an installed Chromium
executable instead of Playwright's. Its sandbox must work.

For an OpenAI-compatible chat model, omit `--scripted` and set these
values in the Hub directory's private `.env`. Real model calls can incur
charges. Set a custom URL to point at your service, including its API
path. The key may be omitted for a custom endpoint without authentication.

```dotenv
HUB_MODEL=your-model
OPENAI_API_KEY=your-key
OPENAI_BASE_URL=https://api.openai.com/v1
```

The URL defaults to OpenAI's v1 endpoint. Use HTTPS except for loopback
development servers. No browsing domains are enabled by default.
Repeat `--site example.org` to allow anonymous reads on specified domains
and their subdomains for sessions on this Hub. See the [browser
limits](browser/README.md) and [execution policy](chromium/README.md)
before trying tools. Use only trusted test workspaces.

For remote devices, see [pairing a Hub](pairing/README.md).

## Unattended work

Serving a directory enables committed schedules in **every top-level
session**, including sessions you haven't opened. No extra grant is
required. Schedules can change files and databases and start paid model
work while all Spokes are closed. Catch-up after a restart uses the model
selected for that launch. Use a separate `--dir` for scripted experiments.

Open **Schedules** to inspect the next run, pause a job or pause background
work across the Hub. Holds survive restart. The shared allowance of ten
starts per session refills gradually and resets on restart. It limits
how often agents start, with no limit on total charges. See
[resident Hub scheduling](../docs/architecture/agent-loop.md#resident-hub)
for the exact rules.

Stop with Ctrl+C. This ends the development Hub. Closing a connected
Spoke leaves the Hub running.

To check initialization, model configuration and a scripted reminder through
the authenticated loopback transport and sandboxed Chromium worker, run
`node --test headless/cli-check.mjs`.

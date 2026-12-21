# Running a development Hub

Use Node 24 and the M4 branches of agex-studio and agex-ts side by
side. In agex-ts run `pnpm install --frozen-lockfile` and `pnpm build`.
In agex-studio run the following in a private terminal.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
node headless/cli.mjs init "Home Studio"
node scripts/with-headless-libs.mjs ../agex-ts headless/cli.mjs serve --origin http://127.0.0.1:5173 --scripted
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

With `--scripted` the model is a local fixture and ignores the Hub's
`.env`. Sending `demo` exercises the Chromium worker through `run_ts`.
It creates `hello.txt` if missing and returns 42. Other prompts get a
fixed greeting. Set `CHROME` in the shell to use an installed Chromium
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

Stop with Ctrl+C. This ends the development Hub. Closing a connected
Spoke leaves the Hub running. Check initialization and configuration
with `node --test headless/cli-check.mjs`.

For an end-to-end check with the scripted model, loopback transport and
sandboxed worker, run the same test with the M4 packages loaded.

```sh
node scripts/with-headless-libs.mjs ../agex-ts --test headless/cli-check.mjs
```

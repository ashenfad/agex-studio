# Voice calls

A call lets you talk to a session instead of typing: a voice hands
your requests to the session's agent and tells you what it did. The
chat stays on screen, and what's said goes into it. Once a
service is set up, a call button shows beside Send. The arrow next to
it chooses the service and the voice.

Use **Minimize call** to move the call controls into the header.
**Expand call** brings back the voice or video panel and captions.
When the app is open on its own on a phone, the app bar shows compact
controls by default, and when it's full screen they sit beside the chat
button. You can expand the call there while
keeping the app open.

| Service | What it needs | Billed |
|---|---|---|
| **Phonic** | the local helper, holding your Phonic API key | by Phonic, by the minute; long silences cost far less |
| **OpenAI GPT-Live** | your OpenAI API key, kept in this browser | by OpenAI, by the minute |
| **Nuance Live** | the local helper, holding a Nuance API key | by Nuance |

Each one asks your browser for the microphone the first time a call
starts.

---

## Phonic

Phonic's speech-to-speech voice, with the studio's own instructions:
it hands each request to the agent and tells you each answer.

Phonic only lets its own website start a call with an API key, so the
studio can't start one from your key on its own. The **local helper**
holds your key and asks Phonic for a short-lived pass for each call;
the call itself then runs straight between your browser and Phonic.
It's the same helper that runs a ChatGPT plan (see
[Your OpenAI account](#openai)).

1. Make an API key in Phonic's dashboard, at
   [phonic.ai](https://phonic.ai).
2. Give it to the helper: put `PHONIC_API_KEY=ph_…` in a `.env` file
   in your copy of the studio's repository, or in your shell's
   environment, and start the helper (`pnpm helper`; how to get it is
   under [Run the helper](#openai)). It prints
   `PHONIC_API_KEY is set`.
3. Open **Settings → Calls**, choose **Pair the helper**, and enter the
   code it printed, if you haven't already.
4. Open the arrow beside the call button and pick a voice. The list
   comes from your Phonic account, so a voice of your own is in it too.

Phonic bills by the minute of the call. Silences longer than ten
seconds, as while the agent works on something, are billed at a small
fraction of that.

## With a Studio Hub

Connected to a Hub, calls need no helper, and no key in your browser.
Put a key for each service you want in the Hub's `.env`:

| Service | In the Hub's `.env` |
|---|---|
| **Phonic** | `PHONIC_API_KEY=ph_…` |
| **OpenAI GPT-Live** | `OPENAI_API_KEY=sk-…`, the key its OpenAI models use |
| **Nuance Live** | `NUANCE_API_KEY=nk_…` |

Restart the Hub, and the call button shows beside Send. The arrow next
to it lists the services the Hub has a key for. A Hub whose `OPENAI_BASE_URL` names
another server has no key for OpenAI itself, so it doesn't list GPT-Live.

The Hub starts each call, and the call then runs straight between your
browser and the service. If the connection to the Hub drops, the call
goes on, and what you ask for waits up to a minute for it to come back.
If the call's own connection drops, Phonic takes it up again, and a call
on the others ends. Sites the agent asks to open are allowed on screen,
not by voice.

## OpenAI GPT-Live

See [An OpenAI API key for voice calls](#openai).

## Nuance Live

A voice with a face, Mira. It needs the helper with a Nuance API key
(`NUANCE_API_KEY`) and a setup for the persona, one of which comes with
the studio; the helper's README in the repository (`minter/README.md`)
covers both.

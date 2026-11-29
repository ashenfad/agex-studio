# Voice calls

A call lets you talk to a session instead of typing: a voice hands
your requests to the session's agent and tells you what it did. The
chat stays on screen, and what's said goes into it. Turn calls on in
**Settings → Calls**, choose a service, and a call button appears in
the header.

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
3. Open **Settings → Calls**, turn on **Offer calls about a session**,
   choose **Phonic**, and pair this browser with the code the helper
   printed, if you haven't already.
4. Pick a voice. **Check** has the helper ask Phonic for a pass,
   without starting a call.

Phonic bills by the minute of the call. Silences longer than ten
seconds, as while the agent works on something, are billed at a small
fraction of that.

## OpenAI GPT-Live

See [An OpenAI API key for voice calls](#openai).

## Nuance Live

A voice with a face. It needs the helper with a Nuance API key
(`NUANCE_API_KEY`) and a setup for the persona; the helper's README in
the repository (`minter/README.md`) covers both.

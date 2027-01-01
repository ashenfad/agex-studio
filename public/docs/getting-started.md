# Getting started

**agex.studio is a tool, not a service.** It's a webpage that runs an
AI agent in your browser: no account to create, no subscription, no
server of ours in between.

The model runs somewhere else: at a provider you choose, paid with
your own key. Your messages, your files, your costs.

Think of it less like a chat service and more like an editor you keep
open in a tab, with your own data and your own model plugged in.

---

## What you need

Access to a model, one of three ways:

- **OpenRouter** *(recommended)*: one account and one key for models
  from many providers. It also powers the agent's web search and its
  images, speech and music, which need an OpenRouter key.
- **An endpoint of your own**: any service that speaks Anthropic's
  Messages API (a local proxy such as Meridian, say) or the
  OpenAI-compatible API (a local model server, a self-hosted router).
  Useful for local models and private setups. Add an OpenRouter key
  beside it and the agent keeps its web search and media.
- **Your ChatGPT plan**: ChatGPT Plus or Pro runs the agent, through a
  small helper you run on your computer. See
  [Your OpenAI account](#openai).

### OpenRouter setup

**[Sign up at openrouter.ai →](https://openrouter.ai/)**, then create
a key under **[Keys →](https://openrouter.ai/settings/keys)** and copy
it.

---

## Settings

Local sessions follow the model in **Settings → Model**. A Hub session
follows the Hub owner's default. Choose a model beside **Send** to keep
it for this session, including its scheduled work. Even choosing today's
default explicitly keeps that model when the default changes. Choose
**Use default** to follow future changes again.

With several sources, **All providers** shows a few models from each.
Filter by provider to browse more or enter a custom ID. Filtering
keeps your search and leaves the session’s model unchanged. Beside **Send**, Studio shows the source and model when
there's room, then just the model, then a chip icon. Open the picker
to check which service will receive the next turn.

Local choices stay in this browser. A Hub shares the session's choice
across connected devices. Switching services can send previous messages
to the new service on the next turn. A fork starts with its parent's
choice and can change independently.

Choose **Auto-fold** in the model picker or **Configure auto-fold**
in the context meter. Follow the device or Hub default, set a token
threshold for this session, or choose **Never**. The model and threshold
follow their defaults independently. The same settings apply to delegates.
**Fold now** remains available in the meter.

**Settings → Model** holds the local defaults, with additional options
under **Advanced**. Hub Settings shows the defaults set by the Hub owner.

- **Service**: OpenRouter, an endpoint of your own (then its
  **URL**, its **Shape**, Anthropic or OpenAI-compatible, and its
  **Key**, if it needs one), or your ChatGPT plan (then pairing with
  the local helper and signing in; see [Your OpenAI account](#openai)).
- **Key**: your OpenRouter key. A line under it says whether
  OpenRouter accepts it and what it has spent today and this month
  (its "more" shows what's left, for a key with a limit); it's checked when settings
  open, and again once you stop typing.
- **Model**: on OpenRouter, pick from its list as you type (each with
  its context size, its price per million tokens and whether it takes
  images; models that can't call tools are hidden, since the agent
  needs them), or type any model's id; `google/gemini-3.8-flash` is
  the default. With an endpoint of your own, pick from what it lists,
  if it does, or type its name for the model. Each service keeps its
  own, so switching back and forth doesn't lose either.
- **Thinking**: how hard the model thinks each turn: off, low,
  medium or high. It doesn't apply to an OpenRouter model that doesn't
  reason.

Under **Advanced**:

- **Provider**, on OpenRouter: which of the providers serving the
  model takes its requests, each with its price and recent uptime.
  Auto lets OpenRouter pick, optionally preferring the lowest price,
  highest throughput or lowest latency. A chosen provider is tried
  first, falling back to others if it's down unless you tick **Only
  this provider**. Each model keeps its own choice.
- **Skip providers that may train on my prompts** and **Zero data
  retention only**, on OpenRouter, for every request there (the
  model's, and the agent's web search and media): keep to providers
  whose stated policy is not to store or train on prompts, or to
  endpoints that keep nothing of a request once it's answered. Fewer
  providers qualify; when none does, requests fail.
- **The model takes images**, with an endpoint of your own (or a
  model OpenRouter doesn't list): tick it for a model that reads
  images, so it can look at screenshots of the apps it builds and at
  images you give it. Untick it for one that doesn't; the agent then
  checks its work by text. On OpenRouter, its list says.
- **Auto-fold** sets when to summarize earlier turns for the model.
  The full chat stays visible. When the model reports a context window,
  the threshold is capped at 75% of it. The original setting still
  applies when you switch to a larger model.
- **Web search and media**, with an endpoint of your own: an
  OpenRouter key for the agent's web search and its images, speech and
  music, which run on OpenRouter whatever the model. It goes only to
  OpenRouter, never to your endpoint.

**General**: the **Theme**, dark, light, or **Auto** to follow your
device; and **Notify me when a turn ends while I'm away**, a desktop notification when the agent finishes (or fails) while you're in another
session, tab or app. Turning it on asks your browser's
permission. See [Sessions](#sessions).

**Sharing**: **Publishing** shares a session as a link (see
[Sharing](#sharing)).

**Calls** holds the keys voice calls need. See [Voice calls](#calls).

**Browser** shows whether the [extension](#browser) is connected and
which sites and tabs your agents may use.

Use **Save changes** to apply preferences. Access changes
and helper pairing apply immediately.

> [!NOTE]
> Another browser or device means entering your key again: there's no
> account to remember you.

---

## Where your data lives

In your browser, for this site:

- **localStorage**: your settings and keys, and the data apps save.
- **IndexedDB**: your sessions: their files, conversations and
  history.

Clearing the site's data in your browser wipes it all. Other copies
exist only where you put them: a gist you publish, a bundle you export.

---

## What it costs

That depends on the model you pick and what you ask for. A short
question costs a fraction of a cent on a small model; building and
testing an app takes many model calls and costs more. Your provider's
dashboard shows exactly what you've spent. You can change the model
any time; the next turn uses it.

---

## Your first message

Give the agent something to *do*:

- "Build me a study app for 4th-grade multiplication."
- "Chart this CSV for me." *(after adding it in the Files tab)*
- "Find three recent articles on diffusion models and summarize each."
- "What are the key claims in this PDF?" *(after adding one)*

See [The agent](#the-agent) for what it can do.

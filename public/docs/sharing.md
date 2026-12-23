# Sharing

A session stays on your devices until you share it. Publishing puts
it in a **secret GitHub gist** under your account, and gives you a
link that opens it. There's no agex.studio server in between.

## What you need

A GitHub token that can write gists, one of:

- a [classic token](https://github.com/settings/tokens/new?description=agex-studio&scopes=gist)
  with the `gist` scope, or
- a fine-grained token with the account permission *Gists: read and
  write*.

Paste it under **Publishing** in **⚙ Settings → Sync & sharing**.
If you sync and leave this blank, the studio tries the sync token,
which needs the Gists permission.

### With a Studio Hub

Your Hub publishes its own sessions, so your browser needs no token. It
uses what `gh` is signed in with on the Hub's computer, or
`HUB_GIST_TOKEN` in its `.env`. **⚙ Settings** says whose gists they
become, or what's missing.

> [!NOTE]
> Secret gists aren't listed on your profile or in search, but anyone
> with the link can see them. Treat a published session like a link
> you share, not a private document.

## Publishing

Choose **Publish…** in **Session details** and select what to include.

- **App only** shares just the app: the files in the session's `app`
  folder, and the session variables they mention by name. No
  conversation, no other files.
- **Current state** keeps the files and conversation in a smaller
  copy. Earlier turns can no longer be undone.
- **With history** includes files, conversation, and the history needed
  to undo earlier turns.

Tick that you understand anyone with the link can see all of it, then
**Publish**. An app published alone has one link. Otherwise you get
two, each with **Copy**:

- **The app full screen**: for people who just want to use it. They can
  still open the conversation and files behind it.
- **The app and how it was made**: the studio, with the app beside
  the conversation that built it.

There's also a link to the gist on GitHub.

### Publishing again

**Update existing link** keeps the same gist and offers the new version
to people who opened it. **Create new link** publishes a separate copy.
If the old gist was deleted, the studio creates a new one and shows the
new links.

**App only** has a link of its own, beside the session's, and each is
updated separately. GitHub keeps a gist's earlier versions, so to take
back something you've shared, delete its gist.

## Opening a published session

A link opens the studio and brings the session into **your** browser,
as a session of your own: browse it, fork it, carry on the
conversation, publish your own version. Opening the same link again
goes to the copy you already have.

- **The app full screen** has a small **agex studio · how it was made**
  button to see the rest. An app published alone has nothing more to
  show, and opens in the studio with an empty conversation.
- **Without a model**, a visitor can still use the app and read the
  conversation. To carry the conversation on, they choose a model in
  Settings.
- **Updates**: the studio checks now and then (at most every 12 hours)
  whether a published session you opened has a newer version, and
  offers it in the session list: **Open it** or **Not now**. If you
  haven't changed your copy, the new version replaces it; if you have,
  it opens beside it.
- An app that calls an agent runs those calls on **the visitor's**
  model, and asks them first. See [The agent](#the-agent).

## What a published session holds

**Included:** the session's files, its variables and its conversation
(with the history, if you chose that). That means anything the agent
could see: files you uploaded or brought in from Drive, what it fetched,
what it wrote. Before publishing, look through the **Files** tab and
remove anything private.

**With App only:** the session's title and the app, as described under
[Publishing](#publishing).

**Not included:** your settings and keys, your tokens, the data the
app saved while you used it, and anything else in your browser outside
the session.

## Removing a published session

The studio doesn't delete gists. Delete one on
[gist.github.com](https://gist.github.com); its links stop working.
Copies people already opened stay in their browsers.

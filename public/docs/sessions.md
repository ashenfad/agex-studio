# Sessions

A **session** is one conversation and its workspace: its files, its
apps, and the full history of both. The session list is on the left;
fold it away and back with the panel button at the top left, or ⌘B
(Ctrl+B). Each session keeps to itself: different files, a different
conversation.

## The mental model

A session is closer to a git repository than to a chat thread. Every
change (a tool call that writes, a turn's end) is a commit in its
history. That's what makes undo, forks and sync work: the history is
real history.

## New sessions and names

**+ New session** starts an empty one: the chat alone, until there's an
app to show beside it (the panel button at the top right opens that side
any time). Its first message names it at first; then the model names it
from the conversation, once at the start and again every few turns, so
the name follows the work. Name
it yourself (double-click its name in the list, or in its **⋯**
dialog) and that name stays.

Hover a session in the list to find its tools. **⑂** forks it with
history. **⋯** opens **Session details**, where you can rename, fork,
export, publish or delete the session.

## Working in several at once

A session's turn keeps running when you switch to another one. A dot
before a session's name says how it's doing:

- **Pulsing**: the agent is working.
- **Green**: a turn finished while you were looking elsewhere (another
  session, another tab, another app).
- **Amber**: a turn ended with an error while you were away.

The dot goes once you look at that session. The studio's tab icon shows
a dot too, of the most pressing color, so you can see from another tab
when something is running, done, or needs you.

The chat opens at a **New** line, before what came since you last looked
at it on this device. The arrow over the message box goes to the end; its
ring turns while the agent works.

To hear about it without looking, turn on **Notify me when a turn ends
while I'm away** in Settings (your browser asks for permission). A turn
that ends while you're elsewhere then shows a desktop notification: the
session's name and the first line of the agent's reply, or what went
wrong. Click it to go to that session. Notifications come only while
the studio's tab is open; once it's closed, nothing runs to send them.

## Undo and redo

Hover one of your messages for its tools (the turns your delegates'
answers started have none: undoing the message before them takes them
too). **Undo** (↶) goes back to
where that turn began: the files, the conversation, the folds, all of
it. **Edit** (✎) does the same and puts your message back in the box,
its files attached again, to change and send anew. **Redo** brings it
all back, until the next turn.

Undo doesn't erase history: it's a new commit restoring the earlier
state. Delegates asked since that turn are stopped, and answers they
haven't delivered are dropped.

## Forks

Choose **Fork…** in **Session details**, select what to include, then
choose **Create fork**.

- **With history** includes files, conversation, and the history needed
  to undo earlier turns. The **⑂** shortcut uses this option.
- **Current state** keeps the files and conversation in a smaller
  copy. Earlier turns can no longer be undone. Screenshots are made
  smaller, and those from summarized turns become thumbnails.
- **Files only** starts a fresh conversation with the same files.

For a session on a Hub, **Session details** says what it takes up there,
its history included. If a **Current state** fork would free space once
you delete the original and empty the trash, that option says about how
much.

A fork gets its own copy of the app's database if there is one.
Changes made in the fork's database stay in the fork.

## Files

The **Files** tab (beside **App**, right of the chat) shows the
session's files as a tree. Open one to read it (text, Markdown or an image), **Download**
it, or **Delete** it. **Upload** and **From Drive** add files under
`uploads/`.

Some places matter:

- `app/` is the session's app, shown in the preview.
- `ui/` holds the charts, tables and cards in the agent's replies.

## Schedules

Ask the agent to set a reminder or schedule a command. Open **Schedules**
beside **Files** to see what runs next. Expand a row to see the command,
the committed file in `cron/`, when the last run started and finished,
and the end of its output.

Keep the chat open in a Studio tab. Browser timers can run late, and
closing the last tab stops the clock until you reopen the session.
A synced session open on two devices can run on both.

- **Pause** stops future runs and asks any current run to stop. It
  can't undo work already done. The pause applies across tabs in this
  browser, even after a reload. **Resume** clears that local pause.
  If the file itself is paused, ask the agent to resume it too.
- **Run now** runs the command once, with its usual permissions. It
  can change files and send a note to the agent. The next scheduled
  run keeps its time.
- A schedule copied into a fork stays inactive there until you ask the
  agent to enable it in that session.

## Long conversations

Past the fold limit in Settings, the earlier part of a conversation
is folded into a summary for the model, so it keeps working within
its context. The chat still shows everything; a band marks where the
fold is.

On a Hub, screenshots in the folded part become thumbnails, so a long
session downloads faster. Undoing past the fold brings them back in full.

## Bundles: export and import

Choose **Export…** in **Session details**, select what to include, then
choose **Download .agex**.

- **Current state** keeps the files and conversation in a smaller
  copy. Earlier turns can no longer be undone.
- **With history** includes files, conversation, and the history needed
  to undo earlier turns after import.

At the bottom of the session sidebar, choose **Import session…** to open
a `.agex` file as a new session. Importing the same bundle again opens
the copy you already have.

A bundle holds the session's files and conversation. It doesn't hold
your settings or keys, or the data its app saved.

## Deleting

Choose **Delete…** in **Session details**. For a session in the sync
repo, choose where to remove it.

- **This device only** removes the local copy. Download the synced copy
  again from **Cloud**.
- **All devices** moves the session to the sync repo's trash. You can
  restore it until the trash is emptied.

For a local session, **Delete permanently** removes it from this browser.

## Syncing across devices

Sync keeps your sessions in a **private GitHub repository of your
own**, so you can work on them from another browser or device. There's
no agex.studio server in between.

### Connecting

In **⚙ Settings → Sync & sharing**:

1. **Make a private repo** on GitHub, and tick "Add a README" (the
   repo needs a first commit).
2. **Make a fine-grained token** with access to only that repo, and
   the permission *Contents: read and write*.
3. **Paste the token** and click **Connect GitHub**. If the token can reach
   several repos, pick the one to sync through.

**Disconnect** forgets the repo on this device only; the repo and its
sessions stay.

### What syncs, and when

- A session is pushed a few seconds after it changes here, and every
  session is checked against the repo when the studio opens and when
  you come back to it.
- Sessions you've used sync. A brand-new, untouched session stays
  local until its first message, and delegates' work stays with the
  session that asked for it.
- An app's saved data syncs beside its session. If an app is open
  when newer data arrives from another device, the preview offers
  **Reload the app** rather than changing it under you. If two devices
  both wrote, the later write wins.

In the session list, **↑** means a sync is queued, **↻** that it's
running, and **⚠** that a session needs you.

### When a session changed on two devices

Sync never merges silently. If a session changed on both devices
before they synced, its row says so, with two choices:

- **Use the synced version**: this device's version is kept as a
  session of its own, named "… (this device)".
- **Keep this device's**: your version is written on top of the
  synced one; the other device's work stays in the history.

### Sessions in the repo, and the trash

- Expand **Cloud** to see the sessions that aren't on this device.
  Click one to download and open it.
- **Trash** lists sessions deleted everywhere: **Restore** brings one
  back; **Empty the trash…** deletes them for good, on every device.
- A session moved to the trash on another device leaves this one
  too, unless it has changed here since; then its row asks: **Sync it
  again** or **Delete here too**.

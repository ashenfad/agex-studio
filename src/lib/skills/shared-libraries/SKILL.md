---
name: shared-libraries
description: Reuse code, models, art or other app parts between sessions. Find and copy a library another session keeps, or lay this session out as one that others can copy. Read it when the person mentions something made in another session, or wants parts that several apps share.
---

# Shared libraries

A library is a folder one session maintains and others copy into their
apps. Each copy is of one release, so work in progress in the library
never reaches an app, and an app changes only when it copies again.

Sessions can read each other only in the same place: one browser's
Studio, or one Hub.

In the commands below, `LIB` is the library's session name, `NAME` its
folder and `NAME-1.1` the tag of a release.

## Use a library

1. Find it. Each session is listed with what it offers under it, as
   `LIB:shared/NAME "what it is"`. A library with no such line may still be
   there: go by the session's title. If none fits, or several do, ask the
   person.

   ```sh
   ws-sessions directory
   ```

2. See its files, then read the guide before writing any code.

   ```sh
   ws-git ls -r LIB app/lib
   ws-git show LIB:app/lib/NAME/ABOUT.md
   ```

3. Find the newest release: a commit with a tag like `NAME-1.1`. In a
   library without tags, it is a commit whose message names a version,
   and its id goes where the tag does below.

   ```sh
   ws-git log LIB -n 10
   ```

4. Copy that release to the same path here. A tag belongs to the session
   that made it, so it always needs `LIB@` in front.

   ```sh
   ws-git checkout LIB@NAME-1.1 -- app/lib/NAME
   ```

5. Record the session, tag and commit in `app/lib/SOURCES.md`.
6. Import only its entry file: `import { … } from './lib/NAME/index.js'`.
   Check the app with `test_app`.

If there is no `ABOUT.md` or no release, tell the person, and offer to
copy what you need from the session as it is.

**Don't edit the copy.** The next update replaces the whole folder. Put
changes in your own files, wrapping what the library exports. If
something is missing or broken, leave the library's session a note of
exactly what it needs, with `ws-sessions send LIB 'NOTE'`. Tell the person
you sent it, and whether it started a turn there or is waiting.

**To update,** when the person asks: compare the newest release with the
one in `SOURCES.md`, and read Changes in the new `ABOUT.md`. Commit your
work, then see what copying the release would change here, edits to the
copy included:

```sh
ws-git diff LIB@NAME-1.1 --stat -- app/lib/NAME
```

Repeat steps 4 and 5, make the edits it calls for, and test again.

## Make a library

- **One folder, `app/lib/NAME/`,** with a short lowercase name. It is
  copied whole to the same path, so nothing in it may import a file from
  outside it. npm packages are fine: pin their versions.
- **One entry, `index.js`,** that exports everything public. The rest is
  private and free to change.
- **Assets are named by their path from the page,** in every app that
  copies them: `fetch('lib/NAME/data.json')`, or
  `appAssets['lib/NAME/art.png']` for a URL. Paths relative to the module
  don't work.
- **Ship files an app can load:** JavaScript, JSON, text, and common
  image, font, audio and video types. Others, such as `.glb`, are left
  out of the page. Convert them, or ask the person first if that loses
  something.
- **A gallery in `app/index.html`** that shows everything the library
  offers and imports `./lib/NAME/index.js`, as any app would.

Suggest that the person titles this session for what it holds, such as
"Character library".

### `ABOUT.md`

Put it in `app/lib/NAME/`, so it goes with each copy. Write for an agent that has never seen this
session, in about a page:

- the version, and what the library is for;
- what it exports, with every name a caller passes spelled out (poses,
  motions, options) and its units and defaults;
- one short, complete example, from import to cleanup;
- known limits;
- **Changes**, newest first, with what an app must edit when something
  is renamed or removed.

### The entry others find

Commit a second, short file, `shared/NAME/ABOUT.md`. `ws-sessions directory`
shows its first line to every session here, so make that line say what the
library is and what it's for, in words someone would search with. Then say
where it is. Keep versions and details in the guide, so this rarely changes:

```md
Posable cartoon characters for games: six animals that walk, jump and wave.

Copy `app/lib/NAME`. Its guide is `app/lib/NAME/ABOUT.md`.
```

Only a session that keeps a library has an entry. If this one is a fork and
the library stays with the original, delete the entry here.

### Release

Check the gallery with `test_app`. Update the version and Changes, then
commit with the folder's name and version first, and tag it:

```sh
ws-git commit -m 'NAME 1.1: what changed'
ws-git tag NAME-1.1
```

Apps copy only tagged commits, so tag one only when the library works.
If a release is wrong, make another: don't move its tag, since apps may
have copied it.

In a note about a release, give the whole command, with this session's
name: `ws-git checkout LIB@NAME-1.1 -- app/lib/NAME`. The tag alone
means nothing in another session.

Keep names that apps already use. If one must go, raise the first number
and say so in Changes.

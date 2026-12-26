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
folder and `COMMIT` a release's commit.

## Use a library

1. Find its session by title. If none fits, or several do, ask the person.

   ```sh
   ws-sessions directory
   ```

2. See what it offers, then read the guide before writing any code.

   ```sh
   ws-git ls -r LIB app/lib
   ws-git show LIB:app/lib/NAME/ABOUT.md
   ```

3. Find the newest release: a commit whose message starts with `NAME`
   and a version.

   ```sh
   ws-git log LIB -n 10
   ```

4. Copy that release to the same path here.

   ```sh
   ws-git checkout LIB@COMMIT -- app/lib/NAME
   ```

5. Record the session, commit and version in `app/lib/SOURCES.md`.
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
commit in `SOURCES.md`, read Changes in the new `ABOUT.md`, repeat steps
4 and 5, make the edits it calls for, and test again.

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
"Character library". Other sessions find it by that.

### `ABOUT.md`

Put it in the folder. Write for an agent that has never seen this
session, in about a page:

- the version, and what the library is for;
- what it exports, with every name a caller passes spelled out (poses,
  motions, options) and its units and defaults;
- one short, complete example, from import to cleanup;
- known limits;
- **Changes**, newest first, with what an app must edit when something
  is renamed or removed.

### Release

Check the gallery with `test_app`. Update the version and Changes, then
commit with the folder's name and version first:

```sh
ws-git commit -m 'NAME 1.1: what changed'
```

Apps copy only these commits, so make one only when the library works.
Keep names that apps already use. If one must go, raise the first number
and say so in Changes.

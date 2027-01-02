# Tidelock

An isolated Three.js fixture for evaluating visual guidance. The player
opens a two-lock box by hand or by replay. No Studio preview, camera,
model, external assets or API keys are involved.

From the Studio root with its usual Node and pnpm versions, run

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
cd roadmap/spikes/puzzle
npm ci --ignore-scripts
node launch.mjs
```

Use a desktop with WebGL 2 and Chromium sandbox support. Three.js is
pinned here to keep it out of Studio's build. Close the player window to
quit. Drag the box horizontally or use the arrows. Drag the orange grip
or click it. Click a dial symbol, then try the bar. Reset starts over.
The [illustrated manual](manual.html) also opens directly in a browser.

## Repeatable trial

From this directory, run `node replay.mjs` for assertions alone. To keep a
trace in a new directory outside any session, use

```sh
run=$(mktemp -d)
node replay.mjs "$run/trial"
echo "$run/trial"
```

The script drives the same pointer handlers in Chromium with a virtual
clock. It checks a slide, pause, quarter turn during a simulated lookup
(3–6 s), wrong dial choice, rejected pull, recovery and release. It
checks for corresponding canvas changes and a separate guide's isolation.
To compare selectors, capture once and reuse the same files.

- `frames/<ms>.png` contains only the WebGL canvas at 4 fps from 0 to
  12,500 ms. Sort times numerically. At each request, provide only selected
  frames up to that time, with their timestamps.
- **Harness only** — `truth.json` records action, phase, milliseconds
  and resulting state. `commit` is the logical change. `visible` is the
  first fully settled render, or peak displacement for a blocked pull.
  Intermediate motion can be apparent earlier. This trial has no hand
  occlusion. A settled pose can fall between samples.
- `turn` is yaw in radians. `slider` runs from 0 (left) to 1 (star).
  `aim` is −1 for crescent, 0 for neutral and 1 for sun. `bump` is
  the rejected pull and `open` the raised lid. Score a correction
  against the visible sun setting through the start of recovery.
  Distinguish a missed cue from a cue absent in the selected frames.

## Observer boundary

Give the observer **only** the standalone manual, player questions and
timestamped canvas samples. Keep the builder checkout, replay directory
and browser handles outside its workspace, session and tools. In
particular, never serve this checkout to the observer through Vite or
give it local shell or browser access to the fixture.

The harness routes a fixed asset list in an ephemeral Playwright context
without a listening socket. The printed sheet beside the box is static.
The replay and truth file have no routes. The isolation test uses a
second context with the same nominal origin and a dummy guide. It checks
storage, opener, source and binding access, then operates the guide and
checks the player's pixels. This exercises the fixture boundary only.
Live capture, guide control and Studio grant checks belong to later trials.

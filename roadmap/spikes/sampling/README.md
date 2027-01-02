# Latch timing bench

Can six frames cover a ten-second interaction when only 24 fit in memory?
Open [index.html](index.html) directly to play or scrub the timeline. The
bolt moves behind a shutter, then returns. The rotor distracts from the small
red flash and briefly stalls. A late move lights the green strip.

From the Studio root with the locked dependencies and Playwright Chromium
installed, run the following commands. Set `CHROME` to override the browser.

```sh
pnpm vitest run src/lib/frame-sampling.test.js
node roadmap/spikes/sampling/replay.mjs /tmp/uniform.jpg
```

The replay calls the Hub's existing `test_app` in three batches. It seeks
the stage every 125 ms from 0 through 10,000 ms inclusive. The test server
normally substitutes a blank canvas for DOM rendering. Here the target
already is a canvas, so the fixture passes it straight to the screenshot
encoder. The elapsed times belong to the scene. This experiment measures
selection, not real-time capture speed or DOM fidelity.

[FrameBuffer](../../../src/lib/frame-sampling.js) retains up to 24 of the
81 candidates under a two-million-byte base64 budget. The selector picks
six by elapsed time, then the Hub's grid renderer labels and tiles them
into a JPEG. The printed table counts frames in each known cue interval
before thinning, after thinning and after selection. A missing cue at the
second stage cannot be recovered by changing only the final selector.
The table measures opportunities to see each cue. Inspect the image to
check what is actually visible.

The buffer and selector are independent of the recorder. Existing
`startRecording` calls still stop at 24 captures. No camera, model,
running Hub, API key or active Studio session is needed.

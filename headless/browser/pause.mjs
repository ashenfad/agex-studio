// Holding a page still. Chromium's own freeze does nothing in a page that's
// shown, so its script is stopped as a debugger stops it: no timer or frame
// runs, the page isn't told, and nothing is drawn. Workers go on.

/** @typedef {import("playwright").Page} Page */

/** In each of the page's frames, before its scripts: a clock that can be set
 *  back, so an app that moves things by the time passed doesn't leap. */
export function heldClock() {
    let held = 0;
    let shown = 0;
    const now = performance.now.bind(performance);
    const frame = window.requestAnimationFrame.bind(window);
    performance.now = () => now() - held;
    // Never back: the frame it was held in has its time from before.
    window.requestAnimationFrame = (run) => frame((time) => run(shown = Math.max(shown, time - held)));
    Object.defineProperty(window, "agexHeld", { value: (/** @type {number} */ ms) => { held += ms; } });
}

/** Stop `page`, which has `heldClock`, until the function returned is called.
 *  @param {Page} page @returns {Promise<() => Promise<void>>} */
export async function pausePage(page) {
    // A frame in a process of its own has a session of its own.
    const own = await Promise.all(page.frames().slice(1).map((frame) => page.context().newCDPSession(frame).catch(() => null)));
    const all = [await page.context().newCDPSession(page), ...own.filter((session) => session !== null)];
    const held = await Promise.all(all.map(async (session) => {
        const one = { session, stopped: false, /** @type {number[]} */ worlds: [] };
        session.on("Runtime.executionContextCreated", ({ context }) => { if (context.auxData?.isDefault) one.worlds.push(context.id); });
        session.on("Debugger.paused", () => { one.stopped = true; });
        await session.send("Runtime.enable");
        await session.send("Debugger.enable");
        await session.send("Debugger.pause");
        return one;
    }));
    const began = performance.now();
    return async () => {
        const expression = `window.agexHeld?.(${performance.now() - began})`;
        await Promise.all(held.map(async ({ session, stopped, worlds }) => {
            // Script can be run in a page that has stopped, but one with
            // nothing to run would stop at this.
            if (!stopped) await session.send("Debugger.disable");
            await Promise.all(worlds.map((contextId) => session.send("Runtime.evaluate", { contextId, expression })));
            await session.detach();
        }));
    };
}

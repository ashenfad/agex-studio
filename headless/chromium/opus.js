// Speech as Opus for the agent's `media`, by Chromium's own encoder, as
// local Studio makes it in its page.
import { lib, openPage } from "./page.js";

const POLICY = "default-src 'none'; script-src 'self'";

/** 16-bit PCM as an Ogg Opus file. Null, for a WAV instead, if it can't
 *  be made: the speech is already paid for.
 *  @param {import("../browser-pool.mjs").Contexts} browser @param {Uint8Array} pcm @param {number} rate @param {number} channels */
export async function speechToOpus(browser, pcm, rate, channels) {
    /** @type {Awaited<ReturnType<typeof openPage>> | undefined} */
    let page;
    try {
        page = await openPage(browser, { policy: POLICY, serve: (at) => at === "/opus.js" ? lib("ogg-opus.js") : null });
        return await page.step(async ([pcm, rate, channels]) => (await import("/opus.js")).speechToOpus(pcm, rate, channels), /** @type {[Uint8Array, number, number]} */ ([pcm, rate, channels]));
    } catch (error) {
        console.warn("Hub: speech kept as WAV", error.message);
        return null;
    } finally {
        await page?.close();
    }
}

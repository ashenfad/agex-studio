/**
 * Nuance Live as a call service (`calls.js`), known without its SDK: the
 * channel (`nuance-channel.js`), and the SDK and LiveKit with it, load
 * only as a call on it connects.
 */

import { deferredChannel } from "./calls.js";
import { mintToken } from "./minter-client.js";

/** The voice's name: the builder setup's persona, as its prompt names
 *  it (a setup fixes its persona and prompt, reviewed by Nuance). */
export const NUANCE_NAME = "Sam";

/** Nuance Live, its tokens from the minter in the settings, minted for
 *  its setup there. @type {import("./calls.js").CallService} */
export const nuanceService = {
    id: "nuance",
    label: "Nuance Live",
    open: (settings) =>
        deferredChannel(
            async () => (await import("./nuance-channel.js")).nuanceChannel({ token: () => mintToken(settings.helperUrl, fetch, settings.callSetup) }),
            { name: NUANCE_NAME, hasFace: true },
        ),
};

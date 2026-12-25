/**
 * What every turn's agent in local Studio is told first, ahead of the
 * workspace's own tool instructions (`primer-text.js`), as the settings
 * and this browser stand now.
 */

import { visionOf } from "./model.js";
import { hasRouterKey } from "./openrouter-api.js";
import { LOCAL } from "./abilities.js";
import { browserExtension } from "./browser-extension.svelte.js";
import { primerFor } from "./primer-text.js";

/**
 * The primer for a turn under `settings`. `heard`: the session holds
 * messages that came by voice, whose form it explains. `voice`: the name
 * of the voice the person is on a call with about this session now, or
 * null. `delegate`: it's for a delegate's.
 *
 * @param {import("./settings.js").Settings} settings
 * @param {{ heard?: boolean, voice?: string | null, schedules?: boolean, delegate?: boolean }} [options]
 */
export function primer(settings, { heard = false, voice = null, schedules = false, delegate = false } = {}) {
    return primerFor({
        hosts: LOCAL.hosts, tools: LOCAL.tools, delegates: true, peers: !delegate, schedules, heard, voice,
        router: hasRouterKey(settings), vision: visionOf(settings),
        // the extension is here to reach the tabs through
        browser: browserExtension.status === "found",
    });
}

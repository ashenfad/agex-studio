import { controlActions } from "./controls.js";
import { PortHost } from "./port-host.js";

/** The browser supplies the Svelte-backed approval and schedule panels.
 * The standalone port host does not load them or require a browser. */
export class ReconnectHost extends PortHost {
    /** @param {import("../studio.svelte.js").Studio} studio */
    constructor(studio, { replayLimit = 256 } = {}) {
        super(studio, { controls: controlActions(studio), replayLimit });
    }
}

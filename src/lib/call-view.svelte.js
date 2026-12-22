import { untrack } from "svelte";
import { layout } from "./layout.svelte.js";
import { personaCall } from "./persona-call.svelte.js";

/**
 * What a page with calls has of its sessions.
 *
 * @typedef {object} CallPage
 * @property {() => string | null} shown  the session the person is looking at
 * @property {(name: string) => string} titleOf
 * @property {(name: string) => boolean} has  whether the session is still there
 * @property {(name: string) => boolean} leaving  whether it's being deleted
 * @property {(name: string) => void} open  shows it
 */

/**
 * The page's call as it shows: a band over its session (`PersonaPane`),
 * or when that's minimized or another session shows, a chip in the header
 * or the app's bar (`CallChip`). There is one for this browser's sessions
 * and one for a Hub's, and the call is of the one that started it. The
 * other shows its chip.
 */
export class CallView {
    page;
    #deps;
    /** Each layout remembers its own choice during a call. */
    #inStudio = $state(true);
    #inApp = $state(false);
    /** The toggle that takes the pressed one's place takes its focus. */
    refocus = false;

    /** @param {CallPage} page
     *  @param {() => import("./persona-call.svelte.js").CallDeps} [deps]  what a call about its sessions runs on */
    constructor(page, deps = () => ({})) {
        this.page = page;
        this.#deps = deps;
    }

    /** The call is about one of its sessions, not the other place's. */
    ours = $derived.by(() => personaCall.view === this);
    /** What the chip speaks for: the view the call is of. */
    get holder() { return /** @type {CallView | null} */ (personaCall.view) ?? this; }

    /** It shows in its own session: while it runs, and after an end the
     *  person didn't choose, with its transcript, until closed. */
    here = $derived.by(() => this.ours && !personaCall.closed && personaCall.session !== null && this.page.shown() === personaCall.session &&
        (personaCall.active || personaCall.lines.length > 0 || personaCall.failure !== null || personaCall.ended !== null));
    expanded = $derived.by(() => this.here && (layout.appAlone ? this.#inApp : this.#inStudio));
    #chip = $derived.by(() => !this.expanded && (this.here || personaCall.active));
    get inHeader() { return this.#chip && !layout.appAlone; }
    get inBar() { return this.#chip && layout.appAlone; }

    /** From a click: browsers play audio only after one. @param {string | null} name */
    start(name) {
        if (name === null || personaCall.active) return;
        this.#inStudio = true;
        this.#inApp = false;
        personaCall.use(this.#deps(), this);
        personaCall.looking(this.page.shown());
        void personaCall.start(name);
    }

    restart() { this.start(personaCall.session); }

    /** @param {boolean} focused  whether the toggle has the focus */
    toggle(focused) {
        this.refocus = focused;
        if (layout.appAlone) this.#inApp = !this.#inApp;
        else this.#inStudio = !this.#inStudio;
    }

    /** Hold the call while the person looks at another session, and end
     *  it with its session. Call from a component. */
    follow() {
        $effect(() => {
            if (!this.ours) return;
            const name = this.page.shown();
            untrack(() => personaCall.looking(name));
        });
        $effect(() => {
            const name = personaCall.session;
            if (!this.ours || !personaCall.active || personaCall.phase === "ending" || name === null || this.page.has(name)) return;
            untrack(() => void personaCall.hangUp("The call's session was deleted."));
        });
    }
}

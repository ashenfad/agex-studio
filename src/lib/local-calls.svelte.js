import { chosen, offered, setupOf, SERVICES } from "./call-services.js";
import { helperKey } from "./helper-client.js";
import { minterSetups } from "./minter-client.js";
import { PhonicError, phonicVoices } from "./phonic-service.js";
import { getSettings, settingsStore } from "./settings.js";

/** @typedef {import("./call-services.js").CallSource} CallSource */

/**
 * What this device can call with: GPT-Live on the OpenAI key in the
 * settings, and what the local helper has keys for. Only a browser paired
 * with a helper asks it: Chrome asks the person before a public page
 * reaches their machine, and nobody without a helper should be asked.
 *
 * @implements {CallSource}
 */
export class LocalCalls {
    #settings = $state.raw(getSettings());
    /** @type {{ id: string, setups?: { name: string, description: string }[] }[]} */
    #helper = $state.raw([]);
    /** Counts looks, so an earlier one's answer is dropped. */
    #looks = 0;
    services = $derived(offered([...(this.#settings.openaiKey.trim() ? [{ id: "gpt-live" }] : []), ...this.#helper]));
    why = "";

    /** Ask the helper again, as after it was paired. */
    async look() {
        const mine = ++this.#looks;
        const url = getSettings().helperUrl;
        const paired = helperKey(url) !== null;
        const [phonic, setups] = paired ? await Promise.all([canPhonic(url), minterSetups(url)]) : [false, []];
        if (mine !== this.#looks) return;
        this.#helper = [...(phonic ? [{ id: "phonic" }] : []), ...(setups.length > 0 ? [{ id: "nuance", setups }] : [])];
    }

    phonicVoices() { return phonicVoices(getSettings().helperUrl); }

    /** A channel for one call. */
    open() {
        const settings = getSettings();
        const service = chosen(this.services, settings);
        const { open } = SERVICES.find(({ id }) => id === service?.id) ?? SERVICES[0];
        return open({ ...settings, callSetup: setupOf(service, settings) });
    }

    /** Keep up with the settings, and with a helper started or stopped
     *  while the person was away. Call from a component. */
    follow() {
        $effect(() => settingsStore.subscribe((settings) => (this.#settings = settings)));
        $effect(() => {
            void this.look();
            const back = () => { if (document.visibilityState === "visible") void this.look(); };
            document.addEventListener("visibilitychange", back);
            return () => document.removeEventListener("visibilitychange", back);
        });
    }
}

/** Whether the helper at `url` has a Phonic key. What Phonic makes of it, a
 *  call says. @param {string} url */
async function canPhonic(url) {
    try {
        await phonicVoices(url);
        return true;
    } catch (error) {
        return error instanceof PhonicError && !["no_key", "unpaired", "helper"].includes(error.code);
    }
}

/**
 * Dark or light: as the device has it, or as the person chose in
 * Settings, kept on this device. `data-theme` on the page's root says
 * which is shown, and `app.css` has the colors of each. `index.html` sets
 * it first, before anything is painted.
 */

import { readLocal, writeLocal } from "./local.js";

/** @typedef {"system" | "dark" | "light"} ThemeChoice */

const KEY = "agex-theme";

/** @param {string | null} value @returns {ThemeChoice} */
const choiceOf = (value) => (value === "dark" || value === "light" ? value : "system");

export class Theme {
    /** @type {ThemeChoice} */
    #choice = $state("system");
    #deviceLight = $state(false);

    /** @param {Window} [win] */
    constructor(win = globalThis.window) {
        this.#choice = choiceOf(readLocal(KEY));
        const light = win?.matchMedia?.("(prefers-color-scheme: light)");
        this.#deviceLight = light?.matches ?? false;
        light?.addEventListener?.("change", (e) => {
            this.#deviceLight = e.matches;
            this.#show();
        });
        // chosen in another tab
        win?.addEventListener?.("storage", (e) => {
            if (e.key !== KEY && e.key !== null) return;
            this.#choice = choiceOf(e.newValue);
            this.#show();
        });
        this.#show();
    }

    get choice() { return this.#choice; }
    set choice(choice) {
        this.#choice = choice;
        writeLocal(KEY, choice);
        this.#show();
    }

    get dark() { return this.#choice === "system" ? !this.#deviceLight : this.#choice === "dark"; }

    #show() {
        if (typeof document !== "undefined") document.documentElement.dataset.theme = this.dark ? "dark" : "light";
    }
}

export const theme = new Theme();

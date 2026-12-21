import { readLocal, writeLocal } from "../../local.js";

// A display hint only. Credentials and the pinned key stay in device.js.
const key = "agex-paired-hub-name";
export const paired = $state({ name: readLocal(key) ?? "" });

/** @param {string} name */
export function showPaired(name) {
    paired.name = name;
    writeLocal(key, name);
}

/** This page's browser: the session's tabs, through the extension. */

import { browserExtension } from "./browser-extension.svelte.js";
import { Browser } from "./browser-tabs.js";

export * from "./browser-tabs.js";

export const browser = new Browser(browserExtension);

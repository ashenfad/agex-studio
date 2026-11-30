/**
 * The full images this page reads: the store's media store, and, while
 * sync connects a repo and images are kept by reference, that repo's
 * media branch for one not here (`ReadThroughMedia`, in `media-sync.js`;
 * `sync.svelte.js` connects it). Sessions' requests, the transcript and
 * bundles read through it, so an image taken on another device is read
 * once, when it's first needed.
 */

import { ReadThroughMedia } from "./media-sync.js";
import { openStore } from "./store.js";

export const fullImages = new ReadThroughMedia({ local: async () => (await openStore()).media });

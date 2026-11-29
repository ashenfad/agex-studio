/**
 * The site-filter extension's fixed ids: a copy's id comes from the
 * public key its manifest carries, so each build has one of its own. No
 * private key is needed for the ones that load unpacked, nor kept; the
 * signed package's is the studio's deploy's secret.
 */

/** The dev build's id, from `extensions/filters/dev-key.pub`. */
export const DEV_FILTERS_ID = "ngjmgbacljndefdfpjogmfoominpdkaa";

/** The id of the build the studio's site offers for download, from
 *  `extensions/filters/site-key.pub`. */
export const SITE_FILTERS_ID = "knojdchlclobdfbmhcjkgdbpnlomigdb";

/** The id of the build the studio's site offers as a signed package (a
 *  `.crx`), for a browser that installs one from a download, as Bare on
 *  Android does: from `extensions/filters/crx-key.pub`. Its private half
 *  signs the package in the studio's deploy, and is kept nowhere in the
 *  repository. */
export const CRX_FILTERS_ID = "bgcedeodeaobmllgkkjamapmnfppfbfg";

/** Where the studio's site serves the site build zipped (one folder to
 *  load unpacked), the signed package, and the update manifest the
 *  package's `update_url` names. */
export const FILTERS_DOWNLOAD = "/extension/agex-site-filters.zip";
export const FILTERS_CRX = "/extension/agex-site-filters.crx";
export const FILTERS_UPDATES = "/extension/site-filters-updates.xml";

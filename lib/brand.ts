/**
 * The product's name, in one place.
 *
 * Files that cannot import this carry the same strings by hand and have to be
 * kept in step with it: public/manifest.json, public/sw.js (the service worker
 * runs outside the bundle) and the HTML e-mails in lib/notifications.ts.
 */
export const APP_NAME = "RetailOps AU";

/** Shown beside the name in the browser tab and install prompts. */
export const APP_TAGLINE = "Rostering & daily operations";

/** `--brand` (hsl(246 68% 52%)) as a hex, for places CSS variables cannot reach:
 *  the browser's theme colour and e-mail markup. Keep in step with globals.css
 *  and the `theme_color` in public/manifest.json. */
export const BRAND_HEX = "#4231D8";

/**
 * Product names and the extension id on the server, in one place.
 * EXT must match an id in OrbitHub's EXTS (orbithub/src/lib/util.js): it names the API
 * routes (/api/v1/proxydeck/...) and the access the user needs. Icons: static/brand/*.svg
 * (then `node scripts/make-icons.mjs`); store name and description: static/manifest.json.
 */
export const BRAND = {
  /** Shown in the toolbar, popup, options page and on-page button. */
  name: "ProxyDeck",
  /** The server / web panel the user signs in to. */
  hubName: "OrbitHub",
} as const;

export const EXT = "proxydeck";

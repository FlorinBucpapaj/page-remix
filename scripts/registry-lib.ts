/**
 * Browser bundle for the registry website (sitemods-registry/site/lib.js).
 * Re-exports the extension's own search, validation, fingerprint and share-code
 * code, so the site checks mods with exactly the rules the extension uses.
 *
 *   npm run registry:bundle -- ../sitemods-registry
 */
export { modSearchDoc, searchMods, similarity } from '../src/core/search';
export { parseMod, checkMod, siteOrigins, summarizePermissions, describePatch } from '../src/core/validate';
export { fingerprint, decodeShareCode, encodeShareCode, stableStringify } from '../src/core/share';
export { runsCode, scriptPatches, lineCount } from '../src/core/scripts';

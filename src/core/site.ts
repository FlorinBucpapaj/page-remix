/**
 * The project's public website (GitHub Pages, built from site/), and the page
 * the browser opens after someone removes the extension.
 */

export const SITE_URL = 'https://florinbucpapaj.github.io/page-remix/';
export const PRIVACY_URL = `${SITE_URL}privacy.html`;

/** Chrome ignores uninstall URLs longer than this. */
const MAX_UNINSTALL_URL = 1023;

/** Short browser family name only (no full version), so the URL can't fingerprint anyone. */
export function browserFamily(brands: { brand: string }[] | undefined, userAgent = ''): string {
  const names = (brands ?? []).map((b) => b.brand);
  const known = ['Edge', 'Brave', 'Opera', 'Vivaldi', 'Chrome'];
  for (const k of known) if (names.some((n) => n.includes(k))) return k;
  if (/Edg\//.test(userAgent)) return 'Edge';
  if (/OPR\//.test(userAgent)) return 'Opera';
  if (/Chrome\//.test(userAgent)) return 'Chrome';
  return 'Other';
}

/**
 * The uninstall survey: the extension version and browser family, nothing else.
 * The page lets people say why they left, if they want to.
 */
export function uninstallUrl(version: string, browserName: string): string {
  const v = version.replace(/[^\w.-]/g, '').slice(0, 32);
  const b = browserName.replace(/[^\w]/g, '').slice(0, 16);
  const url = `${SITE_URL}goodbye.html?v=${encodeURIComponent(v)}&b=${encodeURIComponent(b)}`;
  return url.length <= MAX_UNINSTALL_URL ? url : `${SITE_URL}goodbye.html`;
}

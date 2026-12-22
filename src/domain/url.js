/**
 * Canonical URL handling.
 *
 * This module is the single source of truth for how a raw reference becomes a
 * canonical key. It is pure (only the global `URL` / `URLSearchParams`), so the
 * exact same functions can be embedded into the generated browser runtime —
 * which is what keeps the runtime lookup keys identical to the build keys (S8).
 */

/**
 * Encode a query string into a canonical, order-independent form.
 * @param {string} search e.g. "?b=2&a=1"
 * @returns {string} e.g. "?a=1&b=2", or "" when there are no parameters
 */
export function encodePairs(search) {
  const entries = [...new URLSearchParams(search || '').entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return entries.length ? '?' + entries.map(([k, v]) => `${k}=${v}`).join('&') : '';
}

/**
 * Canonicalize a URL: lowercase origin, drop the hash, and sort the query.
 * @returns {string|null} canonical form, or null for non-http(s) / invalid input
 */
export function canonicalizeUrl(raw, base) {
  let u;
  try {
    u = base ? new URL(String(raw), base) : new URL(String(raw));
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return `${u.origin}${u.pathname}${encodePairs(u.search)}`;
}

/**
 * Canonical key for a *page*: like `canonicalizeUrl`, but with a single trailing
 * slash removed (except at the root) so "/a/" and "/a" address the same page.
 */
export function canonicalPageKey(raw, base) {
  const canonical = canonicalizeUrl(raw, base);
  if (!canonical) return null;
  const u = new URL(canonical);
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  return canonicalizeUrl(u.href);
}

/**
 * Break a URL into the pieces the rule/capture layers match against.
 * @returns {{url: URL, href: string, canonical: string, origin: string, pathname: string, pathWithQuery: string, search: string}|null}
 */
export function urlInfo(raw, base) {
  let u;
  try {
    u = base ? new URL(String(raw), base) : new URL(String(raw));
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const canonical = canonicalizeUrl(u.href);
  const noHash = new URL(u.href);
  noHash.hash = '';
  return {
    url: u,
    href: noHash.href,
    canonical,
    origin: u.origin,
    pathname: u.pathname,
    pathWithQuery: u.pathname + u.search,
    search: u.search,
  };
}

/**
 * Normalize a base path to always have a leading and trailing slash and no
 * repeated slashes (e.g. "sub//x" -> "/sub/x/").
 */
export function normalizeBasePath(value) {
  let base = String(value || '/').trim();
  if (!base.startsWith('/')) base = '/' + base;
  if (!base.endsWith('/')) base += '/';
  return base.replace(/\/{2,}/g, '/');
}

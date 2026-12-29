/**
 * Replay-request keying.
 *
 * A "replay" bundle answers a whole family of requests (e.g. one detail endpoint
 * called once per id) from a single local file, instead of capturing a page per id.
 * The bundle is keyed by a canonical request key; the build and the generated runtime
 * both derive it with `replayRequestKey` (embedded verbatim into the runtime, like
 * `domain/url.js`) so the lookup keys always line up (invariant S8).
 */

import { canonicalizeUrl } from './url.js';

export function matchesExpectedReplayError(rule, { status, headers, body }) {
  if (!rule || status !== rule.status ||
      !/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(headers['content-type'] || '')) return false;
  try {
    const value = JSON.parse(body);
    return value !== null && typeof value === 'object' && !Array.isArray(value) &&
      Object.entries(rule.jsonFields).every(([k, v]) => Object.hasOwn(value, k) && value[k] === v);
  } catch {
    return false;
  }
}

/**
 * Canonical key for a replayable request.
 *
 * @param {string} method    HTTP method.
 * @param {string} url       absolute or base-relative request URL.
 * @param {string[]|null} keyParams
 *        Query parameters that identify the response. When set, every other
 *        parameter is ignored — so a cache-buster like `&v=<hash>` still resolves
 *        to the same bundled entry.
 * @returns {string|null} e.g. "GET https://host/api/x?a=1&id=2", or null for a non-http(s)/invalid URL.
 */
export function replayRequestKey(method, url, keyParams) {
  const canonical = canonicalizeUrl(url);
  if (!canonical) return null;
  const m = String(method || 'GET').toUpperCase();
  if (!keyParams || !keyParams.length) return `${m} ${canonical}`;
  const u = new URL(canonical);
  const pairs = [];
  for (const name of keyParams) {
    const value = u.searchParams.get(name);
    if (value !== null) pairs.push([name, value]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const query = pairs.length
    ? '?' + pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
    : '';
  return `${m} ${u.origin}${u.pathname}${query}`;
}

/**
 * Facts — the descriptor a rule condition is evaluated against (spec §5).
 *
 * Facts are derived from a resource's URL plus whatever the request/response
 * adds (content type, initiator, status, size, ...). Pure.
 */

import { baseContentType, extensionOf, inferTypeFromUrl } from '../content-type.js';
import { urlInfo } from '../url.js';

/**
 * `pathname + sorted query` (spec §5), derived from the canonical URL so the
 * fact is order-independent regardless of how the caller built the `urlInfo`.
 */
function sortedPathWithQuery(info) {
  if (!info) return '';
  if (!info.canonical) return info.pathWithQuery || '';
  const u = new URL(info.canonical);
  return u.pathname + u.search;
}

/**
 * Build a facts descriptor from a URL.
 *
 * @param {string} raw        raw or absolute URL
 * @param {string} [base]     base to resolve against
 * @param {object} [extra]    request/response fields: type, contentType, initiator,
 *                            elementTag, sameOrigin, status, size, depth, method
 * @returns {object|null}
 */
export function factsFromUrl(raw, base, extra = {}) {
  const info = urlInfo(raw, base);
  if (!info) return null;
  return {
    url: info.canonical,
    pathname: info.pathname,
    pathWithQuery: sortedPathWithQuery(info),
    host: info.url.host,
    origin: info.origin,
    extension: extensionOf(info.pathname),
    contentType: extra.contentType ? baseContentType(extra.contentType) : '',
    type: extra.type || inferTypeFromUrl(info.canonical),
    initiator: extra.initiator || '',
    elementTag: extra.elementTag || '',
    sameOrigin: extra.sameOrigin,
    status: extra.status,
    size: extra.size,
    depth: extra.depth,
    method: (extra.method || 'GET').toUpperCase(),
    info,
  };
}

/**
 * Build facts for a resource already classified by type, when only a partial
 * `urlInfo` (or none) is available. Used by the policy layer, which is called
 * with a `type` and a resource `info` rather than a raw URL.
 */
export function factsForType(type, info, extra = {}) {
  return {
    url: info ? info.canonical : '',
    pathname: info ? info.pathname : '',
    pathWithQuery: sortedPathWithQuery(info),
    host: info && info.url ? info.url.host : '',
    origin: info ? info.origin : '',
    extension: info ? extensionOf(info.pathname) : '',
    contentType: extra.contentType ? baseContentType(extra.contentType) : '',
    type: type || 'other',
    initiator: extra.initiator || type || '',
    elementTag: extra.elementTag || '',
    sameOrigin: extra.sameOrigin,
    status: extra.status,
    size: extra.size,
    depth: extra.depth,
    method: (extra.method || 'GET').toUpperCase(),
    info: info || null,
  };
}

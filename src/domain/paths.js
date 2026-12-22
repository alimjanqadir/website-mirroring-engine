import { extensionForContentType } from './content-type.js';
import { sha1 } from './hash.js';

/**
 * Output path allocation.
 *
 * Allocators are deterministic and case-insensitive: the same inputs always
 * produce the same layout, and two paths that differ only by case can never
 * collide on a case-insensitive filesystem.
 */

/** Turn one URL path segment into a filesystem-safe segment. */
export function sanitizeUrlSegment(segment) {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    /* keep raw */
  }
  let safe = decoded.replace(/[^A-Za-z0-9._~-]/g, '_');
  if (!safe || safe === '.' || safe === '..') safe = '_';
  if (safe !== decoded) safe = `${safe}_${sha1(segment).slice(0, 8)}`;
  return safe;
}

/** Sanitize a whole URL pathname into a relative output path (no leading slash). */
export function sanitizeUrlPath(pathname) {
  const parts = String(pathname || '/').split('/').filter(Boolean);
  const safe = parts.map(sanitizeUrlSegment);
  if (!safe.length) return '';
  return safe.join('/');
}

/** Append a content-type-derived extension when the leaf has none. */
export function withContentTypeExtension(relPath, contentType) {
  const leaf = relPath.split('/').pop() || '';
  const hasExtension = leaf.lastIndexOf('.') > 0;
  if (!leaf || hasExtension) return relPath;
  const ext = extensionForContentType(contentType);
  if (!ext || ext === 'bin') return relPath;
  return `${relPath}.${ext}`;
}

/** Preferred output path for a mirrored page. */
export function preferredPagePath(pageUrl) {
  const u = new URL(pageUrl);
  const safe = sanitizeUrlPath(u.pathname);
  if (!safe) return 'index.html';
  const last = safe.split('/').pop() || '';
  if (last.includes('.')) return safe;
  return `${safe}/index.html`;
}

/** Preferred output path for a mirrored resource. */
export function preferredResourcePath(record, origin) {
  const u = new URL(record.canonical);
  const safe = sanitizeUrlPath(u.pathname);
  if (u.origin === origin && safe && !safe.startsWith('_mirror/')) {
    return withContentTypeExtension(safe, record.contentType);
  }
  const host = sanitizeUrlSegment(u.host || 'external');
  const leaf = safe || 'index';
  return withContentTypeExtension(`_mirror/external/${host}/${leaf}`, record.contentType);
}

/** Deterministic output path for a cached XHR/fetch response. */
export function allocateXhrPath(record) {
  const ext = extensionForContentType(record.contentType);
  return `_mirror/xhr/${sha1(record.method + ' ' + record.canonical).slice(0, 20)}.${ext}`;
}

/**
 * Create an allocator that hands out unique paths.
 *
 * @param {string[]} reserved paths that are already taken
 */
export function createPathAllocator(reserved = []) {
  const exact = new Set();
  const folded = new Set();
  const fold = (p) => p.toLowerCase();
  const reserve = (p) => {
    exact.add(p);
    folded.add(fold(p));
  };
  for (const p of reserved) reserve(p);
  const taken = (p) => exact.has(p) || folded.has(fold(p));

  return {
    has: taken,
    take(preferred, fallbackFactory) {
      let rel = preferred;
      if (!rel || taken(rel)) rel = fallbackFactory();
      let i = 1;
      while (taken(rel)) rel = fallbackFactory(i++);
      reserve(rel);
      return rel;
    },
  };
}

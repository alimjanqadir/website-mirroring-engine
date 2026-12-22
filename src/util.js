import path from 'node:path';

// One import surface for the pure domain core, so internal modules do not reach
// into `domain/*` directly. Only the pieces the engine actually uses are re-exported.
export { sha1 } from './domain/hash.js';
export { canonicalPageKey, canonicalizeUrl, normalizeBasePath, urlInfo } from './domain/url.js';
export { matchUrlPattern, validatePattern } from './domain/patterns.js';
export {
  RESOURCE_TYPES,
  contentTypeOf,
  extensionForContentType,
  inferTypeFromUrl,
  isCssContent,
  isHtmlContentType,
  isJsContent,
  isJsonContent,
  isTextContentType,
  isDataAssetUrl,
} from './domain/content-type.js';
export { sanitizeUrlPath, sanitizeUrlSegment } from './domain/paths.js';

// Node-only helpers (filesystem / formatting). Kept out of the domain core.

/** Resolve `relativePath` under `root`, refusing to escape it. */
export function safeJoin(root, relativePath) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, relativePath);
  const rel = path.relative(resolvedRoot, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`output path escapes output directory: ${relativePath}`);
  }
  return resolved;
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

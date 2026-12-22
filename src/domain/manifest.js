import { sha256 } from './hash.js';

/**
 * Pure manifest assembly.
 *
 * Takes already-computed capture/host records and produces the manifest object
 * that is written to `_mirror/manifest.json`. No I/O, no browser.
 */

/** Stable, content-derived runtime version tag. */
export function runtimeVersion(parts) {
  return sha256(JSON.stringify(parts)).slice(0, 12);
}

function totalWrittenBytes(resources, xhr, pages) {
  return (
    resources.reduce((sum, r) => sum + (r.writtenSize || 0), 0) +
    xhr.reduce((sum, r) => sum + (r.writtenSize || 0), 0) +
    pages.reduce((sum, p) => sum + (p.writtenSize || 0), 0)
  );
}

export function assembleManifest({
  engineName,
  engineVersion,
  builtAt,
  inputUrl,
  origin,
  basePath,
  preset,
  ruleName,
  serializedRules,
  pages,
  redirects,
  resources,
  xhr,
  apiEndpoints,
  decisions = [],
  warnings,
  capturedBytes,
  requestsSeen,
}) {
  const writtenBytes = totalWrittenBytes(resources, xhr, pages);
  return {
    engine: { name: engineName, version: engineVersion },
    builtAt,
    source: { inputUrl, origin },
    basePath,
    preset,
    ruleName: ruleName || '',
    rules: serializedRules,
    pages: pages
      .map((p) => ({ url: p.url, file: p.localPath, status: p.status, bytes: p.writtenSize || 0 }))
      .sort((a, b) => a.url.localeCompare(b.url)),
    redirects: redirects
      .map((r) => ({ from: r.from, file: r.file, target: r.target }))
      .sort((a, b) => a.from.localeCompare(b.from)),
    resources: resources
      .map((r) => ({
        url: r.canonical,
        file: r.localPath,
        type: r.type,
        status: r.status,
        contentType: r.contentType,
        bytes: r.writtenSize || 0,
      }))
      .sort((a, b) => a.url.localeCompare(b.url)),
    apiEndpoints: apiEndpoints || [],
    decisions: decisions
      .map((d) => ({ url: d.url, type: d.type, effect: d.effect }))
      .sort((a, b) =>
        a.url !== b.url ? a.url.localeCompare(b.url) : a.type !== b.type ? a.type.localeCompare(b.type) : a.effect.localeCompare(b.effect)
      ),
    xhr: xhr
      .map((r) => ({
        key: `${r.method} ${r.canonical}`,
        url: r.canonical,
        method: r.method,
        type: r.resourceType,
        file: r.localPath,
        status: r.status,
        contentType: r.contentType,
        bytes: r.writtenSize || 0,
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    warnings,
    errors: [],
    stats: {
      pages: pages.length,
      redirects: redirects.length,
      resources: resources.length,
      xhr: xhr.length,
      decisions: decisions.length,
      capturedBytes,
      writtenBytes,
      requestsSeen,
      warnings: warnings.length,
    },
  };
}

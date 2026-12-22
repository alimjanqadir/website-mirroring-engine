/**
 * `replace` — match a URL and point it elsewhere (spec §8, D16).
 *
 * `with` is a cloud URL or a local URI. When the pattern ends with `**` the
 * matched tail is appended to `with` (§8.2). The legacy `{url|body|file}`
 * object form is still accepted for backward compatibility — content synthesis
 * and file vendoring are the deferred bits of the spec (§16).
 */

import { matchUrlPattern, validatePattern } from '../patterns.js';
import { canonicalizeUrl, urlInfo } from '../url.js';
import { contentTypeOf } from '../content-type.js';

const GLOB_CHARS = /[*?[\]{}()!+@]/;

/** Resolve a `with` string to a canonical absolute URL (cloud URL or local URI). */
function resolveTarget(origin, value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('replacement URL must be a non-empty string');
  }
  let canonical;
  if (/^https?:\/\//i.test(value)) canonical = canonicalizeUrl(value);
  else if (value.startsWith('/') && !value.startsWith('//')) canonical = canonicalizeUrl(origin + value);
  else throw new Error(`replacement URL "${value}" must start with "/" or "http(s)://"`);
  if (!canonical) throw new Error(`invalid replacement URL "${value}"`);
  return canonical;
}

async function compileWith(decl, where, { origin, baseDir, statFile }) {
  const { with: value } = decl;
  if (typeof value === 'string') {
    return { kind: 'url', url: resolveTarget(origin, value) };
  }
  const keys = ['url', 'body', 'file'].filter((k) => value[k] !== undefined);
  if (keys.length !== 1) throw new Error(`${where}.with must define exactly one of url, body, file`);
  if (value.url !== undefined) {
    return { kind: 'url', url: resolveTarget(origin, value.url) };
  }
  if (value.body !== undefined) {
    return { kind: 'body', body: value.body, contentType: value.contentType || 'text/plain; charset=utf-8' };
  }
  if (value.contentType && !/^[\w.+-]+\/[\w.+-]+/.test(value.contentType)) {
    throw new Error(`${where}.with.contentType is not a valid MIME type: ${value.contentType}`);
  }
  if (!statFile) throw new Error(`${where}.with.file is not supported in this environment`);
  const filePath = await statFile(value.file);
  if (!filePath) throw new Error(`${where}.with.file does not exist: ${value.file}`);
  return { kind: 'file', file: value.file, filePath, contentType: value.contentType || contentTypeOf(filePath) };
}

/**
 * Compile one `replace` declaration into the engine's compiled entry.
 * @returns {Promise<{match:string, with:object, prefix:boolean, withAfter:string}>}
 */
export async function compileReplaceRule(decl, index, { origin, baseDir, statFile }) {
  const where = `replace[${index}]`;
  validatePattern(decl.match);
  const prefix = decl.match.endsWith('**');
  const spec = await compileWith(decl, where, { origin, baseDir, statFile });
  if (!prefix && typeof decl.with === 'string' && decl.with.includes('**')) {
    throw new Error(`${where}: "with" uses "**" but "match" does not end with "**"`);
  }
  if (prefix && spec.kind === 'url') {
    const raw = typeof decl.with === 'string' ? decl.with : decl.with.url;
    const star = raw.indexOf('**');
    if (star >= 0) {
      const before = raw.slice(0, star);
      const after = raw.slice(star + 2);
      return { match: decl.match, with: { kind: 'url', url: resolveTarget(origin, before) }, prefix: true, withAfter: after };
    }
  }
  return { match: decl.match, with: spec, prefix: false, withAfter: '' };
}

/** First replace entry whose pattern matches `info`, or null. */
export function findReplaceRule(replace, info) {
  for (const rule of replace || []) {
    if (matchUrlPattern(rule.match, info)) return rule;
  }
  return null;
}

/** First *URL* replacement matching `info` (synthetic body/file rules stop the chain). */
export function findUrlReplacement(config, info) {
  return findReplaceRule(config.replace, info);
}

/** First synthetic (body/file) replacement matching `info`, or null. */
export function findSyntheticReplacement(config, info) {
  const rule = findReplaceRule(config.replace, info);
  if (!rule || rule.with.kind === 'url') return null;
  return rule;
}

function tailAfter(pattern, current) {
  const staticPrefix = pattern.slice(0, -2);
  const info = urlInfo(current);
  const target = staticPrefix.includes('://') ? current : info.pathWithQuery;
  if (target.startsWith(staticPrefix)) return target.slice(staticPrefix.length);
  return '';
}

function applyRuleUrl(rule, current) {
  if (!rule.prefix) return rule.with.url;
  return rule.with.url + tailAfter(rule.match, current) + (rule.withAfter || '');
}

/**
 * Apply URL replacement rules (url kind only; synthetic body/file rules stop the
 * chain). Returns `{ original, url, canonical, synthetic }` or throws on a cycle.
 */
export function resolveReplacedUrl(rawUrl, base, { origin, replace }) {
  const original = canonicalizeUrl(rawUrl, base);
  if (!original) return null;
  // Fast path: with no `replace` rules the URL is already canonical (the common case).
  if (!replace || replace.length === 0) return { original, url: original, canonical: original, synthetic: null };
  let current = original;
  const seen = new Set([original]);
  for (let step = 0; step < 12; step++) {
    const info = urlInfo(current);
    const rule = findReplaceRule(replace, info);
    if (!rule) return { original, url: current, canonical: current, synthetic: null };
    if (rule.with.kind !== 'url') return { original, url: current, canonical: current, synthetic: rule };
    const next = applyRuleUrl(rule, current);
    if (!next || next === current || seen.has(next)) {
      throw new Error(`replacement cycle detected while resolving ${current}`);
    }
    seen.add(next);
    current = next;
  }
  throw new Error(`too many replacement steps while resolving ${rawUrl}`);
}

/** Manifest-safe projection of a compiled replace entry (never leaks local paths). */
export function serializeReplaceEntry(rule) {
  if (rule.with.kind === 'url') return { match: rule.match, with: { url: rule.with.url } };
  return { match: rule.match, with: { kind: rule.with.kind, contentType: rule.with.contentType } };
}

/** True when a replace pattern is a literal URL (no glob/regex metacharacters). */
export function isLiteralPattern(pattern) {
  return typeof pattern === 'string' && !pattern.startsWith('re:') && !GLOB_CHARS.test(pattern);
}

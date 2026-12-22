/**
 * Guards — the single place correctness is defined and defended (D10, spec §10).
 *
 * `assertCorrectConfig` rejects contradictory configs before any crawl (S1–S5).
 * `isRequiredLocal` answers S6 for the capture stage: a failure is fatal only
 * when it breaks a `local` promise.
 */

import { canonicalizeUrl, urlInfo } from '../url.js';
import { matchUrlPattern } from '../patterns.js';
import { decideEffect } from './evaluate.js';
import { isProtectedRule } from './protected.js';
import { resolveReplacedUrl } from './replace.js';

export const ALWAYS_LOCAL_TYPES = Object.freeze(['document', 'fetch', 'xhr']);
const PROTECTED_INITIATORS = Object.freeze(['document', 'fetch', 'xhr']);

function asArray(value) {
  return Array.isArray(value) ? value : [value];
}

function mentionsProtected(when, field, values) {
  if (!when || when[field] === undefined) return false;
  return asArray(when[field]).some((v) => values.includes(v));
}

/** S1/S2 — a non-protected rule must not classify a protected fact as non-local. */
function assertNoProtectedOverride(rules) {
  for (const rule of rules) {
    if (isProtectedRule(rule) || rule.then === 'localize') continue;
    if (mentionsProtected(rule.when, 'initiator', PROTECTED_INITIATORS)) {
      throw new Error(
        `${rule.id || 'rule'}: documents, fetch and xhr must stay "local" so the mirror works from another origin (S1/S2)`
      );
    }
    if (mentionsProtected(rule.when, 'type', ALWAYS_LOCAL_TYPES)) {
      const type = asArray(rule.when.type).find((t) => ALWAYS_LOCAL_TYPES.includes(t));
      throw new Error(
        `${rule.id || 'rule'}: ${type} must stay "local" so the mirror works from another origin without CORS failures (${
          type === 'document' ? 'S1' : 'S2'
        })`
      );
    }
  }
}

/** S3 — every seed must stay on the input origin. */
function assertSeedsOnOrigin(config) {
  for (const seed of config.pages?.seeds || []) {
    const canonical = canonicalizeUrl(seed);
    const origin = canonical ? new URL(canonical).origin : null;
    if (origin !== config.origin) {
      throw new Error(`pages.seeds must stay on the input origin (${config.origin}): "${seed}"`);
    }
  }
}

/** S4 — no replacement cycles (self-targets and longer chains). */
function assertReplaceSafe(config) {
  for (const rule of config.replace || []) {
    if (rule.with.kind !== 'url' || rule.prefix || rule.match.startsWith('re:')) continue;
    const info = urlInfo(resolveSample(rule.match, config.origin));
    if (!info) continue;
    if (info.canonical === rule.with.url) {
      throw new Error(`replace rule "${rule.match}" replaces a URL with itself (${rule.with.url})`);
    }
    if (matchUrlPattern(rule.match, urlInfo(rule.with.url))) {
      throw new Error(`replace rule "${rule.match}" creates a replacement cycle: "${rule.match}" matches its own target`);
    }
  }
  for (const rule of config.replace || []) {
    if (rule.with.kind !== 'url' || rule.prefix || rule.match.startsWith('re:')) continue;
    const sample = resolveSample(rule.match, config.origin);
    try {
      resolveReplacedUrl(sample, undefined, { origin: config.origin, replace: config.replace });
    } catch (e) {
      throw new Error(`replace rule "${rule.match}" creates a replacement cycle: ${e.message}`);
    }
  }
}

function resolveSample(pattern, origin) {
  if (pattern.includes('://')) return pattern;
  return origin + (pattern.startsWith('/') ? pattern : `/${pattern}`);
}

/** Run every resolve-time correctness check. */
export function assertCorrectConfig(config) {
  assertSeedsOnOrigin(config);
  assertNoProtectedOverride(config.rules || []);
  assertReplaceSafe(config);
}

/** S6 — does the config promise this fact will be captured locally? */
export function isRequiredLocal(facts, config) {
  return decideEffect(config.rules, facts, 'localize') === 'localize';
}

/**
 * Back-compatible facade over the modular config & rule system.
 *
 * The real work lives in `domain/config/*` (resolve) and `domain/rules/*`
 * (facts, match, evaluate, effects, replace, protected, guards). This module
 * keeps the engine's historical entry points — and the `./rules` package export —
 * working while `index.js` / the pipeline migrate onto `resolveConfig()` directly.
 *
 * See docs/rule-system.md and docs/implementation-plan.md (Phase 2).
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RuleValidationError } from './errors.js';
import { resolveConfig } from './domain/config/resolve.js';
import { policyForResource } from './domain/policy.js';
import { resolveReplacedUrl, serializeReplaceEntry } from './domain/rules/replace.js';

export { resolveReplacedUrl };

// Authoring DSL (spec §7.2) — sugar that builds the canonical data form.
export { when, localize, remote, drop, skip, passthrough, replace, defineTemplate } from './domain/rules/dsl.js';

/** Load a `.json` / `.mjs` / `.js` rule file and return the raw config document. */
export function loadRulesFile(filePath) {
  const resolved = path.resolve(filePath);
  if (resolved.toLowerCase().endsWith('.json')) {
    return fs.readFile(resolved, 'utf8').then((text) => JSON.parse(text));
  }
  return import(pathToFileURL(resolved).href + `?t=${Date.now()}`).then((mod) => {
    const value = mod.default !== undefined ? mod.default : mod;
    if (!value || typeof value !== 'object') {
      throw new Error(`rule module ${filePath} must export an object`);
    }
    return value;
  });
}

/** `statFile` adapter injected into `resolveConfig` (the one I/O capability it needs). */
async function statFile(baseDir, rel) {
  const resolved = path.resolve(baseDir, rel);
  try {
    const stat = await fs.stat(resolved);
    return stat.isFile() ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a config document into a `MirrorConfig`. Kept as the engine's historical
 * name; delegates to `resolveConfig()` and wraps failures as `RuleValidationError`.
 */
export async function normalizeRules(rawRules, { baseDir = process.cwd(), inputUrl } = {}) {
  if (!inputUrl) throw new Error('normalizeRules requires inputUrl');
  try {
    return await resolveConfig(rawRules || { preset: 'full' }, {
      baseDir,
      inputUrl,
      statFile: (rel) => statFile(baseDir, rel),
    });
  } catch (e) {
    if (e instanceof RuleValidationError) throw e;
    throw new RuleValidationError(e.message, e.details);
  }
}

/** Coarse `local | remote | …` policy for a (type, urlInfo) pair. */
export function effectivePolicy(config, type, info) {
  return policyForResource(config, type, info);
}

/** Manifest-safe projection of the resolved config (never leaks local replace paths). */
export function serializeRulesForManifest(config) {
  return {
    name: config.name,
    preset: config.preset,
    pages: config.pages,
    policies: config.policies,
    rules: (config.rules || []).map((rule) => ({ id: rule.id, when: rule.when, then: rule.then })),
    replace: (config.replace || []).map(serializeReplaceEntry),
    transforms: config.transforms,
    restoreOriginHostname: config.restoreOriginHostname,
    replay: config.replay,
    limits: config.limits,
  };
}

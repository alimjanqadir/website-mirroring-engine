/**
 * `resolveConfig` — the authoring layer to resolved config boundary (spec §3, D13/D17).
 *
 * It layers a config document on top of shipped templates, expands `extends`,
 * applies the `preset` compatibility sugar, compiles `replace`/`transforms`, and
 * runs the correctness guards. The result is a `MirrorConfig` — the only input
 * the engine reads.
 *
 * Rule order (first-match-wins):
 *   protected  →  user rules  →  resource-policy sugar  →  template rules  →  default
 * User rules sit before the template/policy rules so an explicit rule always wins
 * over a preset default (the worked examples in the spec rely on this).
 */

import { RESOURCE_TYPES } from '../content-type.js';
import { ALWAYS_LOCAL_TYPES, assertCorrectConfig } from '../rules/guards.js';
import { effectToAction } from '../rules/effects.js';
import { decideEffect } from '../rules/evaluate.js';
import { factsForType } from '../rules/facts.js';
import { validateCondition } from '../rules/match.js';
import { matchUrlPattern, validatePattern } from '../patterns.js';
import { compileReplaceRule } from '../rules/replace.js';
import { DEFAULT_RULE, PROTECTED_RULES } from '../rules/protected.js';
import { canonicalizeUrl } from '../url.js';
import { configSchemaErrors } from './schema.js';
import { getTemplate } from './templates/index.js';

const MINIMAL_REMOTE_TYPES = ['image', 'media'];

function expectedActionForTemplate(templateId, type) {
  if (templateId === 'full') return 'local';
  if (templateId === 'minimal') return MINIMAL_REMOTE_TYPES.includes(type) ? 'remote' : 'local';
  return null;
}

/** Resolve `preset`/`template` sugar to a template id (or null for "user only"). */
function pickTemplateId(document) {
  if (document.template) return document.template;
  const preset = document.preset;
  if (preset === 'custom') return null;
  if (preset) return preset;
  if (document.resources || document.rules) return null;
  return 'full';
}

/** Flatten a template's `extends` chain, most-derived first (base last). */
function expandTemplate(id, seen = new Set()) {
  const template = getTemplate(id);
  if (!template) throw new Error(`unknown template "${id}"`);
  if (seen.has(id)) throw new Error(`template "${id}" has a circular extends chain`);
  seen.add(id);
  const out = [...(template.rules || [])];
  if (template.extends) out.push(...expandTemplate(template.extends, seen));
  return out;
}

function normalizePages(raw, inputUrl) {
  const src = new URL(inputUrl);
  const supplied = raw || {};
  const rawSeeds = supplied.seeds || [src.pathname + src.search];
  const seeds = [];
  for (const seed of rawSeeds) {
    let u;
    try {
      u = seed.startsWith('/') ? new URL(seed, src.origin) : new URL(seed, inputUrl);
    } catch {
      throw new Error(`pages.seeds contains an invalid URL: "${seed}"`);
    }
    const canonical = canonicalizeUrl(u.href);
    if (!canonical) throw new Error(`pages.seeds contains an invalid URL: "${seed}"`);
    if (!seeds.includes(canonical)) seeds.push(canonical);
  }
  const include = [...(supplied.include || [])];
  const ignore = [...(supplied.ignore || [])];
  const exclude = [...(supplied.exclude || []), ...ignore];
  for (const pattern of [...include, ...exclude]) validatePattern(pattern);
  // Crawl limits are opt-in: unless the author sets one explicitly, the frontier
  // captures every same-origin page reachable from the host document. The mirror
  // premise is that all of the site's perceivable content is reproduced, so the
  // engine must not impose arbitrary page/depth/click gates of its own.
  return {
    seeds,
    followLinks: supplied.followLinks !== undefined ? supplied.followLinks : true,
    include,
    exclude,
    ignore,
    maxPages: supplied.maxPages ?? Infinity,
    maxDepth: supplied.maxDepth ?? Infinity,
    scroll: supplied.scroll !== undefined ? supplied.scroll : true,
    skipRemoteMedia: supplied.skipRemoteMedia === true,
    settleMs: supplied.settleMs ?? 500,
    timeoutMs: supplied.timeoutMs ?? 120000,
    sitemap: supplied.sitemap === true,
    exploreLinks: supplied.exploreLinks === true,
    maxClickLinks: supplied.maxClickLinks ?? Infinity,
  };
}

/** Compile the legacy `resources` policy map into ordered rules. */
function resourceRules(resources) {
  const out = [];
  if (!resources) return out;
  for (const [key, value] of Object.entries(resources)) {
    if (key === 'default') {
      for (const type of RESOURCE_TYPES) {
        if (type === 'document') continue;
        out.push({ id: `@res:${type}`, when: { type }, then: value === 'remote' ? 'remote' : 'localize' });
      }
    } else {
      out.push({ id: `@res:${key}`, when: { type: key }, then: value === 'remote' ? 'remote' : 'localize' });
    }
  }
  return out;
}

/** Normalize a user rule: accept both the canonical and legacy shapes. */
function normalizeUserRule(raw, index) {
  const where = `rules[${index}]`;
  const hasCanonical = raw.when !== undefined || raw.then !== undefined;
  const hasLegacy = raw.match !== undefined || raw.action !== undefined;

  if (hasCanonical && hasLegacy) throw new Error(`${where} mixes the legacy {match,action} and canonical {when,then} forms`);
  if (hasCanonical) {
    validateCondition(raw.when, where);
    if (typeof raw.then !== 'string') throw new Error(`${where}.then must be an effect string`);
    if (!raw.then) throw new Error(`${where}.then is required`);
    return { id: raw.id || `rule:${index}`, when: raw.when || {}, then: raw.then };
  }
  if (!raw.match) throw new Error(`${where}.match is required`);
  validatePattern(raw.match);
  if (!raw.action) throw new Error(`${where}.action is required`);
  const when = { match: raw.match };
  if (raw.type) when.type = raw.type;
  return { id: raw.id || `rule:${index}`, when, then: raw.action === 'remote' ? 'remote' : 'localize' };
}

function assertRemoteRulesScoped(rules) {
  for (const rule of rules) {
    if (rule.then !== 'remote') continue;
    const type = rule.when && rule.when.type;
    if (!type || ALWAYS_LOCAL_TYPES.includes(type)) {
      throw new Error(
        `${rule.id}: remote action requires a concrete resource type other than ${ALWAYS_LOCAL_TYPES.join('/')} (got ${
          type || 'any'
        })`
      );
    }
  }
}

/**
 * Normalize the `replay` block: compile each request family's discovery pattern and
 * validate its URL template. Returns null when no replay family is declared.
 */
function normalizeReplay(raw) {
  if (!raw || !raw.requests || !raw.requests.length) return null;
  const requests = raw.requests.map((request, index) => {
    const where = `replay.requests[${index}]`;
    const discover = request.discover || {};
    let linksSrc = null;
    if (discover.links) {
      if (!discover.links.startsWith('re:')) {
        throw new Error(`${where}.discover.links must be a "re:" regex with capture groups`);
      }
      linksSrc = discover.links.slice(3);
      try {
        new RegExp(linksSrc);
      } catch (e) {
        throw new Error(`${where}.discover.links is not a valid regular expression: ${e.message}`);
      }
    }
    const urls = [...(discover.urls || [])];
    const ids = [...(discover.ids || [])];
    if (!linksSrc && !ids.length && !urls.length && !discover.catalog) {
      throw new Error(`${where}.discover needs one of: links (regex), ids, urls, catalog`);
    }
    let routeSrc = null;
    if (request.route) {
      if (!request.route.startsWith('re:')) {
        throw new Error(`${where}.route must be a "re:" regex`);
      }
      routeSrc = request.route.slice(3);
      try {
        new RegExp(routeSrc);
      } catch (e) {
        throw new Error(`${where}.route is not a valid regular expression: ${e.message}`);
      }
    }
    return {
      id: request.id || `replay:${index}`,
      urlTemplate: request.url,
      method: String(request.method || 'GET').toUpperCase(),
      keyParams: request.keyParams ? [...request.keyParams] : null,
      expectedError: request.expectedError,
      linksSrc,
      catalog: discover.catalog,
      ids,
      urls,
      routeSrc,
    };
  });
  return { requests };
}

function normalizeTransforms(raw) {
  return (raw || []).map((t, index) => {
    const where = `transforms[${index}]`;
    validatePattern(t.match);
    try {
      new RegExp(t.find, 'g');
    } catch (e) {
      throw new Error(`${where}.find is not a valid regular expression: ${e.message}`);
    }
    return {
      match: t.match,
      resourceTypes: t.resourceTypes ? [...t.resourceTypes] : null,
      find: t.find,
      replace: t.replace,
    };
  });
}

/**
 * Normalize the opt-in `restoreOriginHostname` block. `scripts` selects external
 * scripts by their original captured URL; `inlinePages` selects the pages whose
 * executable inline scripts may read `location.hostname`. Each entry is a URL
 * pattern (`glob` or `re:`); an omitted or empty list means "not selected", so
 * without this block nothing is restored. Returns null when nothing is selected.
 */
function normalizeHostnameRestore(raw) {
  if (!raw) return null;
  const out = {};
  for (const key of ['scripts', 'inlinePages']) {
    const list = raw[key];
    if (!Array.isArray(list) || !list.length) continue;
    for (const [index, pattern] of list.entries()) {
      try {
        validatePattern(pattern);
      } catch (e) {
        throw new Error(`restoreOriginHostname.${key}[${index}] ${e.message}`);
      }
    }
    out[key] = [...list];
  }
  return Object.keys(out).length ? out : null;
}

async function compileReplace(raw, { baseDir, origin, statFile }) {
  const out = [];
  const seen = new Set();
  for (const [index, decl] of (raw || []).entries()) {
    if (seen.has(decl.match)) throw new Error(`replace[${index}].match duplicates another replace rule: "${decl.match}"`);
    seen.add(decl.match);
    out.push(await compileReplaceRule(decl, index, { origin, baseDir, statFile }));
  }
  return out;
}

/**
 * Resolve a config document into a `MirrorConfig`.
 * @param {object} document
 * @param {{baseDir?:string, inputUrl:string, statFile?:function}} options
 */
export async function resolveConfig(document, { baseDir = '.', inputUrl, statFile } = {}) {
  if (!inputUrl) throw new Error('resolveConfig requires inputUrl');
  const raw = document || { preset: 'full' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('rule script must be an object');
  const schemaErrors = configSchemaErrors(raw);
  if (schemaErrors.length) throw new Error(schemaErrors.join('; '));

  const origin = new URL(inputUrl).origin;
  const templateId = pickTemplateId(raw);

  // preset/template vs legacy `resources` contradictions stay rejected.
  if (templateId !== null && raw.resources) {
    for (const [key, value] of Object.entries(raw.resources)) {
      const type = key === 'default' ? 'other' : key;
      const expected = expectedActionForTemplate(templateId, type);
      if (expected && expected !== value) {
        throw new Error(
          `preset "${templateId}" requires resources.${key}="${expected}"; use template "custom" for mixed policies`
        );
      }
    }
  }

  // The legacy `resources` map must never classify an always-local type remote (S1/S2).
  if (raw.resources) {
    if (raw.resources.default === 'remote') {
      throw new Error(
        `resources.default="remote" is not allowed because ${ALWAYS_LOCAL_TYPES.join('/')} must stay "local"; set the other resource types to "remote" explicitly`
      );
    }
    for (const type of ALWAYS_LOCAL_TYPES) {
      if (raw.resources[type] === 'remote') {
        throw new Error(
          `resources.${type}="remote" is not allowed: ${type} must stay "local" so the mirrored page works from another origin without CORS failures`
        );
      }
    }
  }

  const userRules = (raw.rules || []).map(normalizeUserRule);
  assertRemoteRulesScoped(userRules);

  const baseRules = (raw.extends || []).flatMap((id) => expandTemplate(id));
  const templateRules = templateId ? expandTemplate(templateId) : [];
  const policyRules = resourceRules(raw.resources);
  assertRemoteRulesScoped(policyRules);

  const rules = [...PROTECTED_RULES, ...baseRules, ...userRules, ...policyRules, ...templateRules, DEFAULT_RULE];

  const config = {
    name: raw.name || '',
    templateId,
    origin,
    pages: normalizePages(raw.pages, inputUrl),
    rules,
    replace: await compileReplace(raw.replace, { baseDir, origin, statFile }),
    transforms: normalizeTransforms(raw.transforms),
    restoreOriginHostname: normalizeHostnameRestore(raw.restoreOriginHostname),
    replay: normalizeReplay(raw.replay),
    limits: { maxFileBytes: raw.limits?.maxFileBytes, maxTotalBytes: raw.limits?.maxTotalBytes },
    baseDir,
  };

  assertCorrectConfig(config);

  // Derived back-compat metadata (Phase 3 drops these once the engine reads the
  // rule list directly).
  config.preset = templateId || 'custom';
  config.policies = {};
  for (const type of RESOURCE_TYPES) config.policies[type] = policyForType(config.rules, type);
  config.policies.document = 'local';

  return config;
}

function policyForType(rules, type) {
  if (type === 'document') return 'local';
  return effectToAction(decideEffect(rules, factsForType(type, null), 'localize'));
}

/** Coarse policy for a (type, urlInfo) pair — used by validation and the crawler. */
export function policyFor(config, type, info) {
  if (type === 'document') return 'local';
  const facts = info ? factsForType(type, info) : factsForType(type, null);
  return effectToAction(decideEffect(config.rules, facts, 'localize'));
}

export { matchUrlPattern };

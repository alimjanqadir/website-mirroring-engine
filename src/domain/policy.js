/**
 * Policy — the one place the engine asks "what should happen to this fact?" (spec §13).
 *
 * It is a thin, documented facade over `rules/evaluate.js` + `rules/facts.js` so
 * the pipeline never touches the rule list directly. `decide*` return an *effect*
 * (`localize | remote | drop | skip | passthrough | replace`); `policyForResource`
 * returns the coarse action (`local | remote | …`) the capture/verify stages use.
 */

import { decideEffect } from './rules/evaluate.js';
import { factsFromUrl, factsForType } from './rules/facts.js';
import { effectToAction } from './rules/effects.js';

export { isRequiredLocal } from './rules/guards.js';

/**
 * Decide the effect for a page navigation (frontier pass, spec D15).
 * @param {object} config  MirrorConfig
 * @param {string} url     page URL (raw or absolute)
 * @param {string} [base]
 * @returns {string} effect
 */
export function decideForPage(config, url, base) {
  const facts = factsFromUrl(url, base, { type: 'document', initiator: 'document' });
  return decideEffect(config.rules, facts, 'localize');
}

/**
 * Decide the effect for a resource.
 * @param {object} config  MirrorConfig
 * @param {string} type    resource type
 * @param {object|null} info  `urlInfo` record (or null)
 * @param {object} [extra]   request/response facts
 * @returns {string} effect
 */
export function decideForResource(config, type, info, extra) {
  return decideEffect(config.rules, factsForType(type, info, extra), 'localize');
}

/** Coarse action for a resource — the `local | remote | …` view used by capture/verify. */
export function policyForResource(config, type, info, extra) {
  return effectToAction(decideForResource(config, type, info, extra));
}

/**
 * True when no rule in the resolved set can produce a non-local effect, i.e. the
 * mirror promises to be fully offline (`full`, or an all-local custom config).
 */
export function isStrictOffline(config) {
  for (const rule of config.rules || []) {
    if (rule.then !== 'localize') return false;
  }
  return true;
}

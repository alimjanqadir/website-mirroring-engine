/**
 * Rule evaluation — ordered, first-match-wins (spec §7, D13).
 */

import { matchCondition } from './match.js';

/** Return the first rule whose condition matches `facts`, or null. */
export function evaluateRules(rules, facts) {
  for (const rule of rules || []) {
    if (matchCondition(rule.when, facts)) return rule;
  }
  return null;
}

/** Return the effect of the first matching rule, or `fallback`. */
export function decideEffect(rules, facts, fallback = 'localize') {
  const rule = evaluateRules(rules, facts);
  return rule ? rule.then : fallback;
}

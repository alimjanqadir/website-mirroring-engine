/**
 * Condition matching (spec §7.3).
 *
 * A `when` condition is a set of fact constraints. All present fields must
 * match (AND); an array value is an OR; strings are globs or `re:` regexes.
 *
 * The special field `match` is a URL pattern tested with the full urlInfo
 * breakdown — it carries the legacy "URL pattern" behaviour and is the bridge
 * between the ordered-URL rules and the facts model.
 */

import { matchString, matchUrlPattern } from '../patterns.js';

export const FACT_FIELDS = Object.freeze([
  'match',
  'url',
  'pathname',
  'pathWithQuery',
  'host',
  'origin',
  'extension',
  'contentType',
  'type',
  'initiator',
  'elementTag',
  'sameOrigin',
  'status',
  'size',
  'depth',
  'method',
]);

/** True when `facts` satisfies every constraint in `when`. */
export function matchCondition(when, facts) {
  if (!when || typeof when !== 'object') return true;
  for (const field of Object.keys(when)) {
    const expected = when[field];
    if (expected === undefined) continue;
    const wanted = Array.isArray(expected) ? expected : [expected];
    if (!wanted.some((value) => matchField(field, value, facts))) return false;
  }
  return true;
}

function matchField(field, expected, facts) {
  if (field === 'match') {
    if (!facts.info) return false;
    return matchUrlPattern(expected, facts.info);
  }
  const actual = facts[field];
  if (actual === undefined || actual === null) return false;
  if (typeof expected === 'number' || typeof expected === 'boolean') return actual === expected;
  return matchString(expected, String(actual));
}

/** Throw when a `when` condition references an unknown fact field or bad pattern. */
export function validateCondition(when, where = 'rule') {
  if (when === undefined || when === null) return;
  if (typeof when !== 'object' || Array.isArray(when)) {
    throw new Error(`${where}.when must be an object`);
  }
  for (const field of Object.keys(when)) {
    if (!FACT_FIELDS.includes(field)) throw new Error(`${where}.when.${field} is not a known fact`);
    const expected = when[field];
    if (!Array.isArray(expected)) continue;
    if (!expected.length) throw new Error(`${where}.when.${field} must not be an empty array`);
  }
}

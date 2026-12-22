/**
 * Rule authoring DSL (spec §7.2, D11).
 *
 * Thin sugar over the canonical serializable data form: `when(...).then(localize())`
 * returns exactly the object you would write by hand — `{ when, then }`. The DSL
 * builds data only and has no side effects, so a DSL-authored config and its
 * hand-written equivalent serialize byte-for-byte identically.
 */

/** Effect builders — each returns the canonical `then` value (spec §6). */
export function localize() {
  return 'localize';
}
export function remote() {
  return 'remote';
}
export function drop() {
  return 'drop';
}
export function skip() {
  return 'skip';
}
export function passthrough() {
  return 'passthrough';
}

/** `replace` effect: `{ match, with }` (spec §8). */
export function replace(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('replace() expects { match, with }');
  }
  if (typeof spec.match !== 'string' || !spec.match) throw new Error('replace().match must be a non-empty string');
  if (spec.with === undefined) throw new Error('replace().with is required');
  return { match: spec.match, with: spec.with };
}

/** Begin a rule: `when({ type: 'image' }).then(remote())` → `{ when, then }`. */
export function when(condition = {}) {
  if (typeof condition !== 'object' || condition === null || Array.isArray(condition)) {
    throw new Error('when() expects a fact-condition object');
  }
  return {
    then(effect) {
      if (effect === undefined) throw new Error('when(...).then() requires an effect');
      return { when: { ...condition }, then: effect };
    },
  };
}

export { defineTemplate } from '../config/templates/index.js';

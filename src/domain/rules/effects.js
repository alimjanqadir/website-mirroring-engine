/**
 * The effect taxonomy — the `then` side of a rule.
 *
 * Exactly six effects (spec §6). A rule carries a single effect.
 */

export const EFFECTS = Object.freeze([
  'localize',
  'remote',
  'drop',
  'skip',
  'passthrough',
  'replace',
]);

export function isEffect(value) {
  return typeof value === 'string' && EFFECTS.includes(value);
}

/** Effects that are meaningful for pages (the frontier pass). All but `skip` are resource effects. */
export const PAGE_EFFECTS = Object.freeze(['localize', 'skip']);
export const RESOURCE_EFFECTS = Object.freeze(['localize', 'remote', 'drop', 'passthrough', 'replace']);

/**
 * Validate a `then` value and return its effect name.
 * `then` is an effect string, or a `replace` object `{ match, with }`.
 */
export function validateEffect(then, where = 'rule') {
  if (isEffect(then)) return then;
  if (then && typeof then === 'object' && !Array.isArray(then) && then.match && then.with !== undefined) {
    return 'replace';
  }
  throw new Error(`${where}.then must be one of ${EFFECTS.join('|')} or a replace object`);
}

/** Map an effect to the coarse policy the resource pass reasons about. */
export function effectToAction(effect) {
  if (effect === 'localize') return 'local';
  if (effect === 'remote') return 'remote';
  return effect; // drop | skip | passthrough | replace
}

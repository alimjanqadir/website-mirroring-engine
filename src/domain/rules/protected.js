/**
 * Engine-owned protected rules (spec §10.3, S1/S2).
 *
 * These are prepended to every resolved rule set and cannot be overridden, so a
 * custom rule can never make a document navigation or an API request remote.
 */

export const PROTECTED_PREFIX = '@sys/';

export const PROTECTED_RULES = Object.freeze([
  Object.freeze({ id: '@sys/document-local', when: { initiator: 'document' }, then: 'localize' }),
  Object.freeze({ id: '@sys/xhr-local', when: { initiator: ['fetch', 'xhr'] }, then: 'localize' }),
]);

/** The implicit last rule: anything not otherwise matched is mirrored locally. */
export const DEFAULT_RULE = Object.freeze({ id: '@sys/default-local', when: {}, then: 'localize' });

export function isProtectedRule(rule) {
  return Boolean(rule && typeof rule.id === 'string' && rule.id.startsWith(PROTECTED_PREFIX));
}

/**
 * Shipped templates registry (spec §9). Templates are pure data.
 */

import { full } from './full.js';
import { minimal } from './minimal.js';
import { balanced } from './balanced.js';

export { full, minimal, balanced };

export const TEMPLATES = Object.freeze({ full, minimal, balanced });
export const TEMPLATE_NAMES = Object.freeze(Object.keys(TEMPLATES));

export function getTemplate(name) {
  return Object.prototype.hasOwnProperty.call(TEMPLATES, name) ? TEMPLATES[name] : null;
}

/**
 * Register a template — identity function that validates the shape. Used by the
 * JS DSL (Phase 5) and by anyone shipping a custom template.
 */
export function defineTemplate(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('defineTemplate() expects an object');
  if (typeof spec.id !== 'string' || !spec.id) throw new Error('template.id must be a non-empty string');
  const template = {
    id: spec.id,
    extends: spec.extends,
    rules: Object.freeze([...(spec.rules || [])]),
  };
  if (spec.replace) template.replace = Object.freeze([...spec.replace]);
  return Object.freeze(template);
}

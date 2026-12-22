/**
 * JSON Schema for the config document (spec §11).
 *
 * The schema is deliberately permissive about *which* of the two rule shapes is
 * used (`{ when, then }` or the legacy `{ match, action }`) — the semantic checks
 * live in `resolve.js` and `guards.js` so the error messages stay actionable.
 */

import Ajv from 'ajv';
import { RESOURCE_TYPES } from '../content-type.js';
import { EFFECTS } from '../rules/effects.js';
import { FACT_FIELDS } from '../rules/match.js';

const ACTION_ENUM = ['local', 'remote'];

const factValue = {
  oneOf: [
    { type: 'string', minLength: 1 },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
  ],
};

const when = {
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(FACT_FIELDS.map((field) => [field, factValue])),
};

const replaceWith = {
  oneOf: [
    { type: 'string', minLength: 1 },
    {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      properties: {
        url: { type: 'string', minLength: 1 },
        body: { type: 'string' },
        file: { type: 'string', minLength: 1 },
        contentType: { type: 'string', minLength: 1 },
      },
    },
  ],
};

const rule = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1 },
    // canonical form
    when,
    then: {
      oneOf: [
        { enum: EFFECTS },
        {
          type: 'object',
          additionalProperties: false,
          required: ['match', 'with'],
          properties: { match: { type: 'string', minLength: 1 }, with: replaceWith },
        },
      ],
    },
    // legacy form
    match: { type: 'string', minLength: 1 },
    type: { enum: RESOURCE_TYPES },
    action: { enum: ACTION_ENUM },
  },
};

export const configSchema = {
  $id: 'mirror-config',
  type: 'object',
  additionalProperties: false,
  properties: {
    $schema: { type: 'string' },
    name: { type: 'string' },
    preset: { enum: ['full', 'minimal', 'balanced', 'custom'] },
    template: { type: 'string', minLength: 1 },
    extends: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
    pages: {
      type: 'object',
      additionalProperties: false,
      properties: {
        seeds: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 },
        followLinks: { type: 'boolean' },
        include: { type: 'array', items: { type: 'string', minLength: 1 } },
        exclude: { type: 'array', items: { type: 'string', minLength: 1 } },
        ignore: { type: 'array', items: { type: 'string', minLength: 1 } },
        maxPages: { type: 'integer', minimum: 1 },
        maxDepth: { type: 'integer', minimum: 0 },
        scroll: { type: 'boolean' },
        settleMs: { type: 'integer', minimum: 0 },
        timeoutMs: { type: 'integer', minimum: 1 },
        sitemap: { type: 'boolean' },
        exploreLinks: { type: 'boolean' },
        maxClickLinks: { type: 'integer', minimum: 1 },
      },
    },
    resources: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(['default', ...RESOURCE_TYPES].map((key) => [key, { enum: ACTION_ENUM }])),
    },
    rules: { type: 'array', items: rule },
    replace: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['match', 'with'],
        properties: { match: { type: 'string', minLength: 1 }, with: replaceWith },
      },
    },
    transforms: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['match', 'find', 'replace'],
        properties: {
          match: { type: 'string', minLength: 1 },
          resourceTypes: { type: 'array', items: { enum: RESOURCE_TYPES }, minItems: 1 },
          find: { type: 'string', minLength: 1 },
          replace: { type: 'string' },
        },
      },
    },
    limits: {
      type: 'object',
      additionalProperties: false,
      properties: {
        maxFileBytes: { type: 'integer', minimum: 0 },
        maxTotalBytes: { type: 'integer', minimum: 0 },
      },
    },
  },
};

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(configSchema);

/** Validate a config document; returns a list of human-readable errors (empty = valid). */
export function configSchemaErrors(document) {
  if (validate(document)) return [];
  return (validate.errors || []).map((err) => {
    const at = err.instancePath ? err.instancePath.replace(/^\//, '').replace(/\//g, '.') : '(root)';
    return `${at}: ${err.message}`;
  });
}

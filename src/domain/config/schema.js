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
        skipRemoteMedia: { type: 'boolean' },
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
    // Opt-in: restore the captured origin hostname in the scripts (and, on selected
    // pages, the inline scripts) that gate on `location.hostname`. A mirror is served
    // from another host, so such a gate reads false and the layer it guards never runs.
    restoreOriginHostname: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scripts: { type: 'array', items: { type: 'string', minLength: 1 } },
        inlinePages: { type: 'array', items: { type: 'string', minLength: 1 } },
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
    // Compile a whole family of requests (one detail endpoint, called once per id)
    // into a single local bundle, and replay each response when the page requests it —
    // so thousands of detail routes work offline without capturing a page each.
    replay: {
      type: 'object',
      additionalProperties: false,
      properties: {
        requests: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['url'],
            properties: {
              id: { type: 'string', minLength: 1 },
              url: { type: 'string', minLength: 1 },
              method: { type: 'string', minLength: 1 },
              keyParams: { type: 'array', items: { type: 'string', minLength: 1 } },
              expectedError: {
                type: 'object', additionalProperties: false, required: ['status', 'jsonFields'],
                properties: {
                  status: { type: 'integer', minimum: 400, maximum: 599 },
                  jsonFields: {
                    type: 'object', minProperties: 1,
                    additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
                  },
                },
              },
              // Client routes that render from this bundle and must therefore stay local
              // instead of being bounced to the live origin (e.g. re:^/game/[\\w-]+$).
              route: { type: 'string', minLength: 1 },
              discover: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  links: { type: 'string', minLength: 1 },
                  catalog: {
                    type: 'object', additionalProperties: false, required: ['url', 'collection', 'field'],
                    properties: {
                      url: { type: 'string', minLength: 1 },
                      collection: { type: 'string', minLength: 1 },
                      field: { type: 'string', minLength: 1 },
                      whenTruthy: { type: 'string', minLength: 1 },
                    },
                  },
                  ids: { type: 'array', items: { type: 'string', minLength: 1 } },
                  urls: { type: 'array', items: { type: 'string', minLength: 1 } },
                },
              },
            },
          },
        },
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

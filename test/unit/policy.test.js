import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideForPage,
  decideForResource,
  isRequiredLocal,
  isStrictOffline,
  policyForResource,
} from '../../src/domain/policy.js';
import { resolveConfig } from '../../src/domain/config/resolve.js';
import { urlInfo } from '../../src/domain/url.js';
import { factsForType } from '../../src/domain/rules/facts.js';

const INPUT = 'https://site.example.com/index.html';
const opts = { inputUrl: INPUT };
const img = urlInfo('https://site.example.com/x.png');

test('decideForPage: documents localize by default', async () => {
  const config = await resolveConfig({}, opts);
  assert.equal(decideForPage(config, 'https://site.example.com/other.html'), 'localize');
});

test('decideForResource: uses the resolved rules', async () => {
  const full = await resolveConfig({ preset: 'full' }, opts);
  const minimal = await resolveConfig({ preset: 'minimal' }, opts);
  assert.equal(decideForResource(full, 'image', img), 'localize');
  assert.equal(decideForResource(minimal, 'image', img), 'remote');
});

test('policyForResource: maps effects to coarse actions', async () => {
  const minimal = await resolveConfig({ preset: 'minimal' }, opts);
  assert.equal(policyForResource(minimal, 'image', img), 'remote');
  assert.equal(policyForResource(minimal, 'script', urlInfo('https://site.example.com/a.js')), 'local');
});

test('isStrictOffline: true for full, false once anything is non-local', async () => {
  const full = await resolveConfig({ preset: 'full' }, opts);
  const custom = await resolveConfig({ preset: 'custom' }, opts);
  const minimal = await resolveConfig({ preset: 'minimal' }, opts);
  assert.equal(isStrictOffline(full), true);
  assert.equal(isStrictOffline(custom), true);
  assert.equal(isStrictOffline(minimal), false);
});

test('isRequiredLocal: reflects the local promise for a fact', async () => {
  const minimal = await resolveConfig({ preset: 'minimal' }, opts);
  assert.equal(isRequiredLocal(factsForType('image', img), minimal), false);
  assert.equal(isRequiredLocal(factsForType('document', img), minimal), true);
});

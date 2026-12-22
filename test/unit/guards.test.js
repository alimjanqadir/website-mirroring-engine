import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALWAYS_LOCAL_TYPES, assertCorrectConfig, isRequiredLocal } from '../../src/domain/rules/guards.js';
import { DEFAULT_RULE, PROTECTED_RULES } from '../../src/domain/rules/protected.js';
import { factsForType } from '../../src/domain/rules/facts.js';

const ORIGIN = 'https://site.example.com';

const baseConfig = (over = {}) => ({
  origin: ORIGIN,
  pages: { seeds: [`${ORIGIN}/`] },
  rules: [...PROTECTED_RULES, DEFAULT_RULE],
  replace: [],
  ...over,
});

test('assertCorrectConfig: accepts a safe config', () => {
  assert.doesNotThrow(() => assertCorrectConfig(baseConfig()));
});

test('assertCorrectConfig: S3 — seeds must stay on the input origin', () => {
  assert.throws(
    () => assertCorrectConfig(baseConfig({ pages: { seeds: ['https://other.example.com/'] } })),
    /must stay on the input origin/
  );
});

test('assertCorrectConfig: S1/S2 — protected facts cannot be made non-local', () => {
  assert.throws(
    () =>
      assertCorrectConfig(
        baseConfig({ rules: [...PROTECTED_RULES, { id: 'doc', when: { initiator: 'document' }, then: 'remote' }] })
      ),
    /must stay "local"/
  );
  assert.throws(
    () =>
      assertCorrectConfig(
        baseConfig({ rules: [...PROTECTED_RULES, { id: 'api', when: { type: 'fetch' }, then: 'drop' }] })
      ),
    /must stay "local"/
  );
});

test('assertCorrectConfig: S4 — a replacement targeting itself is rejected', () => {
  const replace = [
    { match: '/a.js', with: { kind: 'url', url: `${ORIGIN}/a.js` }, prefix: false, withAfter: '' },
  ];
  assert.throws(() => assertCorrectConfig(baseConfig({ replace })), /replaces a URL with itself/);
});

test('assertCorrectConfig: S4 — a replacement chain that loops is rejected', () => {
  const replace = [
    { match: '/a.js', with: { kind: 'url', url: `${ORIGIN}/b.js` }, prefix: false, withAfter: '' },
    { match: '/b.js', with: { kind: 'url', url: `${ORIGIN}/a.js` }, prefix: false, withAfter: '' },
  ];
  assert.throws(() => assertCorrectConfig(baseConfig({ replace })), /cycle/);
});

test('ALWAYS_LOCAL_TYPES: documents, fetch and xhr', () => {
  assert.deepEqual([...ALWAYS_LOCAL_TYPES], ['document', 'fetch', 'xhr']);
});

test('isRequiredLocal: true when the config promises local, false otherwise', () => {
  const local = baseConfig();
  assert.equal(isRequiredLocal(factsForType('image', null), local), true);

  const remoteImages = baseConfig({
    rules: [...PROTECTED_RULES, { id: 'images', when: { type: 'image' }, then: 'remote' }, DEFAULT_RULE],
  });
  assert.equal(isRequiredLocal(factsForType('image', null), remoteImages), false);
  assert.equal(isRequiredLocal(factsForType('script', null), remoteImages), true);
});

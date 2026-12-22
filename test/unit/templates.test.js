import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEMPLATE_NAMES, defineTemplate, getTemplate } from '../../src/domain/config/templates/index.js';
import { configSchemaErrors } from '../../src/domain/config/schema.js';

test('TEMPLATE_NAMES: the three shipped templates', () => {
  assert.deepEqual([...TEMPLATE_NAMES], ['full', 'minimal', 'balanced']);
});

test('getTemplate: full declares no rules (identity)', () => {
  const full = getTemplate('full');
  assert.equal(full.id, 'full');
  assert.deepEqual([...full.rules], []);
  assert.equal(full.extends, undefined);
});

test('getTemplate: minimal extends full and marks images/media remote', () => {
  const minimal = getTemplate('minimal');
  assert.equal(minimal.extends, 'full');
  assert.deepEqual(minimal.rules.map((r) => [r.when.type, r.then]), [
    ['media', 'remote'],
    ['image', 'remote'],
  ]);
});

test('getTemplate: balanced keeps media remote, images local', () => {
  const balanced = getTemplate('balanced');
  assert.equal(balanced.extends, 'full');
  assert.deepEqual(balanced.rules.map((r) => [r.when.type, r.then]), [['media', 'remote']]);
});

test('getTemplate: unknown names return null', () => {
  assert.equal(getTemplate('nope'), null);
  assert.equal(getTemplate('toString'), null);
});

test('defineTemplate: validates the shape and freezes the result', () => {
  const tpl = defineTemplate({ id: 'custom', extends: 'full', rules: [{ when: { type: 'font' }, then: 'remote' }] });
  assert.equal(tpl.id, 'custom');
  assert.equal(Object.isFrozen(tpl), true);
  assert.equal(Object.isFrozen(tpl.rules), true);
  assert.throws(() => defineTemplate({}), /id must be a non-empty string/);
});

test('configSchemaErrors: valid documents produce no errors', () => {
  assert.deepEqual(configSchemaErrors({ template: 'full' }), []);
  assert.deepEqual(configSchemaErrors({ preset: 'minimal' }), []);
  assert.deepEqual(
    configSchemaErrors({ rules: [{ id: 'x', when: { type: 'image' }, then: 'remote' }] }),
    []
  );
});

test('configSchemaErrors: unknown keys and bad rule shapes are reported', () => {
  assert.ok(configSchemaErrors({ nope: true }).length > 0);
  assert.ok(configSchemaErrors({ rules: [{ when: { bogus: 'x' }, then: 'remote' }] }).length > 0);
  assert.ok(configSchemaErrors({ rules: [{ when: { type: 'image' }, then: 'not-an-effect' }] }).length > 0);
});

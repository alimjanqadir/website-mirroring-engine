import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EFFECTS,
  PAGE_EFFECTS,
  RESOURCE_EFFECTS,
  effectToAction,
  isEffect,
  validateEffect,
} from '../../src/domain/rules/effects.js';

test('EFFECTS: exactly the six documented effects, in order', () => {
  assert.deepEqual([...EFFECTS], ['localize', 'remote', 'drop', 'skip', 'passthrough', 'replace']);
});

test('isEffect: recognises effect names only', () => {
  for (const effect of EFFECTS) assert.equal(isEffect(effect), true);
  assert.equal(isEffect('local'), false);
  assert.equal(isEffect(undefined), false);
});

test('validateEffect: accepts an effect string', () => {
  assert.equal(validateEffect('remote'), 'remote');
});

test('validateEffect: accepts a replace object', () => {
  assert.equal(validateEffect({ match: '/a.js', with: '/b.js' }), 'replace');
});

test('validateEffect: rejects anything else with the rule location', () => {
  assert.throws(() => validateEffect('local', 'rules[0]'), /rules\[0\]\.then must be one of/);
  assert.throws(() => validateEffect({ match: '/a.js' }), /replace object/);
});

test('effectToAction: localize/remote map to actions, the rest pass through', () => {
  assert.equal(effectToAction('localize'), 'local');
  assert.equal(effectToAction('remote'), 'remote');
  assert.equal(effectToAction('drop'), 'drop');
  assert.equal(effectToAction('skip'), 'skip');
  assert.equal(effectToAction('passthrough'), 'passthrough');
});

test('PAGE_EFFECTS / RESOURCE_EFFECTS: skip is page-only', () => {
  assert.deepEqual([...PAGE_EFFECTS], ['localize', 'skip']);
  assert.ok(RESOURCE_EFFECTS.includes('passthrough'));
  assert.ok(!RESOURCE_EFFECTS.includes('skip'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FACT_FIELDS, matchCondition, validateCondition } from '../../src/domain/rules/match.js';
import { factsForType, factsFromUrl } from '../../src/domain/rules/facts.js';

const facts = (u, extra) => factsFromUrl(u, undefined, extra);

test('matchCondition: an empty condition matches anything', () => {
  assert.equal(matchCondition({}, facts('https://x.com/a.js')), true);
  assert.equal(matchCondition(undefined, facts('https://x.com/a.js')), true);
});

test('matchCondition: all present fields must match (AND)', () => {
  assert.equal(matchCondition({ type: 'script', extension: 'js' }, facts('https://x.com/a.js')), true);
  assert.equal(matchCondition({ type: 'script', extension: 'css' }, facts('https://x.com/a.js')), false);
});

test('matchCondition: an array value is an OR', () => {
  assert.equal(matchCondition({ extension: ['css', 'js'] }, facts('https://x.com/a.js')), true);
  assert.equal(matchCondition({ extension: ['css', 'png'] }, facts('https://x.com/a.js')), false);
});

test('matchCondition: the special `match` field tests the URL pattern', () => {
  assert.equal(matchCondition({ match: '**/*.js' }, facts('https://x.com/a/b/app.js')), true);
  assert.equal(matchCondition({ match: '**/*.css' }, facts('https://x.com/a/b/app.js')), false);
  assert.equal(matchCondition({ match: '**/*.js' }, factsForType('script', null)), false);
});

test('matchCondition: numbers and booleans compare strictly', () => {
  assert.equal(matchCondition({ status: 200 }, facts('https://x.com/a.js', { status: 200 })), true);
  assert.equal(matchCondition({ status: 404 }, facts('https://x.com/a.js', { status: 200 })), false);
  assert.equal(matchCondition({ sameOrigin: true }, facts('https://x.com/a.js', { sameOrigin: true })), true);
});

test('matchCondition: a missing fact never matches', () => {
  assert.equal(matchCondition({ status: 200 }, facts('https://x.com/a.js')), false);
});

test('FACT_FIELDS / validateCondition: unknown fields are rejected', () => {
  assert.ok(FACT_FIELDS.includes('contentType'));
  assert.doesNotThrow(() => validateCondition({ type: 'image', extension: ['png', 'webp'] }));
  assert.throws(() => validateCondition({ nope: 'x' }, 'rules[0]'), /rules\[0\]\.when\.nope is not a known fact/);
});

test('validateCondition: an empty array is rejected', () => {
  assert.throws(() => validateCondition({ type: [] }), /must not be an empty array/);
});

test('validateCondition: a non-object condition is rejected', () => {
  assert.throws(() => validateCondition('nope'), /\.when must be an object/);
});

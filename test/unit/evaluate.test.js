import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideEffect, evaluateRules } from '../../src/domain/rules/evaluate.js';
import { factsFromUrl } from '../../src/domain/rules/facts.js';

const RULES = [
  { id: 'protected', when: { initiator: 'document' }, then: 'localize' },
  { id: 'images', when: { type: 'image' }, then: 'remote' },
  { id: 'gif', when: { extension: 'gif' }, then: 'drop' },
  { id: 'default', when: {}, then: 'localize' },
];

test('evaluateRules: returns the first matching rule', () => {
  const facts = factsFromUrl('https://x.com/a.png', undefined, { type: 'image' });
  assert.equal(evaluateRules(RULES, facts).id, 'images');
});

test('evaluateRules: first-match-wins honours order', () => {
  // A .gif classified as an image still hits `images` (earlier) before `gif`.
  const facts = factsFromUrl('https://x.com/a.gif', undefined, { type: 'image' });
  assert.equal(evaluateRules(RULES, facts).id, 'images');
});

test('evaluateRules: falls through to the catch-all', () => {
  const facts = factsFromUrl('https://x.com/a.css', undefined, { type: 'stylesheet' });
  assert.equal(evaluateRules(RULES, facts).id, 'default');
});

test('evaluateRules: returns null for an empty rule list', () => {
  assert.equal(evaluateRules([], factsFromUrl('https://x.com/a.js')), null);
});

test('decideEffect: returns the matched effect', () => {
  const facts = factsFromUrl('https://x.com/a.png', undefined, { type: 'image' });
  assert.equal(decideEffect(RULES, facts), 'remote');
});

test('decideEffect: returns the fallback when nothing matches', () => {
  assert.equal(decideEffect([], factsFromUrl('https://x.com/a.js'), 'passthrough'), 'passthrough');
  assert.equal(decideEffect([], factsFromUrl('https://x.com/a.js')), 'localize');
});

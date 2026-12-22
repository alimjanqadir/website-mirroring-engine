import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RULE, PROTECTED_PREFIX, PROTECTED_RULES, isProtectedRule } from '../../src/domain/rules/protected.js';
import { evaluateRules } from '../../src/domain/rules/evaluate.js';
import { factsFromUrl } from '../../src/domain/rules/facts.js';

test('PROTECTED_RULES: documents and fetch/xhr always localize', () => {
  assert.deepEqual(
    PROTECTED_RULES.map((rule) => rule.id),
    ['@sys/document-local', '@sys/xhr-local']
  );
  for (const rule of PROTECTED_RULES) assert.equal(rule.then, 'localize');
});

test('DEFAULT_RULE: localizes everything not already matched', () => {
  assert.equal(DEFAULT_RULE.then, 'localize');
  assert.deepEqual(DEFAULT_RULE.when, {});
});

test('isProtectedRule: only @sys/* ids qualify', () => {
  assert.equal(isProtectedRule(PROTECTED_RULES[0]), true);
  assert.equal(isProtectedRule({ id: 'user-rule' }), false);
  assert.equal(isProtectedRule({}), false);
  assert.equal(isProtectedRule(null), false);
  assert.equal(PROTECTED_PREFIX, '@sys/');
});

test('protected rules win under first-match-wins', () => {
  const override = { id: 'evil', when: { initiator: 'document' }, then: 'remote' };
  // ...even when a later user rule tries to make a document remote.
  const rules = [...PROTECTED_RULES, override, DEFAULT_RULE];
  const facts = factsFromUrl('https://x.com/', undefined, { initiator: 'document', type: 'document' });
  assert.equal(evaluateRules(rules, facts).id, '@sys/document-local');
});

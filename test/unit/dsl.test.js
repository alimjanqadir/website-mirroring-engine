import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineTemplate, drop, localize, passthrough, remote, replace, skip, when } from '../../src/domain/rules/dsl.js';

// The DSL builds the canonical serializable data form (spec §7.2, D11). These
// tests pin the contract: the DSL output must be byte-identical to the data form.

test('DSL: effect builders return the canonical effect strings', () => {
  assert.equal(localize(), 'localize');
  assert.equal(remote(), 'remote');
  assert.equal(drop(), 'drop');
  assert.equal(skip(), 'skip');
  assert.equal(passthrough(), 'passthrough');
});

test('DSL: replace() builds the { match, with } effect', () => {
  const effect = replace({ match: 'https://site.example.com/vendor/x.js', with: 'https://cdn.example.com/x.js' });
  assert.deepEqual(effect, { match: 'https://site.example.com/vendor/x.js', with: 'https://cdn.example.com/x.js' });
  assert.throws(() => replace({ match: 'x' }), /with is required/);
  assert.throws(() => replace({ with: 'https://cdn/x.js' }), /match must be a non-empty string/);
});

test('DSL: when().then() is byte-identical to the data form', () => {
  const dsl = when({ type: 'image' }).then(remote());
  const data = { when: { type: 'image' }, then: 'remote' };
  assert.deepEqual(dsl, data);
  assert.equal(JSON.stringify(dsl), JSON.stringify(data));
});

test('DSL: the spec example rule list serializes identically to the data form', () => {
  const rules = [
    when({ type: 'media' }).then(remote()),
    when({ pathname: 're:^/api/' }).then(localize()),
    when({ host: ['www.google-analytics.com'] }).then(drop()),
  ];
  const data = [
    { when: { type: 'media' }, then: 'remote' },
    { when: { pathname: 're:^/api/' }, then: 'localize' },
    { when: { host: ['www.google-analytics.com'] }, then: 'drop' },
  ];
  assert.equal(JSON.stringify(rules), JSON.stringify(data));
});

test('DSL: defineTemplate produces the shipped-template shape', () => {
  const tpl = defineTemplate({
    id: 'balanced',
    extends: 'full',
    rules: [when({ type: 'media' }).then(remote())],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(tpl)), {
    id: 'balanced',
    extends: 'full',
    rules: [{ when: { type: 'media' }, then: 'remote' }],
  });
  assert.throws(() => defineTemplate({}), /id must be a non-empty string/);
  assert.throws(() => when('nope'), /fact-condition object/);
});

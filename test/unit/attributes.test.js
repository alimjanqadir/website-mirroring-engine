import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXTRACT_ATTRIBUTES, REWRITE_ATTRIBUTES, URL_ATTRIBUTES } from '../../src/domain/attributes.js';

test('URL_ATTRIBUTES: every entry is well formed', () => {
  for (const entry of URL_ATTRIBUTES) {
    assert.equal(typeof entry.selector, 'string');
    assert.equal(typeof entry.attr, 'string');
    assert.ok(['asset', 'srcset', 'frame'].includes(entry.kind));
  }
});

test('REWRITE_ATTRIBUTES: rewrites form actions', () => {
  assert.ok(REWRITE_ATTRIBUTES.some((e) => e.selector === 'form[action]'));
});

test('EXTRACT_ATTRIBUTES: never follows form actions', () => {
  assert.ok(!EXTRACT_ATTRIBUTES.some((e) => e.selector === 'form[action]'));
});

test('EXTRACT_ATTRIBUTES: still covers srcset families and frames', () => {
  const selectors = EXTRACT_ATTRIBUTES.map((e) => e.selector);
  assert.ok(selectors.includes('img[srcset]'));
  assert.ok(selectors.includes('iframe[src]'));
  assert.ok(selectors.includes('script[src]'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeUrlPath, sanitizeUrlSegment, sha1 } from '../../src/util.js';

test('sanitizeUrlSegment: keeps already-safe segments unchanged', () => {
  assert.equal(sanitizeUrlSegment('logo.png'), 'logo.png');
  assert.equal(sanitizeUrlSegment('a-b_c~d'), 'a-b_c~d');
});

test('sanitizeUrlSegment: replaces unsafe characters and appends a stable hash', () => {
  const expected = `a_b.png_${sha1('a b.png').slice(0, 8)}`;
  assert.equal(sanitizeUrlSegment('a b.png'), expected);
});

test('sanitizeUrlSegment: guards against traversal segments', () => {
  assert.equal(sanitizeUrlSegment('..'), `__${sha1('..').slice(0, 8)}`);
  assert.equal(sanitizeUrlSegment('.'), `__${sha1('.').slice(0, 8)}`);
});

test('sanitizeUrlSegment: decodes percent-encoding before sanitizing', () => {
  assert.equal(sanitizeUrlSegment('caf%C3%A9.txt'), `caf_.txt_${sha1('caf%C3%A9.txt').slice(0, 8)}`);
});

test('sanitizeUrlPath: maps each segment independently', () => {
  assert.equal(sanitizeUrlPath('/a/b/c.png'), 'a/b/c.png');
  assert.equal(sanitizeUrlPath('/'), '');
  assert.equal(sanitizeUrlPath(''), '');
});

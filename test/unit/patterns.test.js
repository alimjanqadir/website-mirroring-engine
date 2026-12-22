import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchUrlPattern, urlInfo, validatePattern } from '../../src/util.js';

const info = (u) => urlInfo(u);

test('matchUrlPattern: matches globs against path and query', () => {
  assert.equal(matchUrlPattern('**/*.js', info('https://x.com/a/b/app.js')), true);
  assert.equal(matchUrlPattern('**/*.css', info('https://x.com/a/b/app.js')), false);
  assert.equal(matchUrlPattern('/api/**', info('https://x.com/api/v1/items?x=1')), true);
});

test('matchUrlPattern: full-URL patterns match the absolute href', () => {
  assert.equal(matchUrlPattern('https://cdn.example.com/**/*.js', info('https://cdn.example.com/lib/a.js')), true);
  assert.equal(matchUrlPattern('https://other.example.com/**', info('https://cdn.example.com/lib/a.js')), false);
});

test('matchUrlPattern: re: prefix uses a regular expression', () => {
  assert.equal(matchUrlPattern('re:^https://cdn\\.', info('https://cdn.example.com/a.js')), true);
  assert.equal(matchUrlPattern('re:^https://cdn\\.', info('https://app.example.com/a.js')), false);
});

test('matchUrlPattern: returns false for missing arguments', () => {
  assert.equal(matchUrlPattern('**/*', null), false);
  assert.equal(matchUrlPattern('', info('https://x.com/a')), false);
});

test('validatePattern: accepts valid globs and regexes', () => {
  assert.doesNotThrow(() => validatePattern('**/*.js'));
  assert.doesNotThrow(() => validatePattern('re:^https://x\\.com/'));
});

test('validatePattern: rejects empty and malformed patterns', () => {
  assert.throws(() => validatePattern(''), /non-empty/);
  assert.throws(() => validatePattern('  '), /non-empty/);
  assert.throws(() => validatePattern('re:['), /invalid regex/);
  assert.throws(() => validatePattern(42), /non-empty/);
});

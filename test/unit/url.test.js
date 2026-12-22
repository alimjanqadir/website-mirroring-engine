import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalPageKey, canonicalizeUrl, normalizeBasePath, urlInfo } from '../../src/util.js';

test('canonicalizeUrl: returns null for non-http(s) and invalid inputs', () => {
  assert.equal(canonicalizeUrl(''), null);
  assert.equal(canonicalizeUrl('not a url'), null);
  assert.equal(canonicalizeUrl('data:text/plain,hi'), null);
  assert.equal(canonicalizeUrl('mailto:someone@example.com'), null);
});

test('canonicalizeUrl: lowercases origin, drops hash, sorts query params', () => {
  assert.equal(
    canonicalizeUrl('https://Example.COM/a?b=2&a=1#frag'),
    'https://example.com/a?a=1&b=2'
  );
});

test('canonicalizeUrl: resolves relative references against a base', () => {
  assert.equal(canonicalizeUrl('a/b.js', 'https://cdn.example.com/assets/'), 'https://cdn.example.com/assets/a/b.js');
  assert.equal(canonicalizeUrl('/a', 'https://cdn.example.com/dir/'), 'https://cdn.example.com/a');
});

test('canonicalizeUrl: keeps duplicate keys and encodes them deterministically', () => {
  assert.equal(canonicalizeUrl('https://x.com/p?a=2&a=1'), 'https://x.com/p?a=1&a=2');
});

test('canonicalPageKey: trims a single trailing slash except at the root', () => {
  assert.equal(canonicalPageKey('https://x.com/a/'), 'https://x.com/a');
  assert.equal(canonicalPageKey('https://x.com/'), 'https://x.com/');
  assert.equal(canonicalPageKey('https://x.com/a//'), 'https://x.com/a');
});

test('urlInfo: exposes url breakdown with hash stripped', () => {
  const info = urlInfo('https://x.com/a/b?q=1#h');
  assert.ok(info);
  assert.equal(info.origin, 'https://x.com');
  assert.equal(info.canonical, 'https://x.com/a/b?q=1');
  assert.equal(info.href, 'https://x.com/a/b?q=1');
  assert.equal(info.pathname, '/a/b');
  assert.equal(info.pathWithQuery, '/a/b?q=1');
  assert.equal(info.search, '?q=1');
});

test('urlInfo: returns null for non-http(s) inputs', () => {
  assert.equal(urlInfo('ftp://x.com/a'), null);
  assert.equal(urlInfo('nonsense'), null);
});

test('normalizeBasePath: ensures leading and trailing slash and collapses repeats', () => {
  assert.equal(normalizeBasePath('sub'), '/sub/');
  assert.equal(normalizeBasePath('/sub'), '/sub/');
  assert.equal(normalizeBasePath('/sub/'), '/sub/');
  assert.equal(normalizeBasePath('//a//b//'), '/a/b/');
  assert.equal(normalizeBasePath(''), '/');
  assert.equal(normalizeBasePath('/'), '/');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factsForType, factsFromUrl } from '../../src/domain/rules/facts.js';
import { urlInfo } from '../../src/domain/url.js';

test('factsFromUrl: builds the documented fact fields', () => {
  const facts = factsFromUrl('https://x.com/a/b/app.js?z=1&a=2');
  assert.equal(facts.url, 'https://x.com/a/b/app.js?a=2&z=1');
  assert.equal(facts.pathname, '/a/b/app.js');
  assert.equal(facts.pathWithQuery, '/a/b/app.js?a=2&z=1');
  assert.equal(facts.host, 'x.com');
  assert.equal(facts.origin, 'https://x.com');
  assert.equal(facts.extension, 'js');
  assert.equal(facts.type, 'script');
  assert.equal(facts.initiator, '');
  assert.equal(facts.method, 'GET');
  assert.ok(facts.info);
});

test('factsFromUrl: extra request/response fields win over derived ones', () => {
  const facts = factsFromUrl('https://x.com/api/items', undefined, {
    type: 'fetch',
    initiator: 'fetch',
    contentType: 'application/json; charset=utf-8',
    status: 200,
    size: 12,
    depth: 1,
    method: 'post',
    sameOrigin: true,
  });
  assert.equal(facts.type, 'fetch');
  assert.equal(facts.initiator, 'fetch');
  assert.equal(facts.contentType, 'application/json');
  assert.equal(facts.status, 200);
  assert.equal(facts.size, 12);
  assert.equal(facts.depth, 1);
  assert.equal(facts.method, 'POST');
  assert.equal(facts.sameOrigin, true);
});

test('factsFromUrl: resolves a relative reference against a base', () => {
  const facts = factsFromUrl('/a/app.js', 'https://x.com/dir/page.html');
  assert.equal(facts.url, 'https://x.com/a/app.js');
});

test('factsFromUrl: returns null for non-http(s) input', () => {
  assert.equal(factsFromUrl('data:text/plain,hi'), null);
  assert.equal(factsFromUrl('nonsense'), null);
});

test('factsForType: sets initiator to the type when none is given', () => {
  const info = urlInfo('https://x.com/x.png');
  const facts = factsForType('image', info);
  assert.equal(facts.type, 'image');
  assert.equal(facts.initiator, 'image');
  assert.equal(facts.extension, 'png');
  assert.equal(facts.url, 'https://x.com/x.png');
});

test('factsForType: tolerates a missing urlInfo', () => {
  const facts = factsForType('image', null);
  assert.equal(facts.type, 'image');
  assert.equal(facts.url, '');
  assert.equal(facts.info, null);
});

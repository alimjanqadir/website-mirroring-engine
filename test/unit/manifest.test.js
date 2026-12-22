import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleManifest, runtimeVersion } from '../../src/domain/manifest.js';

const base = {
  engineName: 'website-mirroring-engine',
  engineVersion: '0.1.0',
  builtAt: '2026-01-01T00:00:00.000Z',
  inputUrl: 'https://site.example.com/',
  origin: 'https://site.example.com',
  basePath: '/',
  preset: 'full',
  ruleName: '',
  serializedRules: {},
  redirects: [],
  apiEndpoints: [],
  warnings: [],
  capturedBytes: 0,
  requestsSeen: 0,
};

test('assembleManifest: sorts rows and computes stats', () => {
  const manifest = assembleManifest({
    ...base,
    pages: [
      { url: 'https://site.example.com/b', localPath: 'b/index.html', status: 200, writtenSize: 10 },
      { url: 'https://site.example.com/a', localPath: 'a/index.html', status: 200, writtenSize: 20 },
    ],
    resources: [
      { canonical: 'https://site.example.com/z.js', localPath: 'z.js', type: 'script', status: 200, contentType: 'application/javascript', writtenSize: 5 },
    ],
    xhr: [],
  });
  assert.deepEqual(manifest.pages.map((p) => p.url), [
    'https://site.example.com/a',
    'https://site.example.com/b',
  ]);
  assert.equal(manifest.stats.pages, 2);
  assert.equal(manifest.stats.resources, 1);
  assert.equal(manifest.stats.writtenBytes, 35);
});

test('assembleManifest: xhr rows are keyed and sorted', () => {
  const manifest = assembleManifest({
    ...base,
    pages: [],
    resources: [],
    xhr: [
      { method: 'POST', canonical: 'https://site.example.com/api/z', localPath: 'z.json', resourceType: 'fetch', status: 200, contentType: 'application/json', writtenSize: 1 },
      { method: 'GET', canonical: 'https://site.example.com/api/a', localPath: 'a.json', resourceType: 'fetch', status: 200, contentType: 'application/json', writtenSize: 1 },
    ],
  });
  assert.deepEqual(manifest.xhr.map((r) => r.key), [
    'GET https://site.example.com/api/a',
    'POST https://site.example.com/api/z',
  ]);
});

test('assembleManifest: records non-local decisions sorted and counted', () => {
  const manifest = assembleManifest({
    ...base,
    pages: [],
    resources: [],
    xhr: [],
    decisions: [
      { url: 'https://cdn.example.com/b.js', type: 'script', effect: 'remote' },
      { url: 'https://example.com/a.js', type: 'script', effect: 'remote' },
      { url: 'https://cdn.example.com/a.js', type: 'font', effect: 'passthrough' },
    ],
  });
  assert.deepEqual(manifest.decisions, [
    { url: 'https://cdn.example.com/a.js', type: 'font', effect: 'passthrough' },
    { url: 'https://cdn.example.com/b.js', type: 'script', effect: 'remote' },
    { url: 'https://example.com/a.js', type: 'script', effect: 'remote' },
  ]);
  assert.equal(manifest.stats.decisions, 3);
});

test('runtimeVersion: is stable and content-derived', () => {
  const parts = [['https://a/b.js', 'b.js', 3]];
  assert.equal(runtimeVersion(parts), runtimeVersion(parts));
  assert.notEqual(runtimeVersion(parts), runtimeVersion([['https://a/c.js', 'c.js', 3]]));
  assert.equal(runtimeVersion(parts).length, 12);
});

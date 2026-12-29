import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { mirrorSite } from '../../src/index.js';
import { findChromiumExecutable } from '../../src/crawler.js';

test('a second Chromium crawl revalidates every local request and refreshes changed replay data', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'sync-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let version = 1;
  let catalogVersion = 1;
  const hits = [];
  const resources = {
    '/': ['text/html', '<script src="/app.js"></script><img src="/cover.png">'],
    '/app.js': ['text/javascript', 'fetch("/catalog.json");'],
    '/catalog.json': ['application/json', '{"items":[{"slug":"first"},{"slug":"second"}]}'],
    '/detail?id=first': ['application/json', '{"value":"unchanged"}'],
    '/detail?id=second': ['application/json', ''],
  };
  const server = createServer((req, res) => {
    if (req.url === '/readme?id=missing') {
      hits.push([req.url, 503]);
      res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end('{"ok":false,"error":"README unavailable"}');
      return;
    }
    const resource = resources[req.url];
    if (!resource) {
      hits.push([req.url, 404]);
      res.writeHead(404).end();
      return;
    }
    const changed = req.url === '/detail?id=second';
    const etag = `"${changed ? version : req.url === '/catalog.json' ? catalogVersion : 1}"`;
    const status = req.headers['if-none-match'] === etag ? 304 : 200;
    hits.push([req.url, status]);
    res.writeHead(status, { etag, 'cache-control': 'no-cache', 'content-type': resource[0] });
    res.end(status === 304 ? undefined : changed ? JSON.stringify({ version }) : resource[1]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const options = {
    url, outDir: path.join(root, 'out'), cacheDir: path.join(root, 'cache'),
    rules: {
      preset: 'minimal', pages: { followLinks: false, scroll: false, skipRemoteMedia: true },
      replay: { requests: [{
        id: 'details', url: '/detail?id={id}',
        discover: { catalog: { url: '/catalog.json', collection: 'items', field: 'slug' } },
      }, {
        id: 'readmes', url: '/readme?id={id}', discover: { ids: ['missing'] },
        expectedError: { status: 503, jsonFields: { ok: false } },
      }] },
    },
  };
  const cold = await mirrorSite(options);
  assert.ok(cold.warnings.some((w) => w.includes('expected HTTP 503') && w.includes('/readme?id=missing')));
  for (const key of Object.keys(resources)) assert.ok(hits.some(([u, s]) => u === key && s === 200), key);
  assert.ok(!hits.some(([u]) => u === '/cover.png'));
  hits.length = 0;
  version++;
  await mirrorSite(options);
  assert.deepEqual(hits.filter(([u]) => u.startsWith('/readme')), [['/readme?id=missing', 503]]);
  for (const key of Object.keys(resources)) {
    const status = key.endsWith('second') ? 200 : 304;
    assert.deepEqual(hits.filter(([u]) => u === key), [[key, status]]);
  }
  const bundle = JSON.parse(await readFile(path.join(options.outDir, '_mirror/replay/0-details.json')));
  assert.deepEqual(JSON.parse(Buffer.from(bundle[`GET ${url}/detail?id=second`].b, 'base64')), { version: 2 });

  const offline = createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    try {
      const bytes = await readFile(path.join(options.outDir, pathname === '/' ? 'index.html' : pathname));
      res.writeHead(200, { 'content-type': pathname === '/' ? 'text/html' :
        pathname.endsWith('.js') ? 'text/javascript' : 'application/json' }).end(bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => offline.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => offline.close(resolve)));
  const browser = await chromium.launch({ executablePath: findChromiumExecutable() });
  try {
    const page = await browser.newPage();
    const local = `http://127.0.0.1:${offline.address().port}`;
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === local ? route.continue() : route.abort());
    await page.goto(local);
    assert.deepEqual(await page.evaluate(() => fetch('/detail?id=second').then((r) => r.json())), { version: 2 });
    assert.deepEqual(await page.evaluate(async () => {
      const res = await fetch('/readme?id=missing');
      return [res.status, await res.json()];
    }), [503, { ok: false, error: 'README unavailable' }]);
  } finally {
    await browser.close();
  }

  catalogVersion++;
  resources['/catalog.json'][1] = '{"items":[{"slug":"second"},{"slug":"new"}]}';
  resources['/detail?id=new'] = ['application/json', '{"new":true}'];
  hits.length = 0;
  const manifest = await mirrorSite(options);
  assert.equal(manifest.stats.replayEntries, 3);
  assert.ok(!hits.some(([u]) => u === '/detail?id=first'));
  assert.ok(hits.some(([u, status]) => u === '/detail?id=new' && status === 200));
  const updated = JSON.parse(await readFile(path.join(options.outDir, manifest.replay[0].file)));
  assert.deepEqual(Object.keys(updated).sort(), [`GET ${url}/detail?id=new`, `GET ${url}/detail?id=second`]);
});

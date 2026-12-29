import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createResponseCache } from '../../src/adapters/response-cache.js';

async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'response-cache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = 'https://example.test/data';
  const fetch = (load, headers = {}, method = 'GET') => createResponseCache(dir).fetch(url, method, headers, load);
  const response = (headers = {}, body = 'hello') => ({ url, status: 200, headers, body: Buffer.from(body) });
  return { dir, fetch, response };
}

test('fresh entries skip the network; header variants stay isolated', async (t) => {
  const { fetch, response } = await setup(t);
  const payload = response({ 'cache-control': 'max-age=60', vary: 'accept' });
  await fetch(() => payload, { accept: 'text/plain' });
  assert.equal((await fetch(assert.fail, { accept: 'text/plain' })).body.toString(), 'hello');
  assert.equal((await fetch(() => response({}, 'new'), { accept: 'text/html' })).body.toString(), 'new');
});

test('stale Last-Modified entries revalidate; private changes evict them', async (t) => {
  const { fetch, response } = await setup(t);
  const date = new Date().toUTCString();
  await fetch(() => response({ 'last-modified': date, 'cache-control': 'no-cache' }));
  const validated = await fetch((headers) => {
    assert.deepEqual(headers, { 'if-modified-since': date });
    return { ...response(), status: 304 };
  });
  assert.equal(validated.status, 200);
  assert.equal(validated.body.toString(), 'hello');
  await fetch(() => response({ 'cache-control': 'private' }));
  await fetch((headers) => { assert.deepEqual(headers, {}); return response(); });
});

test('credentials, non-GET, no-store and validatorless stale responses never supply cached bytes', async (t) => {
  const { fetch, response } = await setup(t);
  for (const [headers, method, control] of [
    [{ cookie: 'a=b' }, 'GET', 'max-age=60'], [{ authorization: 'Bearer x' }, 'GET', 'max-age=60'],
    [{}, 'POST', 'max-age=60'], [{}, 'GET', 'no-store'], [{}, 'GET', 'max-age=0'],
  ]) {
    for (let i = 0; i < 2; i++) {
      const result = await fetch((conditions) => {
        assert.deepEqual(conditions, {});
        return response({ 'cache-control': control }, String(i));
      }, headers, method);
      assert.equal(result.body.toString(), String(i));
    }
  }
});

test('corrupt entries are refetched, never used to handle 304', async (t) => {
  const { dir, fetch, response } = await setup(t);
  await fetch(() => response({ etag: '"v1"' }));
  const folder = path.join(dir, 'v1', (await readdir(path.join(dir, 'v1')))[0]);
  await writeFile(path.join(folder, (await readdir(folder))[0]), '{invalid');
  await fetch((headers) => { assert.deepEqual(headers, {}); return response(); });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildRuntimeScript } from '../../src/domain/runtime/generate.js';
import { canonicalPageKey, canonicalizeUrl, encodePairs } from '../../src/domain/url.js';
import { replayRequestKey } from '../../src/domain/replay.js';

/**
 * S8 — the browser runtime must compute exactly the same canonical keys as the build.
 *
 * `generate.js` guarantees this by embedding the *source* of the domain URL functions
 * verbatim rather than re-implementing them. These tests extract that embedded source
 * from a generated runtime script, evaluate it in isolation, and assert it agrees with
 * the build's domain functions over a corpus — so any drift between the two breaks the build.
 */

const SCRIPT = buildRuntimeScript({
  origin: 'https://example.com',
  basePath: '/',
  resources: {},
  pages: {},
  xhr: {},
});

function extractRuntimeUrlFunctions() {
  const start = SCRIPT.indexOf('var encodePairs =');
  const end = SCRIPT.indexOf('function stripBase');
  assert.ok(start >= 0 && end > start, 'generated runtime must embed the shared URL functions');
  const source = SCRIPT.slice(start, end);
  return vm.runInNewContext(
    `${source}\n;({ encodePairs: encodePairs, canonicalizeUrl: canonicalizeUrl, canonicalPageKey: canonicalPageKey, replayRequestKey: replayRequestKey });`,
    { URL, URLSearchParams }
  );
}

test('S8: the runtime embeds the domain URL functions verbatim', () => {
  for (const fn of [encodePairs, canonicalizeUrl, canonicalPageKey, replayRequestKey]) {
    const source = String(fn).replace(/^export\s+/, '');
    assert.ok(SCRIPT.includes(source), `${fn.name} source must be embedded verbatim`);
  }
});

test('S8: runtime keys equal build keys for a canonicalization corpus', () => {
  const rt = extractRuntimeUrlFunctions();
  const cases = [
    ['https://Example.COM/a?b=2&a=1#frag', undefined],
    ['https://example.com/a/', undefined],
    ['https://example.com/', undefined],
    ['https://example.com/a//', undefined],
    ['https://cdn.example.com/assets/x.js?v=1', undefined],
    ['https://example.com/p?a=2&a=1', undefined],
    ['http://example.com:8080/x?z=1', undefined],
    ['https://example.com/a%2Fb?q=%20x', undefined],
    ['https://example.com/search?q=caf%C3%A9', undefined],
    ['https://example.com/a?b=1&b=2&a=3', undefined],
    ['a/b.js', 'https://cdn.example.com/assets/'],
    ['/a', 'https://cdn.example.com/dir/'],
    ['node?x=1', 'https://example.com/dir/page'],
  ];
  for (const [raw, base] of cases) {
    assert.equal(rt.canonicalizeUrl(raw, base), canonicalizeUrl(raw, base), `canonicalizeUrl(${raw})`);
    assert.equal(rt.canonicalPageKey(raw, base), canonicalPageKey(raw, base), `canonicalPageKey(${raw})`);
  }

  for (const search of ['', '?b=2&a=1', '?a=2&a=1', '?q=%20x']) {
    assert.equal(rt.encodePairs(search), encodePairs(search), `encodePairs(${search})`);
  }

  const replayCases = [
    ['GET', 'https://example.com/api/pc.php?a=app&id=PPSA95454', ['a', 'id']],
    ['GET', 'https://example.com/api/pc.php?a=app&id=PPSA95454&v=9f3', ['a', 'id']],
    ['GET', 'https://example.com/api/pc.php?id=7&a=app', ['a', 'id']],
    ['GET', 'https://example.com/data.json', null],
    ['POST', 'https://example.com/api/x', []],
  ];
  for (const [method, url, params] of replayCases) {
    assert.equal(
      rt.replayRequestKey(method, url, params),
      replayRequestKey(method, url, params),
      `replayRequestKey(${method} ${url})`
    );
  }
});

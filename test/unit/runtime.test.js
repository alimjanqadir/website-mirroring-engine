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

/**
 * Evaluate a generated runtime in a minimal fake browser and return its `__MIRROR__` API, so
 * `resolveResource` can be exercised without a real DOM.
 */
function makeMirror(data, { href, origin, pathname, fetch: fetchImpl, Response: ResponseCtor } = {}) {
  const script = buildRuntimeScript(data);
  const win = { history: { pushState() {}, replaceState() {} }, addEventListener() {} };
  if (fetchImpl) win.fetch = fetchImpl;
  const doc = {
    currentScript: { src: `${origin || 'https://mirror.test'}/_mirror/runtime.js` },
    readyState: 'complete',
    baseURI: href,
    documentElement: {},
    addEventListener() {},
  };
  win.document = doc;
  const sandbox = {
    window: win,
    document: doc,
    location: { href, origin, pathname: pathname || '/', search: '', hash: '' },
    navigator: {},
    setTimeout,
    URL,
    URLSearchParams,
  };
  if (ResponseCtor) sandbox.Response = ResponseCtor;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(script, sandbox);
  return { mirror: win.__MIRROR__, win };
}

test('resolveResource leaves build-rewritten local asset refs untouched', () => {
  // Build-rewritten hrefs drop the version query (the file on disk has no query), while the
  // resource table is keyed by the original URL *with* the query. A naive re-resolve misses the
  // table and falls back to the live origin, which is exactly what broke the offline CSS/JS.
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/website-mirroring-engine/',
    strictOffline: false,
    resources: {
      'https://recomplauncher.com/assets/site.css?v=273': 'assets/site.css',
      'https://recomplauncher.com/assets/site.js?v=511': 'assets/site.js',
      'https://recomplauncher.com/assets/mark.svg': 'assets/mark.svg',
    },
    pages: {},
    xhr: {},
  };
  const { mirror: rt } = makeMirror(data, {
    href: 'https://alimjanqadir.github.io/website-mirroring-engine/',
    origin: 'https://alimjanqadir.github.io',
    pathname: '/website-mirroring-engine/',
  });

  // Already-local refs (under the base mount) must survive re-resolution.
  assert.equal(rt.resolveResource('/website-mirroring-engine/assets/site.css'), '/website-mirroring-engine/assets/site.css');
  assert.equal(rt.resolveResource('/website-mirroring-engine/assets/site.js'), '/website-mirroring-engine/assets/site.js');
  // Root-absolute refs (as emitted by site scripts) are mapped onto the local file.
  assert.equal(rt.resolveResource('/assets/mark.svg'), '/website-mirroring-engine/assets/mark.svg');
  assert.equal(rt.resolveResource('https://recomplauncher.com/assets/mark.svg'), '/website-mirroring-engine/assets/mark.svg');
});

test('resolveResource keeps local refs at a root deployment too', () => {
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/',
    strictOffline: false,
    resources: { 'https://recomplauncher.com/assets/site.css?v=273': 'assets/site.css' },
    pages: {},
    xhr: {},
  };
  const { mirror: rt } = makeMirror(data, {
    href: 'http://localhost:8080/',
    origin: 'http://localhost:8080',
    pathname: '/',
  });
  assert.equal(rt.resolveResource('/assets/site.css'), '/assets/site.css');
});

test('fetch to an already-rewritten local mirror path is served natively (no origin bounce)', async () => {
  // The build rewrites same-family fetch literals to mirror-local paths (e.g.
  // api/account.php?a=me -> /_mirror/assets/<hash>.php). Those URLs already point at real
  // files, so the fetch wrapper must hand them to the native fetch unchanged; re-resolving
  // them against the tables misses and would bounce the request to https://recomplauncher.com.
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/',
    strictOffline: false,
    resources: {
      'https://recomplauncher.com/api/account.php?a=me': '_mirror/assets/5fb.php',
      'https://recomplauncher.com/api/home.php?page=site': 'api/home.php',
    },
    pages: {},
    xhr: {
      'GET https://recomplauncher.com/api/home.php?page=site': {
        p: 'api/home.php',
        ct: 'application/json; charset=utf-8',
        s: 200,
      },
    },
  };
  const calls = [];
  const nativeFetch = (input) => {
    calls.push(typeof input === 'string' ? input : input && input.url);
    return Promise.resolve(new Response('{}', { status: 200 }));
  };
  const { win } = makeMirror(data, {
    href: 'http://localhost:8080/',
    origin: 'http://localhost:8080',
    pathname: '/',
    fetch: nativeFetch,
    Response,
  });

  await win.fetch('/_mirror/assets/5fb.php');
  assert.equal(calls.at(-1), '/_mirror/assets/5fb.php');
  await win.fetch('/api/home.php');
  assert.equal(calls.at(-1), '/api/home.php');

  // A request still keyed by the original URL resolves through the resource table to its file.
  await win.fetch('https://recomplauncher.com/api/account.php?a=me');
  assert.equal(calls.at(-1), 'http://localhost:8080/_mirror/assets/5fb.php');
});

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

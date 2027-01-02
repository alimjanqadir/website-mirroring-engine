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
  const listeners = [];
  const win = {
    history: { pushState() {}, replaceState() {} },
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture: capture === true });
    },
  };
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
  return { mirror: win.__MIRROR__, win, listeners, location: sandbox.location };
}

/**
 * A minimal `<a>` stand-in: the runtime reads `href`/`target` and may write `href` back.
 */
function fakeAnchor(href, target) {
  const attrs = { href };
  if (target) attrs.target = target;
  return {
    target: target || '',
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    hasAttribute: (name) => name in attrs,
    setAttribute: (name, value) => {
      attrs[name] = String(value);
    },
    attr: (name) => attrs[name],
  };
}

function fire(listeners, type, anchor, init = {}) {
  const event = {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: { closest: () => anchor },
    preventDefault() {},
    ...init,
  };
  for (const entry of listeners) {
    if (entry.type === type) entry.fn(event);
  }
  return event;
}

test('resolveResource leaves build-rewritten local asset refs untouched', () => {
  // A build-rewritten ref already points at a real file in the mirror, and any version query it
  // carries is preserved. Re-resolving it against the tables would miss (they key on the origin
  // URL) and fall back to the live origin, which is exactly what broke the offline CSS/JS.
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

  // Already-local refs (under the base mount) must survive re-resolution, keeping any version
  // query the build preserved (the origin's `?v=` cache-buster).
  assert.equal(rt.resolveResource('/website-mirroring-engine/assets/site.css'), '/website-mirroring-engine/assets/site.css');
  assert.equal(rt.resolveResource('/website-mirroring-engine/assets/site.js'), '/website-mirroring-engine/assets/site.js');
  assert.equal(
    rt.resolveResource('/website-mirroring-engine/assets/site.css?v=273'),
    '/website-mirroring-engine/assets/site.css?v=273'
  );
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

test('runtime versions the local files it fetches so a rebuild busts the cache', async () => {
  // The runtime serves same-origin responses from local files with `force-cache`, which never
  // revalidates. The mirror's content tag is appended so a rebuilt mirror fetches a new URL -
  // without it the catalog (and every replayed response) stayed frozen on the first build.
  const data = {
    version: 'abc123',
    origin: 'https://recomplauncher.com',
    basePath: '/',
    strictOffline: false,
    resources: {},
    pages: {},
    xhr: {
      'GET https://recomplauncher.com/pc-catalog-web.json': {
        p: 'pc-catalog-web.json',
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

  await win.fetch('https://recomplauncher.com/pc-catalog-web.json');
  assert.equal(calls.at(-1), 'http://localhost:8080/pc-catalog-web.json?v=abc123');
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

const BASE_DEPLOY = {
  href: 'https://alimjanqadir.github.io/website-mirroring-engine/',
  origin: 'https://alimjanqadir.github.io',
  pathname: '/website-mirroring-engine/',
};

test('a new-tab activation base-prefixes a mirror page link so it stays on the mount', () => {
  // The site builds its links from root-absolute paths (/pc/sdk). Under a project mount such a
  // path resolves against the host root when opened in a new tab, so the mirror never gets a
  // click to rewrite it - the runtime must fix the href on pointer-down instead.
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/website-mirroring-engine/',
    strictOffline: false,
    resources: {},
    pages: { [canonicalPageKey('https://recomplauncher.com/pc/sdk')]: 'pc/sdk/index.html' },
    xhr: {},
  };

  for (const init of [{ button: 1 }, { button: 0, ctrlKey: true }, { button: 2 }]) {
    const { listeners } = makeMirror(data, BASE_DEPLOY);
    const anchor = fakeAnchor('/pc/sdk');
    fire(listeners, 'mousedown', anchor, init);
    assert.equal(anchor.attr('href'), '/website-mirroring-engine/pc/sdk/');
  }
});

test('a _blank link is base-prefixed even on a plain left click', () => {
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/website-mirroring-engine/',
    strictOffline: false,
    resources: {},
    pages: { [canonicalPageKey('https://recomplauncher.com/beta')]: 'beta/index.html' },
    xhr: {},
  };
  const { listeners } = makeMirror(data, BASE_DEPLOY);
  const anchor = fakeAnchor('/beta', '_blank');
  fire(listeners, 'mousedown', anchor, { button: 0 });
  assert.equal(anchor.attr('href'), '/website-mirroring-engine/beta/');
});

test('a replay route new-tab link stays inside the mirror (deep-link shell)', () => {
  // A replay route (e.g. /pc/game/<id>) has no page file; a direct visit is handled by the
  // host's 404.html shell. A new-tab link must point at that mirror-local path, not the live
  // origin and not the un-prefixed root path.
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/website-mirroring-engine/',
    strictOffline: false,
    resources: {},
    pages: {},
    xhr: {},
    replay: { routes: ['^/pc/game/[A-Za-z0-9_-]+$'], families: {} },
  };
  const { listeners } = makeMirror(data, BASE_DEPLOY);
  const anchor = fakeAnchor('/pc/game/abc123');
  fire(listeners, 'mousedown', anchor, { button: 1 });
  assert.equal(anchor.attr('href'), '/website-mirroring-engine/pc/game/abc123');
});

test('a plain same-tab left click is left to the site router (href untouched)', () => {
  // A plain left click is handled client-side by the site's own router; rewriting its href
  // would break that client-side routing, so the runtime must not touch it.
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/website-mirroring-engine/',
    strictOffline: false,
    resources: {},
    pages: { [canonicalPageKey('https://recomplauncher.com/pc/sdk')]: 'pc/sdk/index.html' },
    xhr: {},
  };
  const { listeners } = makeMirror(data, BASE_DEPLOY);
  const anchor = fakeAnchor('/pc/sdk');
  fire(listeners, 'mousedown', anchor, { button: 0 });
  assert.equal(anchor.attr('href'), '/pc/sdk');
});

test('a same-tab click on an unmirrored route is sent to the live origin', () => {
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/website-mirroring-engine/',
    strictOffline: false,
    resources: {},
    pages: {},
    xhr: {},
  };
  const { listeners, location } = makeMirror(data, BASE_DEPLOY);
  const anchor = fakeAnchor('/some/unmirrored');
  let prevented = false;
  fire(listeners, 'click', anchor, {
    button: 0,
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(location.href, 'https://recomplauncher.com/some/unmirrored');
});

test('a link to a foreign origin is never touched', () => {
  const data = {
    origin: 'https://recomplauncher.com',
    basePath: '/website-mirroring-engine/',
    strictOffline: false,
    resources: {},
    pages: {},
    xhr: {},
  };
  const { listeners } = makeMirror(data, BASE_DEPLOY);
  const anchor = fakeAnchor('https://github.com/example/repo');
  fire(listeners, 'mousedown', anchor, { button: 1 });
  assert.equal(anchor.attr('href'), 'https://github.com/example/repo');
});

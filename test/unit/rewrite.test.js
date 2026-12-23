import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractHtmlUrls, extractJsFetchTargets, extractJsUrls, rewriteHtmlText, rewriteJsText } from '../../src/rewrite.js';
import { canonicalPageKey, canonicalizeUrl } from '../../src/util.js';

const ORIGIN = 'https://site.example.com';

function makeCtx({ resources = [], pages = [] } = {}) {
  const resourceIndex = new Map();
  for (const r of resources) {
    for (const key of r.keys || [r.canonical]) resourceIndex.set(key, r);
  }
  const pageMap = new Map();
  for (const p of pages) pageMap.set(canonicalPageKey(p.url), p);
  return {
    origin: ORIGIN,
    basePath: '/',
    rules: { replace: [] },
    resourceIndex,
    pages: pageMap,
    runtimeSrc: '/_mirror/runtime.js',
    strictOffline: false,
  };
}

test('rewriteHtmlText: rewrites a resource reference that moved to a new path', () => {
  const canonical = canonicalizeUrl('https://site.example.com/assets/logo.png');
  const ctx = makeCtx({
    resources: [{ canonical, localPath: '_mirror/assets/abc.png', contentType: 'image/png' }],
  });
  const html = rewriteHtmlText('<img src="logo.png">', 'https://site.example.com/assets/page.html', ctx);
  assert.match(html, /src="\/_mirror\/assets\/abc\.png"/);
});

test('rewriteHtmlText: preserves a relative reference when the layout matches', () => {
  const canonical = canonicalizeUrl('https://site.example.com/images/logo.png');
  const ctx = makeCtx({
    resources: [{ canonical, localPath: 'images/logo.png', contentType: 'image/png' }],
  });
  const html = rewriteHtmlText('<img src="images/logo.png">', 'https://site.example.com/page.html', ctx);
  assert.match(html, /src="images\/logo\.png"/);
});

test('rewriteHtmlText: maps a page link to its local route', () => {
  const ctx = makeCtx({
    pages: [{ url: 'https://site.example.com/about', localPath: 'about/index.html', key: canonicalPageKey('https://site.example.com/about') }],
  });
  const html = rewriteHtmlText('<a href="/about">x</a>', 'https://site.example.com/', ctx);
  assert.match(html, /href="\/about"/);
});

test('rewriteHtmlText: injects the runtime and a fallback icon in page mode', () => {
  const ctx = makeCtx();
  const html = rewriteHtmlText('<html><head></head><body></body></html>', 'https://site.example.com/', ctx);
  assert.match(html, /data-mirror-runtime/);
  assert.match(html, /rel="icon"/);
});

test('extractHtmlUrls: collects and absolutizes asset references', () => {
  const html = '<script src="/app.js"></script><img src="a.png"><source srcset="b.png 1x, c.png 2x">';
  const urls = extractHtmlUrls(html, 'https://site.example.com/dir/page.html');
  assert.ok(urls.includes('https://site.example.com/app.js'));
  assert.ok(urls.includes('https://site.example.com/dir/a.png'));
  assert.ok(urls.includes('https://site.example.com/dir/b.png'));
  assert.ok(urls.includes('https://site.example.com/dir/c.png'));
});

test('extractHtmlUrls: does not follow form actions', () => {
  const urls = extractHtmlUrls('<form action="/submit"></form>', 'https://site.example.com/');
  assert.ok(!urls.includes('https://site.example.com/submit'));
});

test('extractHtmlUrls: the last-parse memo does not leak state across sources', () => {
  const base = 'https://site.example.com/';
  const a = '<img src="a.png">';
  const b = '<img src="b.png">';
  assert.deepEqual(extractHtmlUrls(a, base), ['https://site.example.com/a.png']);
  assert.deepEqual(extractHtmlUrls(b, base), ['https://site.example.com/b.png']);
  // Re-reading `a` after `b` still parses `a` correctly (memo is per-source, not stale).
  assert.deepEqual(extractHtmlUrls(a, base), ['https://site.example.com/a.png']);
});

test('extractJsUrls: the last-parse memo does not leak state across sources', () => {
  const base = 'https://site.example.com/';
  const a = 'const u = "/a.js";';
  const b = 'const u = "/b.js";';
  assert.deepEqual(extractJsUrls(a, base, [base]), ['https://site.example.com/a.js']);
  assert.deepEqual(extractJsUrls(b, base, [base]), ['https://site.example.com/b.js']);
  assert.deepEqual(extractJsUrls(a, base, [base]), ['https://site.example.com/a.js']);
});

test('extractJsFetchTargets: only programmatic fetch/Request targets are collected', () => {
  const base = 'https://site.example.com/sample/cubemap/';
  const js = `
    const imgSrcs = ['../../assets/img/cubemap/posx.jpg', '../../assets/img/cubemap/negx.jpg'];
    await Promise.all(imgSrcs.map(async (src) => {
      const response = await fetch(src);
      return response.blob();
    }));
    await fetch('../../assets/img/cubemap/posz.jpg');
    const a = new Request('/assets/data.bin');
    const b = '<img src="../../assets/img/ignored.png">';
    const c = new Image(); c.src = '../../assets/img/not-fetched.png';
    ['../../assets/img/unused.png'].map((x) => x);
  `;
  const urls = extractJsFetchTargets(js, base, [base]);
  assert.ok(urls.includes('https://site.example.com/assets/img/cubemap/posx.jpg'));
  assert.ok(urls.includes('https://site.example.com/assets/img/cubemap/negx.jpg'));
  assert.ok(urls.includes('https://site.example.com/assets/img/cubemap/posz.jpg'));
  assert.ok(urls.includes('https://site.example.com/assets/data.bin'));
  // A literal that is merely an <img> string or image src is not a fetch target.
  assert.ok(!urls.includes('https://site.example.com/assets/img/ignored.png'));
  assert.ok(!urls.includes('https://site.example.com/assets/img/not-fetched.png'));
  // An array that is never fetched (no `fetch` in the iteration callback) is ignored.
  assert.ok(!urls.includes('https://site.example.com/assets/img/unused.png'));
});

test('rewriteJsText: leaves a query-only string literal untouched', () => {
  const ctx = makeCtx();
  // A bare `'?'`/`'?v='` resolves against the script URL and would otherwise inherit the
  // script's own path and `.js` extension, corrupting it into the script's URL.
  const js = "const u = location.pathname + (q.toString() ? '?v=' + q : '');";
  const out = rewriteJsText(js, 'https://site.example.com/assets/site.js', ctx);
  assert.equal(out, js);
});

test('rewriteJsText: leaves a separator-only literal untouched', () => {
  const ctx = makeCtx();
  // The URL parser strips C0 control characters, so `'\u001f'` resolves to the script URL
  // itself and must not be rewritten either.
  const js = "const key = (s) => lang + '\\u001f' + s;";
  const out = rewriteJsText(js, 'https://site.example.com/assets/site.js', ctx);
  assert.equal(out, js);
});

test('rewriteJsText: rewrites URL attributes inside HTML-markup string literals', () => {
  const canonical = canonicalizeUrl('https://site.example.com/assets/store.css?v=3');
  const ctx = makeCtx({
    resources: [{ canonical, localPath: 'assets/store.css', contentType: 'text/css' }],
  });
  // A `document.write("<link ... href='/a.css'>")` snippet: the whole markup must never be
  // turned into an encoded absolute URL, but the attribute values are references and are
  // rewritten like real markup (known asset -> localized; unknown -> back at the origin).
  const js =
    'document.write("<link rel=\'stylesheet\' href=\'/assets/store.css?v=3\'>");\n' +
    'document.write("<script src=\'/assets/store.js\'><\\/script>");';
  const out = rewriteJsText(js, 'https://site.example.com/assets/site.js', ctx);
  assert.match(out, /href='\/assets\/store\.css'/);
  assert.match(out, /src='https:\/\/site\.example\.com\/assets\/store\.js'/);
  // The rewritten snippet keeps `</` escaped so an inline `<script>` cannot be closed early.
  assert.ok(out.includes('<\\/script>'));
  assert.doesNotMatch(out, /%3C/);
});

test('extractJsUrls: collects URLs from HTML-markup string literals', () => {
  const js = 'document.write(\'<link rel="stylesheet" href="/assets/a.css"><img src="img/b.png">\');';
  const urls = extractJsUrls(js, 'https://site.example.com/assets/site.js');
  assert.ok(urls.includes('https://site.example.com/assets/a.css'));
  assert.ok(urls.includes('https://site.example.com/assets/img/b.png'));
});

test('rewriteJsText: rewrites a relative asset literal that moved', () => {
  const canonical = canonicalizeUrl('https://site.example.com/assets/logo.png');
  const ctx = makeCtx({
    resources: [{ canonical, localPath: '_mirror/assets/abc.png', contentType: 'image/png' }],
  });
  const out = rewriteJsText("img.src = 'assets/logo.png';", 'https://site.example.com/app.js', ctx);
  assert.match(out, /img\.src = "\/_mirror\/assets\/abc\.png"/);
});

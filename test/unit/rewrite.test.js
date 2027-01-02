import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as acorn from 'acorn';
import { extractHtmlUrls, extractJsFetchTargets, extractJsUrls, rewriteHtmlText, rewriteJsText, rewriteResourceContent } from '../../src/rewrite.js';
import { canonicalPageKey, canonicalizeUrl } from '../../src/util.js';

const ORIGIN = 'https://site.example.com';

function makeCtx({ resources = [], pages = [], rules = {} } = {}) {
  const resourceIndex = new Map();
  for (const r of resources) {
    for (const key of r.keys || [r.canonical]) resourceIndex.set(key, r);
  }
  const pageMap = new Map();
  for (const p of pages) pageMap.set(canonicalPageKey(p.url), p);
  return {
    origin: ORIGIN,
    basePath: '/',
    rules: { replace: [], ...rules },
    resourceIndex,
    pages: pageMap,
    runtimeSrc: '/_mirror/runtime.js',
    strictOffline: false,
  };
}

// Hostname restoration is opt-in: a config must name the scripts (by their original
// captured URL) that gate on `location.hostname`, and the pages whose inline scripts may.
// `rewriteJsText` takes the resulting decision directly; the entry points below
// (`rewriteResourceContent`, `rewriteHtmlText`) derive it from the config.
const SITE_JS = 'https://site.example.com/assets/site.js';
const SELECT_SITE_JS = ['re:^https://site\\.example\\.com/assets/site\\.js(?:\\?|$)'];
const HOSTNAME_ON = { restoreHostname: true };

function hostnameCtx(scripts = SELECT_SITE_JS) {
  return makeCtx({ rules: { restoreOriginHostname: { scripts } } });
}

function rewriteScript(body, url, ctx) {
  const out = rewriteResourceContent({ body, contentType: 'application/javascript', url, resourceType: 'script', ctx, rules: ctx.rules });
  return out.toString('utf8');
}

// A transformed write-target fixture must still parse; a substring assertion alone
// would miss a syntax regression such as rewriting a `for...of` assignment target.
function assertParses(js) {
  assert.doesNotThrow(() =>
    acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true })
  );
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
  // rewritten like real markup (known asset -> localized, keeping its cache-buster query;
  // unknown -> back at the origin).
  const js =
    'document.write("<link rel=\'stylesheet\' href=\'/assets/store.css?v=3\'>");\n' +
    'document.write("<script src=\'/assets/store.js\'><\\/script>");';
  const out = rewriteJsText(js, 'https://site.example.com/assets/site.js', ctx);
  assert.match(out, /href='\/assets\/store\.css\?v=3'/);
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

test('rewriteJsText: restores the origin hostname when asked', () => {
  const ctx = makeCtx();
  // The mirror answers `location.hostname` with its own host (localhost, a project page...),
  // so a hostname gate would read false and skip the whole client layer it guards.
  const js = "if (!/(^|\\.)site\\./i.test(location.hostname)) return;\nconst hub = location.hostname === 'site.example.com';";
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.match(out, /test\("site\.example\.com"\)/);
  assert.match(out, /const hub = "site\.example\.com" === 'site\.example\.com'/);
  assert.doesNotMatch(out, /location\.hostname/);
  assertParses(out);
});

test('rewriteJsText: restores the hostname through a window/self prefix', () => {
  const ctx = makeCtx();
  const js = "const a = window.location.hostname, b = self.location.hostname;";
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, 'const a = "site.example.com", b = "site.example.com";');
  assertParses(out);
});

test('rewriteJsText: hostname restoration is off by default', () => {
  const ctx = makeCtx();
  const js = "if (!/(^|\\.)site\\./i.test(location.hostname)) return;";
  const out = rewriteJsText(js, SITE_JS, ctx);
  assert.equal(out, js);
});

test('rewriteResourceContent: restores the hostname only for a script the config selects', () => {
  const ctx = hostnameCtx(['re:^https://site\\.example\\.com/assets/design\\.js(?:\\?|$)']);
  const body = 'const h = location.hostname;';
  // A versioned URL on the selected path matches (patterns see the original captured URL).
  assert.equal(rewriteScript(body, 'https://site.example.com/assets/design.js?v=16', ctx), 'const h = "site.example.com";');
  // A sibling script the config does not name is left alone.
  assert.equal(rewriteScript(body, 'https://site.example.com/assets/other.js', ctx), body);
  // A resource on another host is not selected even if the path matches.
  assert.equal(rewriteScript(body, 'https://cdn.example.com/assets/design.js?v=16', ctx), body);
});

test('rewriteResourceContent: no opt-in leaves a hostname read untouched', () => {
  const ctx = makeCtx();
  const out = rewriteScript('const h = location.hostname;', SITE_JS, ctx);
  assert.equal(out, 'const h = location.hostname;');
});

test('rewriteJsText: leaves a hostname read on a shadowed parameter', () => {
  const ctx = makeCtx();
  // A naive spelling match would turn this into `return "site.example.com"`, hiding the
  // caller's argument and changing behavior.
  const js = 'function label(location) { return location.hostname; }';
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, js);
  assertParses(out);
});

test('rewriteJsText: does not rewrite a for...of assignment target', () => {
  const ctx = makeCtx();
  // Substituting a literal here yields `for ("site.example.com" of names) {}` — invalid JS.
  const js = 'for (location.hostname of names) {}';
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, js);
  assertParses(out);
});

test('rewriteJsText: leaves a hostname that is written or read off another object', () => {
  const ctx = makeCtx();
  const js = "location.hostname = 'x';\nconst h = u.hostname, p = location.port;";
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, js);
  assertParses(out);
});

test('rewriteJsText: a binding that appears after a use still shields the root', () => {
  const ctx = makeCtx();
  const js = "const h = location.hostname;\nvar location = { hostname: 'x' };";
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, js);
});

test('rewriteJsText: leaves an aliased read whose root is a local binding', () => {
  const ctx = makeCtx();
  const js = 'function f(globalThis) { return globalThis.location.hostname; }';
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, js);
});

test('rewriteJsText: does not rewrite a destructuring assignment target', () => {
  const ctx = makeCtx();
  const js = '[location.hostname] = xs;\n({ x: window.location.hostname } = obj);';
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, js);
  assertParses(out);
});

test('rewriteJsText: a hostname inside a string or comment is not read', () => {
  const ctx = makeCtx();
  const js = "const s = 'location.hostname'; // location.hostname\n/* window.location.hostname */";
  const out = rewriteJsText(js, SITE_JS, ctx, HOSTNAME_ON);
  assert.equal(out, js);
});

test('rewriteResourceContent: the hostname opt-in does not disable URL-literal rewriting', () => {
  const canonical = canonicalizeUrl('https://site.example.com/assets/logo.png');
  const ctx = makeCtx({
    resources: [{ canonical, localPath: '_mirror/assets/abc.png', contentType: 'image/png' }],
    rules: { restoreOriginHostname: { scripts: SELECT_SITE_JS } },
  });
  const out = rewriteScript("img.src = 'logo.png';\nconst h = location.hostname;", SITE_JS, ctx);
  assert.match(out, /img\.src = "\/_mirror\/assets\/abc\.png"/);
  assert.match(out, /const h = "site\.example\.com"/);
  assertParses(out);
});

test('rewriteHtmlText: restores the hostname in an inline script on a selected page', () => {
  const ctx = makeCtx({ rules: { restoreOriginHostname: { inlinePages: ['re:^https://site\\.example\\.com/'] } } });
  const html =
    '<html><head><script>(function(){var d=document.documentElement,L=/(^|\\.)site\\./i.test(location.hostname);if(!L)d.classList.add("s4");})();</script></head><body></body></html>';
  const out = rewriteHtmlText(html, 'https://site.example.com/', ctx);
  assert.match(out, /"site\.example\.com"/);
  assert.doesNotMatch(out, /location\.hostname/);
});

test('rewriteHtmlText: an inline script on an unselected page is untouched', () => {
  const ctx = makeCtx({ rules: { restoreOriginHostname: { inlinePages: ['re:^https://other\\.example\\.com/'] } } });
  const html = '<html><head><script>var h = location.hostname;</script></head><body></body></html>';
  const out = rewriteHtmlText(html, 'https://site.example.com/', ctx);
  assert.match(out, /location\.hostname/);
});

test('rewriteHtmlText: a hostname in an inline JSON script is not restored', () => {
  const ctx = makeCtx({ rules: { restoreOriginHostname: { inlinePages: ['re:^https://site\\.example\\.com/'] } } });
  const html = '<html><head><script type="application/json">{"h":"location.hostname"}</script></head><body></body></html>';
  const out = rewriteHtmlText(html, 'https://site.example.com/', ctx);
  assert.match(out, /location\.hostname/);
});

test('rewriteJsText: rewrites a relative asset literal that moved', () => {
  const canonical = canonicalizeUrl('https://site.example.com/assets/logo.png');
  const ctx = makeCtx({
    resources: [{ canonical, localPath: '_mirror/assets/abc.png', contentType: 'image/png' }],
  });
  const out = rewriteJsText("img.src = 'assets/logo.png';", 'https://site.example.com/app.js', ctx);
  assert.match(out, /img\.src = "\/_mirror\/assets\/abc\.png"/);
});

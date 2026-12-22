import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileReplaceRule,
  findReplaceRule,
  isLiteralPattern,
  resolveReplacedUrl,
  serializeReplaceEntry,
} from '../../src/domain/rules/replace.js';

const ORIGIN = 'https://site.example.com';
const opts = (over = {}) => ({ origin: ORIGIN, baseDir: '.', statFile: async () => null, ...over });

test('compileReplaceRule: a string `with` becomes a canonical URL', async () => {
  const rule = await compileReplaceRule({ match: '/a.js', with: '/b.js' }, 0, opts());
  assert.deepEqual(rule, {
    match: '/a.js',
    with: { kind: 'url', url: 'https://site.example.com/b.js' },
    prefix: false,
    withAfter: '',
  });
});

test('compileReplaceRule: a `**` prefix pattern maps the matched tail', async () => {
  const rule = await compileReplaceRule(
    { match: '/vendor/**', with: 'https://cdn.example.com/v/**' },
    0,
    opts()
  );
  assert.equal(rule.prefix, true);
  assert.equal(rule.with.url, 'https://cdn.example.com/v/');
  assert.equal(rule.withAfter, '');
});

test('compileReplaceRule: `with` "**" without a "**" match is rejected', async () => {
  await assert.rejects(
    () => compileReplaceRule({ match: '/a.js', with: 'https://cdn.example.com/**' }, 0, opts()),
    /"with" uses "\*\*" but "match" does not end with "\*\*"/
  );
});

test('compileReplaceRule: a body replacement keeps its content type', async () => {
  const rule = await compileReplaceRule({ match: '/x', with: { body: 'hi' } }, 0, opts());
  assert.equal(rule.with.kind, 'body');
  assert.equal(rule.with.body, 'hi');
  assert.equal(rule.with.contentType, 'text/plain; charset=utf-8');
});

test('compileReplaceRule: a file replacement resolves via the injected statFile', async () => {
  const rule = await compileReplaceRule(
    { match: '/logo', with: { file: 'assets/logo.svg' } },
    0,
    opts({ statFile: async (rel) => (rel === 'assets/logo.svg' ? 'C:/abs/assets/logo.svg' : null) })
  );
  assert.equal(rule.with.kind, 'file');
  assert.equal(rule.with.filePath, 'C:/abs/assets/logo.svg');
  assert.equal(rule.with.contentType, 'image/svg+xml');
});

test('compileReplaceRule: a missing file is rejected', async () => {
  await assert.rejects(
    () => compileReplaceRule({ match: '/logo', with: { file: 'nope.svg' } }, 0, opts()),
    /does not exist/
  );
});

test('resolveReplacedUrl: follows a chain to the final URL', async () => {
  const replace = [
    await compileReplaceRule({ match: '/a.js', with: '/b.js' }, 0, opts()),
    await compileReplaceRule({ match: '/b.js', with: 'https://cdn.example.com/c.js' }, 1, opts()),
  ];
  const out = resolveReplacedUrl('https://site.example.com/a.js', undefined, { origin: ORIGIN, replace });
  assert.equal(out.canonical, 'https://cdn.example.com/c.js');
  assert.equal(out.synthetic, null);
});

test('resolveReplacedUrl: a prefix rule appends the matched tail', async () => {
  const replace = [
    await compileReplaceRule({ match: '/vendor/**', with: 'https://cdn.example.com/v/**' }, 0, opts()),
  ];
  const out = resolveReplacedUrl('https://site.example.com/vendor/three/x.js', undefined, { origin: ORIGIN, replace });
  assert.equal(out.canonical, 'https://cdn.example.com/v/three/x.js');
});

test('resolveReplacedUrl: detects a cycle', async () => {
  const replace = [
    await compileReplaceRule({ match: '/a.js', with: '/b.js' }, 0, opts()),
    await compileReplaceRule({ match: '/b.js', with: '/a.js' }, 1, opts()),
  ];
  assert.throws(
    () => resolveReplacedUrl('https://site.example.com/a.js', undefined, { origin: ORIGIN, replace }),
    /replacement cycle/
  );
});

test('resolveReplacedUrl: no replace rules returns the canonical URL unchanged (fast path)', () => {
  const expected = { original: 'https://site.example.com/b.js', url: 'https://site.example.com/b.js', canonical: 'https://site.example.com/b.js', synthetic: null };
  assert.deepEqual(resolveReplacedUrl('https://site.example.com/b.js', undefined, { origin: ORIGIN, replace: [] }), expected);
  assert.deepEqual(resolveReplacedUrl('https://site.example.com/b.js', undefined, { origin: ORIGIN }), expected);
});

test('resolveReplacedUrl: returns null for a non-http URL', () => {
  assert.equal(resolveReplacedUrl('mailto:x@y.com', undefined, { origin: ORIGIN, replace: [] }), null);
});

test('resolveReplacedUrl: a body/file rule stops the chain and is reported as synthetic', async () => {
  const replace = [await compileReplaceRule({ match: '/x', with: { body: 'hi' } }, 0, opts())];
  const out = resolveReplacedUrl('https://site.example.com/x', undefined, { origin: ORIGIN, replace });
  assert.ok(out.synthetic);
  assert.equal(out.synthetic.with.kind, 'body');
});

test('findReplaceRule: returns the first match or null', async () => {
  const replace = [await compileReplaceRule({ match: '/a.js', with: '/b.js' }, 0, opts())];
  assert.ok(findReplaceRule(replace, { pathname: '/a.js', pathWithQuery: '/a.js', canonical: `${ORIGIN}/a.js` }));
  assert.equal(findReplaceRule(replace, { pathname: '/other', pathWithQuery: '/other', canonical: `${ORIGIN}/other` }), null);
});

test('serializeReplaceEntry: never leaks a local file path', async () => {
  const url = await compileReplaceRule({ match: '/a.js', with: 'https://cdn.example.com/a.js' }, 0, opts());
  assert.deepEqual(serializeReplaceEntry(url), { match: '/a.js', with: { url: 'https://cdn.example.com/a.js' } });
  const file = await compileReplaceRule(
    { match: '/logo', with: { file: 'l.svg' } },
    0,
    opts({ statFile: async () => 'C:/secret/l.svg' })
  );
  assert.deepEqual(serializeReplaceEntry(file), { match: '/logo', with: { kind: 'file', contentType: 'image/svg+xml' } });
});

test('isLiteralPattern: detects glob/regex patterns', () => {
  assert.equal(isLiteralPattern('/a.js'), true);
  assert.equal(isLiteralPattern('https://site.example.com/a.js'), true);
  assert.equal(isLiteralPattern('**/*.js'), false);
  assert.equal(isLiteralPattern('re:^/a'), false);
});

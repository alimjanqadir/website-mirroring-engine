import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RuleValidationError } from '../../src/errors.js';
import {
  effectivePolicy,
  normalizeRules,
  resolveReplacedUrl,
  serializeRulesForManifest,
} from '../../src/rules.js';
import { urlInfo } from '../../src/util.js';

const INPUT = 'https://site.example.com/index.html';
const opts = { inputUrl: INPUT };

test('normalizeRules: "full" preset marks every resource type local', async () => {
  const rules = await normalizeRules({ preset: 'full' }, opts);
  assert.equal(rules.preset, 'full');
  for (const [, policy] of Object.entries(rules.policies)) assert.equal(policy, 'local');
});

test('normalizeRules: "minimal" preset keeps images and media remote', async () => {
  const rules = await normalizeRules({ preset: 'minimal' }, opts);
  assert.equal(rules.policies.image, 'remote');
  assert.equal(rules.policies.media, 'remote');
  assert.equal(rules.policies.script, 'local');
  assert.equal(rules.policies.document, 'local');
});

test('normalizeRules: preset "full" rejects a conflicting resources override', async () => {
  await assert.rejects(
    () => normalizeRules({ preset: 'full', resources: { image: 'remote' } }, opts),
    RuleValidationError
  );
});

test('normalizeRules: document/fetch/xhr can never be remote', async () => {
  await assert.rejects(
    () => normalizeRules({ preset: 'custom', resources: { fetch: 'remote' } }, opts),
    /must stay "local"/
  );
});

test('normalizeRules: a remote rule needs a concrete non-always-local type', async () => {
  await assert.rejects(
    () => normalizeRules({ rules: [{ match: '**/*.js', action: 'remote' }] }, opts),
    /remote action requires a concrete resource type/
  );
});

test('normalizeRules: seeds must stay on the input origin', async () => {
  await assert.rejects(
    () => normalizeRules({ pages: { seeds: ['https://other.example.com/'] } }, opts),
    /must stay on the input origin/
  );
});

test('normalizeRules: rejects unknown keys', async () => {
  await assert.rejects(() => normalizeRules({ preset: 'full', nope: true }, opts), RuleValidationError);
});

test('normalizeRules: rejects a replacement that targets itself', async () => {
  await assert.rejects(
    () => normalizeRules({ replace: [{ match: '/a.js', with: '/a.js' }] }, opts),
    /replaces a URL with itself/
  );
});

test('normalizeRules: wraps failures as RuleValidationError', async () => {
  await assert.rejects(() => normalizeRules({ rules: 'nope' }, opts), RuleValidationError);
});

test('effectivePolicy: documents are always local', async () => {
  const rules = await normalizeRules({ preset: 'minimal' }, opts);
  assert.equal(effectivePolicy(rules, 'document', urlInfo('https://site.example.com/x.png')), 'local');
  assert.equal(effectivePolicy(rules, 'image', urlInfo('https://site.example.com/x.png')), 'remote');
});

test('effectivePolicy: an ordered URL rule overrides the type policy', async () => {
  const rules = await normalizeRules(
    { preset: 'custom', resources: { image: 'remote' }, rules: [{ match: '**/hero.png', type: 'image', action: 'local' }] },
    opts
  );
  assert.equal(effectivePolicy(rules, 'image', urlInfo('https://site.example.com/hero.png')), 'local');
  assert.equal(effectivePolicy(rules, 'image', urlInfo('https://site.example.com/other.png')), 'remote');
});

test('resolveReplacedUrl: follows a chain of url replacements', async () => {
  const rules = await normalizeRules(
    { replace: [{ match: '/a.js', with: '/b.js' }, { match: '/b.js', with: 'https://cdn.example.com/c.js' }] },
    opts
  );
  const out = resolveReplacedUrl('https://site.example.com/a.js', undefined, {
    origin: 'https://site.example.com',
    replace: rules.replace,
  });
  assert.equal(out.canonical, 'https://cdn.example.com/c.js');
});

test('resolveReplacedUrl: detects a replacement cycle', async () => {
  await assert.rejects(
    () =>
      normalizeRules(
        { replace: [{ match: '/a.js', with: '/b.js' }, { match: '/b.js', with: 'https://site.example.com/a.js' }] },
        opts
      ),
    /cycle/
  );
});

test('serializeRulesForManifest: never leaks absolute replacement file paths', async () => {
  const rules = await normalizeRules(
    { replace: [{ match: '/vendor/three.js', with: 'https://cdn.example.com/lib/three.min.js' }] },
    opts
  );
  const serialized = serializeRulesForManifest(rules);
  assert.deepEqual(serialized.replace, [
    { match: '/vendor/three.js', with: { url: 'https://cdn.example.com/lib/three.min.js' } },
  ]);
});

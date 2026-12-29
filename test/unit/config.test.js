import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchUrlPattern, resolveConfig } from '../../src/domain/config/resolve.js';
import { serializeRulesForManifest } from '../../src/rules.js';
import { RESOURCE_TYPES } from '../../src/domain/content-type.js';
import { urlInfo } from '../../src/util.js';

const INPUT = 'https://site.example.com/index.html';
const opts = { inputUrl: INPUT };

const ruleIds = (config) => config.rules.map((rule) => rule.id);

test('resolveConfig: defaults to the full template (everything local)', async () => {
  const config = await resolveConfig({}, opts);
  assert.equal(config.templateId, 'full');
  assert.equal(config.preset, 'full');
  assert.equal(config.origin, 'https://site.example.com');
  for (const type of RESOURCE_TYPES) assert.equal(config.policies[type], 'local');
  assert.equal(config.rules[0].id, '@sys/document-local');
  assert.equal(config.rules.at(-1).id, '@sys/default-local');
});

test('resolveConfig: "minimal" keeps images and media remote', async () => {
  const config = await resolveConfig({ preset: 'minimal' }, opts);
  assert.equal(config.policies.image, 'remote');
  assert.equal(config.policies.media, 'remote');
  assert.equal(config.policies.script, 'local');
  assert.equal(config.policies.document, 'local');
  assert.ok(ruleIds(config).includes('image-remote'));
});

test('resolveConfig: a user rule is kept in the ordered rule list', async () => {
  const config = await resolveConfig(
    { template: 'full', rules: [{ when: { host: ['www.google-analytics.com'] }, then: 'drop' }] },
    opts
  );
  const rule = config.rules.find((r) => r.then === 'drop');
  assert.deepEqual(rule.when, { host: ['www.google-analytics.com'] });
});

test('resolveConfig: accepts the legacy {match,action} rule form', async () => {
  const config = await resolveConfig({ rules: [{ match: '/vendor/**', type: 'script', action: 'remote' }] }, opts);
  const rule = config.rules.find((r) => r.then === 'remote');
  assert.deepEqual(rule.when, { match: '/vendor/**', type: 'script' });
});

test('resolveConfig: the legacy `resources` map compiles to policy rules', async () => {
  const config = await resolveConfig({ preset: 'custom', resources: { image: 'remote', media: 'remote' } }, opts);
  assert.equal(config.preset, 'custom');
  assert.equal(config.policies.image, 'remote');
  assert.equal(config.policies.media, 'remote');
  assert.equal(config.policies.font, 'local');
});

test('resolveConfig: `extends` adds a base template before user rules', async () => {
  const config = await resolveConfig({ preset: 'custom', extends: ['minimal'] }, opts);
  assert.equal(config.policies.image, 'remote');
  assert.equal(config.policies.script, 'local');
});

test('resolveConfig: compiles replace rules (no local paths leak)', async () => {
  const config = await resolveConfig(
    { replace: [{ match: '/vendor/three.js', with: 'https://cdn.example.com/lib/three.min.js' }] },
    opts
  );
  assert.equal(config.replace[0].with.kind, 'url');
  assert.equal(config.replace[0].with.url, 'https://cdn.example.com/lib/three.min.js');
});

test('resolveConfig: rejects an unknown template', async () => {
  await assert.rejects(() => resolveConfig({ template: 'nope' }, opts), /unknown template/);
});

test('resolveConfig: rejects a preset that contradicts `resources`', async () => {
  await assert.rejects(
    () => resolveConfig({ preset: 'full', resources: { image: 'remote' } }, opts),
    /requires resources\.image/
  );
});

test('resolveConfig: document/fetch/xhr can never be remote', async () => {
  await assert.rejects(
    () => resolveConfig({ preset: 'custom', resources: { fetch: 'remote' } }, opts),
    /must stay "local"/
  );
});

test('resolveConfig: a remote rule needs a concrete non-always-local type', async () => {
  await assert.rejects(
    () => resolveConfig({ rules: [{ match: '**/*.js', action: 'remote' }] }, opts),
    /remote action requires a concrete resource type/
  );
});

test('resolveConfig: seeds must stay on the input origin', async () => {
  await assert.rejects(
    () => resolveConfig({ pages: { seeds: ['https://other.example.com/'] } }, opts),
    /must stay on the input origin/
  );
});

test('resolveConfig: rejects a replacement that targets itself', async () => {
  await assert.rejects(
    () => resolveConfig({ replace: [{ match: '/a.js', with: '/a.js' }] }, opts),
    /replaces a URL with itself/
  );
});

test('resolveConfig: rejects unknown keys via the JSON schema', async () => {
  await assert.rejects(() => resolveConfig({ preset: 'full', nope: true }, opts), /additional properties/);
});

test('resolveConfig: pages.ignore is treated as exclude sugar', async () => {
  const config = await resolveConfig({ pages: { ignore: ['/admin/**'] } }, opts);
  assert.deepEqual(config.pages.exclude, ['/admin/**']);
  assert.deepEqual(config.pages.ignore, ['/admin/**']);
});

test('resolveConfig: restoreOriginHostname is null unless a list is non-empty', async () => {
  assert.equal((await resolveConfig({}, opts)).restoreOriginHostname, null);
  assert.equal((await resolveConfig({ restoreOriginHostname: { scripts: [] } }, opts)).restoreOriginHostname, null);
});

test('resolveConfig: rejects an invalid restoreOriginHostname pattern', async () => {
  await assert.rejects(
    () => resolveConfig({ restoreOriginHostname: { scripts: ['re:('] } }, opts),
    /restoreOriginHostname\.scripts\[0\]/
  );
});

test('resolveConfig: a restoreOriginHostname pattern matches a versioned URL, not another host', async () => {
  const config = await resolveConfig(
    { restoreOriginHostname: { scripts: ['re:^https://site\\.example\\.com/assets/design\\.js(?:\\?|$)'] } },
    opts
  );
  const [pattern] = config.restoreOriginHostname.scripts;
  assert.equal(matchUrlPattern(pattern, urlInfo('https://site.example.com/assets/design.js?v=16')), true);
  assert.equal(matchUrlPattern(pattern, urlInfo('https://cdn.example.com/assets/design.js?v=16')), false);
});

test('serializeRulesForManifest: carries restoreOriginHostname through', async () => {
  const config = await resolveConfig({ restoreOriginHostname: { inlinePages: ['re:^https://site\\.example\\.com/'] } }, opts);
  assert.deepEqual(serializeRulesForManifest(config).restoreOriginHostname, {
    inlinePages: ['re:^https://site\\.example\\.com/'],
  });
});

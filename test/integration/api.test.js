import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MirrorError, RuleValidationError, mirrorSite } from '../../src/index.js';

test('mirrorSite: requires a site URL', async () => {
  await assert.rejects(() => mirrorSite({ outDir: 'out' }), MirrorError);
});

test('mirrorSite: requires an output directory', async () => {
  await assert.rejects(() => mirrorSite({ url: 'https://example.com/' }), /output directory/);
});

test('mirrorSite: rejects non-http(s) URLs', async () => {
  await assert.rejects(() => mirrorSite({ url: 'ftp://example.com/', outDir: 'out' }), /http or https/);
});

test('mirrorSite: rule validation failures surface as RuleValidationError before any crawl', async () => {
  await assert.rejects(
    () => mirrorSite({ url: 'https://example.com/', outDir: 'out', rules: { preset: 'bogus' } }),
    RuleValidationError
  );
});

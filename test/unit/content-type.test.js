import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RESOURCE_TYPES,
  contentTypeOf,
  extensionForContentType,
  inferTypeFromUrl,
  isCssContent,
  isHtmlContentType,
  isJsContent,
  isJsonContent,
  isTextContentType,
} from '../../src/util.js';

test('RESOURCE_TYPES is the canonical list', () => {
  assert.deepEqual(RESOURCE_TYPES, [
    'document',
    'script',
    'stylesheet',
    'font',
    'image',
    'media',
    'fetch',
    'xhr',
    'other',
  ]);
});

test('inferTypeFromUrl: maps extensions to resource types', () => {
  assert.equal(inferTypeFromUrl('https://x.com/a.js'), 'script');
  assert.equal(inferTypeFromUrl('https://x.com/a.mjs'), 'script');
  assert.equal(inferTypeFromUrl('https://x.com/a.css'), 'stylesheet');
  assert.equal(inferTypeFromUrl('https://x.com/a.woff2'), 'font');
  assert.equal(inferTypeFromUrl('https://x.com/a.png'), 'image');
  assert.equal(inferTypeFromUrl('https://x.com/a.svg'), 'image');
  assert.equal(inferTypeFromUrl('https://x.com/a.mp4'), 'media');
  assert.equal(inferTypeFromUrl('https://x.com/a.pdf'), 'document');
  assert.equal(inferTypeFromUrl('https://x.com/a'), 'other');
  assert.equal(inferTypeFromUrl('https://x.com/a.PNG'), 'image');
});

test('contentTypeOf / extensionForContentType: round-trip common types', () => {
  assert.equal(contentTypeOf('a.png'), 'image/png');
  assert.equal(extensionForContentType('image/png'), 'png');
  assert.equal(extensionForContentType('application/json; charset=utf-8'), 'json');
  assert.equal(extensionForContentType('text/html'), 'html');
  assert.equal(extensionForContentType(''), 'bin');
});

test('isTextContentType: text-ish content types only', () => {
  assert.equal(isTextContentType('application/json'), true);
  assert.equal(isTextContentType('text/css'), true);
  assert.equal(isTextContentType('image/png'), false);
  assert.equal(isTextContentType(''), false);
});

test('isHtmlContentType / isJsContent / isCssContent / isJsonContent', () => {
  assert.equal(isHtmlContentType('text/html; charset=utf-8'), true);
  assert.equal(isHtmlContentType('application/xhtml+xml'), true);
  assert.equal(isHtmlContentType('text/plain'), false);

  assert.equal(isJsContent('bundle.js', ''), true);
  assert.equal(isJsContent('file', 'application/javascript'), true);
  assert.equal(isJsContent('a.css', 'text/css'), false);

  assert.equal(isCssContent('a.css', ''), true);
  assert.equal(isCssContent('file', 'text/css'), true);

  assert.equal(isJsonContent('data.json', ''), true);
  assert.equal(isJsonContent('file', 'application/json'), true);
});

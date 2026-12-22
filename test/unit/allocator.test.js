import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPathAllocator } from '../../src/domain/paths.js';

test('createPathAllocator: hands out the preferred path when free', () => {
  const alloc = createPathAllocator();
  assert.equal(alloc.take('a/b.js', () => 'fallback'), 'a/b.js');
});

test('createPathAllocator: falls back on a collision, then de-duplicates', () => {
  const alloc = createPathAllocator();
  assert.equal(alloc.take('a.js', () => 'x.js'), 'a.js');
  assert.equal(alloc.take('a.js', (n) => `x${n ? '-' + n : ''}.js`), 'x.js');
  assert.equal(alloc.take('a.js', (n) => `x${n ? '-' + n : ''}.js`), 'x-1.js');
});

test('createPathAllocator: treats paths case-insensitively (case-fold safety)', () => {
  const alloc = createPathAllocator();
  assert.equal(alloc.take('Index.html', () => 'fallback'), 'Index.html');
  assert.equal(alloc.take('index.html', () => 'fallback2'), 'fallback2');
});

test('createPathAllocator: pre-reserved paths are never handed out', () => {
  const alloc = createPathAllocator(['_mirror/runtime.js']);
  assert.equal(alloc.take('_mirror/runtime.js', () => '_mirror/other.js'), '_mirror/other.js');
});

test('createPathAllocator: is deterministic for the same input order', () => {
  const run = () => {
    const alloc = createPathAllocator();
    return ['b.js', 'a.js', 'a.js'].map((p) => alloc.take(p, () => 'dup.js'));
  };
  assert.deepEqual(run(), run());
});

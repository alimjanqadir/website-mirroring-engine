import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFsStore } from '../../src/adapters/fs-store.js';
import { normalizeRules } from '../../src/rules.js';
import { readCaptureLog } from '../../src/pipeline/capture-log.js';
import { buildFromCaptureLog } from '../../src/pipeline/build.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/simple-site.capture-log.json', import.meta.url));

/** Read a mirror folder into a `relPath -> Buffer` map (posix-style relative keys). */
async function readTree(dir) {
  const out = new Map();
  const walk = async (rel) => {
    const entries = await fs.readdir(path.join(dir, rel), { withFileTypes: true });
    for (const entry of entries) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) await walk(childRel);
      else out.set(childRel.split(path.sep).join('/'), await fs.readFile(path.join(dir, childRel)));
    }
  };
  await walk('');
  return out;
}

async function makeRoot(t, label) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `mirror-${label}-`));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('buildFromCaptureLog: builds a mirror folder from a capture-log fixture', async (t) => {
  const root = await makeRoot(t, 'capture-log');
  const outDir = path.join(root, 'out');

  const captureLog = await readCaptureLog(FIXTURE);
  const rules = await normalizeRules({ preset: 'full' }, { inputUrl: captureLog.inputUrl });
  const manifest = await buildFromCaptureLog(captureLog, {
    store: createFsStore(),
    rules,
    outDir,
    basePath: '/',
  });

  const tree = await readTree(outDir);
  const files = [...tree.keys()].sort();

  // Deterministic layout: pages, same-origin resources, external resources, runtime, manifest.
  assert.ok(files.includes('index.html'), `missing index.html in ${files.join(', ')}`);
  assert.ok(files.includes('style.css'));
  assert.ok(files.includes('main.js'));
  assert.ok(files.includes('logo.png'));
  assert.ok(files.includes('_mirror/runtime.js'));
  assert.ok(files.includes('_mirror/manifest.json'));
  assert.ok(files.includes('_mirror/external/cdn.example.com/font.woff2'));
  assert.ok(files.some((f) => f.startsWith('_mirror/xhr/')), 'expected a cached xhr response file');

  // The page is rewritten to point at the runtime and local assets, never the live origin.
  const html = tree.get('index.html').toString('utf8');
  assert.match(html, /data-mirror-runtime/);
  assert.match(html, /href="\/style\.css"/);
  assert.doesNotMatch(html, /https:\/\/example\.com/);

  // CSS references are rewritten: the cross-origin font now resolves locally.
  const css = tree.get('style.css').toString('utf8');
  assert.match(css, /_mirror\/external\/cdn\.example\.com\/font\.woff2/);
  assert.doesNotMatch(css, /https:\/\/cdn\.example\.com/);

  // The manifest summarizes the capture.
  assert.equal(manifest.source.origin, 'https://example.com');
  assert.equal(manifest.stats.pages, 1);
  assert.equal(manifest.stats.resources, 4);
  assert.equal(manifest.stats.xhr, 1);
  assert.equal(manifest.basePath, '/');
});

test('buildFromCaptureLog: the same capture log yields byte-identical output', async (t) => {
  const root = await makeRoot(t, 'capture-log-determinism');
  const captureLog = await readCaptureLog(FIXTURE);
  const rules = await normalizeRules({ preset: 'full' }, { inputUrl: captureLog.inputUrl });

  const first = await buildFromCaptureLog(captureLog, {
    store: createFsStore(),
    rules,
    outDir: path.join(root, 'a'),
  });
  const second = await buildFromCaptureLog(captureLog, {
    store: createFsStore(),
    rules,
    outDir: path.join(root, 'b'),
  });

  const treeA = await readTree(path.join(root, 'a'));
  const treeB = await readTree(path.join(root, 'b'));
  assert.deepEqual([...treeA.keys()].sort(), [...treeB.keys()].sort());
  for (const [rel, buf] of treeA) {
    if (rel === '_mirror/manifest.json') continue; // builtAt is a wall-clock timestamp
    assert.ok(buf.equals(treeB.get(rel)), `content differs for ${rel}`);
  }

  const withoutTimestamp = (m) => {
    const copy = JSON.parse(JSON.stringify(m));
    delete copy.builtAt;
    return copy;
  };
  assert.deepEqual(withoutTimestamp(first), withoutTimestamp(second));
});

test('buildFromCaptureLog: a fatal (requiredLocal) capture error fails the build', async (t) => {
  const root = await makeRoot(t, 'severity-fatal');
  const captureLog = JSON.parse(JSON.stringify(await readCaptureLog(FIXTURE)));
  captureLog.errors = [
    { stage: 'request', url: 'https://example.com/app.js', type: 'script', message: 'timeout', requiredLocal: true },
  ];
  const rules = await normalizeRules({ preset: 'full' }, { inputUrl: captureLog.inputUrl });
  await assert.rejects(
    () => buildFromCaptureLog(captureLog, { store: createFsStore(), rules, outDir: path.join(root, 'out') }),
    (err) => err.name === 'BuildError' && /crawl failed/.test(err.message)
  );
});

test('buildFromCaptureLog: a degradable (non-local) capture error becomes a warning', async (t) => {
  const root = await makeRoot(t, 'severity-degradable');
  const captureLog = JSON.parse(JSON.stringify(await readCaptureLog(FIXTURE)));
  captureLog.errors = [
    { stage: 'request', url: 'https://cdn.example.com/x.js', type: 'script', message: 'timeout', requiredLocal: false },
  ];
  const rules = await normalizeRules({ preset: 'full' }, { inputUrl: captureLog.inputUrl });
  const manifest = await buildFromCaptureLog(captureLog, {
    store: createFsStore(),
    rules,
    outDir: path.join(root, 'out'),
  });
  assert.ok(
    manifest.warnings.some((w) => w.includes('degraded') && w.includes('cdn.example.com/x.js')),
    `expected a degradation warning in ${JSON.stringify(manifest.warnings)}`
  );
});

test('buildFromCaptureLog: non-local decisions are carried into the manifest', async (t) => {
  const root = await makeRoot(t, 'decisions');
  const captureLog = JSON.parse(JSON.stringify(await readCaptureLog(FIXTURE)));
  captureLog.decisions = [{ url: 'https://cdn.example.com/font.woff2', type: 'font', effect: 'remote' }];
  const rules = await normalizeRules({ preset: 'full' }, { inputUrl: captureLog.inputUrl });
  const manifest = await buildFromCaptureLog(captureLog, {
    store: createFsStore(),
    rules,
    outDir: path.join(root, 'out'),
  });
  assert.deepEqual(manifest.decisions, [
    { url: 'https://cdn.example.com/font.woff2', type: 'font', effect: 'remote' },
  ]);
  assert.equal(manifest.stats.decisions, 1);
});

test('buildFromCaptureLog: a declared replay route emits a 404.html deep-link shell', async (t) => {
  const root = await makeRoot(t, 'replay-shell');
  const captureLog = await readCaptureLog(FIXTURE);
  const rules = await normalizeRules(
    {
      preset: 'full',
      replay: {
        requests: [
          {
            id: 'game-detail',
            url: '/api/game.php?id={id}',
            keyParams: ['id'],
            route: 're:^/game/[A-Za-z0-9_-]+$',
            discover: { ids: ['1'] },
          },
        ],
      },
    },
    { inputUrl: captureLog.inputUrl }
  );
  await buildFromCaptureLog(captureLog, { store: createFsStore(), rules, outDir: path.join(root, 'out') });

  const tree = await readTree(path.join(root, 'out'));
  assert.ok(tree.has('404.html'), `expected a 404.html shell in ${[...tree.keys()].sort().join(', ')}`);

  // The shell is the site's entry page, rewritten so it boots the mirror runtime offline.
  const shell = tree.get('404.html').toString('utf8');
  assert.match(shell, /data-mirror-runtime/);
  assert.match(shell, /href="\/style\.css"/);
  assert.doesNotMatch(shell, /https:\/\/example\.com/);
});

test('buildFromCaptureLog: no 404.html shell without a declared replay route', async (t) => {
  const root = await makeRoot(t, 'no-replay-shell');
  const captureLog = await readCaptureLog(FIXTURE);
  const rules = await normalizeRules({ preset: 'full' }, { inputUrl: captureLog.inputUrl });
  await buildFromCaptureLog(captureLog, { store: createFsStore(), rules, outDir: path.join(root, 'out') });

  const tree = await readTree(path.join(root, 'out'));
  assert.ok(!tree.has('404.html'), 'a plain mirror must not add a fallback shell');
});


import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import { createFsStore } from '../../src/adapters/fs-store.js';
import { normalizeRules } from '../../src/rules.js';
import { readCaptureLog } from '../../src/pipeline/capture-log.js';
import { buildFromCaptureLog } from '../../src/pipeline/build.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/hostname-restore.capture-log.json', import.meta.url));

// `restoreOriginHostname.scripts` matches the *original captured* script URL (with its
// version query), never the emitted filename.
const SELECTED = ['re:^https://neutral\\.example/app/main\\.js(?:\\?|$)'];

const MAIN = 'const h = location.hostname;\nconsole.log(h);\n';
const OTHER = 'const h = location.hostname;\nconsole.log(h);\n';
const CDN = 'self.location.hostname;\n';

async function makeRoot(t, label) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `mirror-${label}-`));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

/** Read a mirror folder into a `relPath -> string` map (posix-style relative keys). */
async function readTree(dir) {
  const out = new Map();
  const walk = async (rel) => {
    const entries = await fs.readdir(path.join(dir, rel), { withFileTypes: true });
    for (const entry of entries) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) await walk(childRel);
      else out.set(childRel.split(path.sep).join('/'), await fs.readFile(path.join(dir, childRel), 'utf8'));
    }
  };
  await walk('');
  return out;
}

async function build(root, config) {
  const captureLog = await readCaptureLog(FIXTURE);
  const rules = await normalizeRules(config, { inputUrl: captureLog.inputUrl });
  await buildFromCaptureLog(captureLog, { store: createFsStore(), rules, outDir: path.join(root, 'out') });
  return readTree(path.join(root, 'out'));
}

/** Reparse emitted JS so a substring assertion can never hide a syntax regression. */
function reparse(js) {
  acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
}

test('build: restoreOriginHostname rewrites only the selected script; others are untouched', async (t) => {
  const root = await makeRoot(t, 'hostname-on');
  const tree = await build(root, { preset: 'full', restoreOriginHostname: { scripts: SELECTED } });

  // The selected script (matched by its original versioned URL) has its hostname read restored.
  const main = tree.get('app/main.js');
  assert.equal(main, 'const h = "neutral.example";\nconsole.log(h);\n');
  reparse(main);

  // A same-origin sibling that was not selected keeps reading the live host at runtime.
  const other = tree.get('app/other.js');
  assert.equal(other, OTHER);
  reparse(other);

  // A script served from another host is not selected by the same-origin pattern.
  const cdn = tree.get('_mirror/external/cdn.partner.example/lib.js');
  assert.equal(cdn, CDN);
  reparse(cdn);

  // The page still points at the local copies, never the live origin, and keeps each
  // reference's own cache-buster query (main.js had ?v=7 at the origin).
  const html = tree.get('index.html');
  assert.match(html, /src="\/app\/main\.js\?v=7"/);
  assert.match(html, /src="\/app\/other\.js"/);
  assert.match(html, /_mirror\/external\/cdn\.partner\.example\/lib\.js/);
  assert.doesNotMatch(html, /https:\/\/neutral\.example/);
});

test('build: without restoreOriginHostname every hostname read is untouched', async (t) => {
  const root = await makeRoot(t, 'hostname-off');
  const tree = await build(root, { preset: 'full' });

  assert.equal(tree.get('app/main.js'), MAIN);
  assert.equal(tree.get('app/other.js'), OTHER);
  assert.equal(tree.get('_mirror/external/cdn.partner.example/lib.js'), CDN);
});

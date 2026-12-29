import path from 'node:path';
import { createDefaultAdapters } from './adapters/index.js';
import { MirrorError } from './errors.js';
import { captureSite } from './pipeline/capture/browser.js';
import { assembleMirrorFolder } from './pipeline/build.js';
import { loadRulesFile, normalizeRules } from './rules.js';
import { normalizeBasePath } from './util.js';

export { BuildError, MirrorError, RuleValidationError } from './errors.js';
export { loadRulesFile, normalizeRules } from './rules.js';
export { createDefaultAdapters } from './adapters/index.js';
export { captureSite } from './pipeline/capture/browser.js';
export { assembleMirrorFolder, buildFromCaptureLog } from './pipeline/build.js';

/**
 * Mirror a site to an offline folder.
 *
 * The pipeline is composed explicitly over ports: `cli -> pipeline -> ports ->
 * adapters`, with the domain core depending on nothing outward. Callers may inject
 * a substitute `browser` and/or `store` port (e.g. a capture-log-backed browser in
 * tests); otherwise the default adapters are used.
 *
 * @param {object} options
 * @param {string} options.url          Site URL to mirror.
 * @param {object} [options.rules]      Rule script object (see rules.js).
 * @param {string} [options.preset]     Preset name when no rules/ruleFile is given ('full' | 'minimal').
 * @param {string} [options.ruleFile]   Path to a .json/.mjs/.js rule file (overrides `rules` and `preset`).
 * @param {string} options.outDir       Output folder.
 * @param {string} [options.basePath]   URL base path for generated links (default "/").
 * @param {number} [options.concurrency]
 * @param {function} [options.log]
 * @param {string} [options.chromiumExecutable]
 * @param {string} [options.cacheDir] Persistent HTTP response cache, outside the output tree.
 * @param {object} [options.browser]    Browser engine port (defaults to Playwright/Chromium).
 * @param {object} [options.store]      Store port (defaults to the filesystem).
 * @returns {Promise<object>} build manifest
 */
export async function mirrorSite(options = {}) {
  const { url, outDir, basePath = '/', concurrency = 4, log = () => {}, chromiumExecutable } = options;
  if (!url) throw new MirrorError('mirrorSite requires a site URL');
  if (!outDir) throw new MirrorError('mirrorSite requires an output directory');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new MirrorError(`invalid site URL: ${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MirrorError(`site URL must be http or https: ${url}`);
  }
  parsed.hash = '';
  const inputUrl = parsed.href;
  const origin = parsed.origin;

  let rawRules = options.rules;
  let baseDir = process.cwd();
  if (options.ruleFile) {
    rawRules = await loadRulesFile(options.ruleFile);
    baseDir = path.dirname(path.resolve(options.ruleFile));
  }
  if (!rawRules && options.preset) rawRules = { preset: options.preset };
  if (!rawRules) rawRules = { preset: 'full' };
  const rules = await normalizeRules(rawRules, { baseDir, inputUrl });
  const normalizedBasePath = normalizeBasePath(basePath);
  const resolvedOut = path.resolve(outDir);
  const cacheDir = options.cacheDir && path.resolve(options.cacheDir);
  if (cacheDir) {
    const relative = path.relative(resolvedOut, cacheDir);
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
      throw new MirrorError('cacheDir must be outside the output directory');
    }
  }

  const adapters = createDefaultAdapters();
  const browser = options.browser || adapters.browser;
  const store = options.store || adapters.store;

  const capture = await captureSite({
    browser,
    inputUrl,
    origin,
    rules,
    concurrency,
    log,
    chromiumExecutable,
    cacheDir,
  });
  return assembleMirrorFolder({
    capture,
    inputUrl,
    origin,
    rules,
    outDir: resolvedOut,
    basePath: normalizedBasePath,
    log,
    store,
  });
}

export default mirrorSite;

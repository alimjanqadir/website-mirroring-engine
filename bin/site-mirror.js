#!/usr/bin/env node
import path from 'node:path';
import { Command } from 'commander';
import { BuildError, RuleValidationError, mirrorSite } from '../src/index.js';
import { formatBytes } from '../src/util.js';

const CLI_PRESETS = ['full', 'minimal'];
const PRESET_DESCRIPTIONS = {
  full: 'all resources captured locally',
  minimal: 'images and media stay on origin',
};

const program = new Command();
program
  .name('site-mirror')
  .description('Mirror a website into a portable offline folder.')
  .argument('<url>', 'site URL to mirror')
  .option('-p, --preset <name>', 'mirror scope: full | minimal (default: full)')
  .option('-r, --rules <file>', 'custom rule script (.json, .mjs or .js)')
  .option('-o, --out <dir>', 'output folder', './mirror-out')
  .option('--base-path <path>', 'URL base path used in generated links', '/')
  .option('--concurrency <n>', 'parallel pages crawled', '4')
  .option('--browser <path>', 'Chromium executable path (optional)')
  .option('--cache-dir <dir>', 'revalidate captured GET responses using a persistent cache outside the mirror')
  .option('--quiet', 'only print errors')
  .option('--json', 'print the build manifest as JSON')
  .version('0.1.0');

program.action(async (url, opts) => {
  const log = opts.quiet || opts.json ? () => {} : (msg) => console.log(`[site-mirror] ${msg}`);
  const t0 = Date.now();

  if (opts.preset && opts.rules) {
    console.error('error: use either --preset or --rules, not both.');
    process.exitCode = 2;
    return;
  }
  if (opts.preset && !CLI_PRESETS.includes(opts.preset)) {
    console.error(`error: invalid preset "${opts.preset}". Choose "full" or "minimal".`);
    process.exitCode = 2;
    return;
  }

  const preset = opts.rules ? undefined : opts.preset || 'full';

  try {
    if (preset) log(`preset: ${preset} (${PRESET_DESCRIPTIONS[preset]})`);
    else log(`rules: ${path.resolve(opts.rules)}`);
    log(`mirroring ${url}`);
    const manifest = await mirrorSite({
      url,
      preset,
      ruleFile: opts.rules ? path.resolve(opts.rules) : undefined,
      outDir: path.resolve(opts.out),
      basePath: opts.basePath,
      concurrency: Number(opts.concurrency) || 4,
      log,
      chromiumExecutable: opts.browser,
      cacheDir: opts.cacheDir,
    });
    if (opts.json) {
      console.log(JSON.stringify(manifest, null, 2));
      return;
    }
    if (!opts.quiet) {
      log(
        `done in ${((Date.now() - t0) / 1000).toFixed(1)}s: pages=${manifest.stats.pages} ` +
          `resources=${manifest.stats.resources} xhr=${manifest.stats.xhr} ` +
          `written=${formatBytes(manifest.stats.writtenBytes)}`
      );
      log(`output: ${path.resolve(opts.out)}`);
    }
  } catch (e) {
    if (e instanceof RuleValidationError) {
      console.error(`invalid rule script: ${e.message}`);
      process.exitCode = 2;
      return;
    }
    if (e instanceof BuildError) {
      console.error(`build failed: ${e.message}`);
      process.exitCode = 1;
      return;
    }
    console.error(e && e.stack ? e.stack : String(e));
    process.exitCode = 1;
  }
});

program.parseAsync(process.argv);

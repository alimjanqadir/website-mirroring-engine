/**
 * Phase 6 benchmark — pattern cache on the hot path.
 *
 * `matchUrlPattern` (src/domain/patterns.js) compiles each glob/regex once and
 * memoizes the matcher; matching then runs for every resource and every rewritten
 * reference. This script contrasts the memoized path with a naive baseline that
 * recompiles the matcher on every call and self-checks that both agree.
 *
 * Run: npm run bench
 */
import picomatch from 'picomatch';
import { matchUrlPattern } from '../src/domain/patterns.js';
import { urlInfo } from '../src/domain/url.js';
import { resolveReplacedUrl } from '../src/domain/rules/replace.js';

const ORIGIN = 'https://site.example.com';

const PATTERNS = [
  '**/*.js',
  '**/*.css',
  '/api/**',
  'https://cdn.example.com/**/*.js',
  're:^https://cdn\\.',
  '**/assets/**/*.{png,jpg,webp}',
];

const URLS = [
  `${ORIGIN}/a/b/app.js`,
  `${ORIGIN}/api/v1/items?x=1`,
  'https://cdn.example.com/lib/three.min.js',
  `${ORIGIN}/img/hero.png`,
  `${ORIGIN}/deep/nested/page/index.html`,
  `${ORIGIN}/styles/main.css`,
  'https://cdn.example.com/assets/logo.webp',
  `${ORIGIN}/api/users/42`,
];

const INFOS = URLS.map((u) => urlInfo(u));

/** The same matching logic as `matchUrlPattern`, but never memoized. */
function uncachedMatch(pattern, info) {
  if (pattern.startsWith('re:')) {
    const re = new RegExp(pattern.slice(3));
    return re.test(info.href) || re.test(info.pathWithQuery) || re.test(info.pathname);
  }
  const matcher = picomatch(pattern, { dot: true });
  const fullUrlPattern = pattern.includes('://') || pattern.startsWith('//');
  if (fullUrlPattern) return matcher(info.href);
  if (matcher(info.pathWithQuery) || matcher(info.pathname)) return true;
  return matcher(info.canonical);
}

// Correctness gate: cached and recompiled paths must agree for every pair.
for (const pattern of PATTERNS) {
  for (const info of INFOS) {
    const cached = matchUrlPattern(pattern, info);
    const naive = uncachedMatch(pattern, info);
    if (cached !== naive) {
      throw new Error(`cache mismatch for ${pattern} @ ${info.href}: ${cached} !== ${naive}`);
    }
  }
}

function time(label, fn, iters) {
  for (let i = 0; i < Math.min(iters, 20000); i++) fn(i); // warm-up
  const start = process.hrtime.bigint();
  for (let i = 0; i < iters; i++) fn(i);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { label, ms, ops: Math.round((iters / ms) * 1000) };
}

const ITERS = 200000;

const sweep = (fn) => () => {
  for (const pattern of PATTERNS) for (const info of INFOS) fn(pattern, info);
};

const naive = time('naive    recompile-each', sweep(uncachedMatch), ITERS);
const cached = time('cached   matchUrlPattern', sweep(matchUrlPattern), ITERS);
const fastPath = time(
  'replace  empty fast path',
  () => resolveReplacedUrl(`${ORIGIN}/a/b/app.js`, undefined, { origin: ORIGIN, replace: [] }),
  ITERS
);

const row = (r) =>
  `  ${r.label.padEnd(26)} ${String(Math.round(r.ms)).padStart(7)} ms   ${String(r.ops).padStart(11)} sweeps/s`;

console.log('Pattern cache — hot path');
console.log(`  ${PATTERNS.length} patterns × ${INFOS.length} urls × ${ITERS.toLocaleString('en-US')} sweeps`);
console.log(row(naive));
console.log(row(cached));
console.log(`  speedup (cache vs recompile): ${(naive.ms / cached.ms).toFixed(1)}×`);
console.log(row(fastPath));

import { canonicalPageKey, matchUrlPattern, urlInfo } from '../util.js';
import { resolveReplacedUrl } from '../rules.js';

/**
 * Page-discovery (frontier) logic.
 *
 * Given the links a page exposed, decide which linked pages to enqueue next. Pure
 * apart from the `state`/`queue`/`warnings` accumulators it is handed, so the
 * frontier can be unit-tested without a browser.
 */

export function looksLikePagePath(pathname) {
  const base = pathname.split('/').pop() || '';
  if (!base) return true;
  if (!base.includes('.')) return true;
  return /\.(?:x?html?|php|asp|aspx)$/i.test(base);
}

export function pageAllowed(pages, info) {
  if (!info) return false;
  if (pages.exclude.some((p) => matchUrlPattern(p, info))) return false;
  if (pages.include.length && !pages.include.some((p) => matchUrlPattern(p, info))) return false;
  return true;
}

/**
 * Enqueue links discovered on a page, respecting depth/page limits.
 *
 * @param {object} params
 * @param {string[]} params.links
 * @param {string} params.parentUrl
 * @param {number} params.parentDepth
 * @param {object} params.pages       resolved `rules.pages`
 * @param {string} params.origin
 * @param {Array} params.replace      resolved `rules.replace`
 * @param {{visited:Set,enqueued:Set,truncated:boolean}} params.state
 * @param {Array} params.queue
 * @param {string[]} params.warnings
 */
export function discoverLinks({
  links,
  parentUrl,
  parentDepth,
  pages,
  origin,
  replace,
  state,
  queue,
  warnings,
}) {
  if (!pages.followLinks) return;
  if (parentDepth >= pages.maxDepth) return;
  for (const raw of links) {
    let target = raw;
    try {
      const resolved = resolveReplacedUrl(raw, parentUrl, { origin, replace });
      if (!resolved) continue;
      target = resolved.canonical;
    } catch (e) {
      warnings.push(`link replacement error for ${raw}: ${e.message}`);
      continue;
    }
    const info = urlInfo(target);
    if (!info || info.origin !== origin) continue;
    if (!looksLikePagePath(info.pathname)) continue;
    const key = canonicalPageKey(target);
    if (!key || state.visited.has(key)) continue;
    if (!pageAllowed(pages, info)) continue;
    if (state.enqueued.size >= pages.maxPages) {
      if (!state.truncated) {
        state.truncated = true;
        warnings.push(`page limit reached (maxPages=${pages.maxPages}); extra links were not queued`);
      }
      continue;
    }
    state.visited.add(key);
    state.enqueued.add(key);
    queue.push({ url: target, key, depth: parentDepth + 1 });
  }
}

/** Enqueue the configured seed pages as depth-0 frontier items. */
export function planSeeds({ seeds, pages, origin, state, queue }) {
  for (const seed of seeds) {
    const key = canonicalPageKey(seed);
    if (!key || state.visited.has(key)) continue;
    const info = urlInfo(seed);
    if (!pageAllowed(pages, info)) continue;
    if (state.enqueued.size >= pages.maxPages) break;
    state.visited.add(key);
    state.enqueued.add(key);
    queue.push({ url: seed, key, depth: 0, seed: true });
  }
  return queue;
}

/** Enqueue page URLs found in a sitemap document. */
export function planSitemapEntries({ sitemapText, origin, replace, pages, state, queue }) {
  for (const m of sitemapText.matchAll(/<loc>([^<]+)<\/loc>/gi)) {
    const raw = m[1].trim();
    try {
      const resolved = resolveReplacedUrl(raw, origin, { origin, replace });
      if (!resolved) continue;
      const info = urlInfo(resolved.canonical);
      if (!info || info.origin !== origin) continue;
      if (!looksLikePagePath(info.pathname)) continue;
      const key = canonicalPageKey(resolved.canonical);
      if (!key || state.visited.has(key)) continue;
      if (!pageAllowed(pages, info)) continue;
      if (state.enqueued.size >= pages.maxPages) break;
      state.visited.add(key);
      state.enqueued.add(key);
      queue.push({ url: resolved.canonical, key, depth: 1 });
    } catch {
      /* ignore malformed sitemap entry */
    }
  }
  return queue;
}

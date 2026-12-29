import pLimit from 'p-limit';
import { effectivePolicy, resolveReplacedUrl } from '../../rules.js';
import {
  extractCssUrls,
  extractHtmlUrls,
  extractJsApiPaths,
  extractJsFetchTargets,
  extractJsUrls,
  extractJsonUrls,
  extractManifestUrls,
} from '../../rewrite.js';
import {
  inferTypeFromUrl,
  isCssContent,
  isDataAssetUrl,
  isHtmlContentType,
  isJsonContent,
  urlInfo,
} from '../../util.js';

/**
 * Asset-completion stage.
 *
 * The browser only observes resources a page actually requests. This pass closes the
 * gap: it scans every captured document's markup/style/script for URLs the browser
 * never fetched (e.g. relative asset literals in JS), and captures the ones the
 * resolved config classifies `local`.
 *
 * `session` is the capture session (records, indexes, rules, origin); `request` is a
 * minimal HTTP seam `(url, { timeout }) => { url, status, headers, body }`.
 */
export async function completeAssets(session, request) {
  const candidates = new Map(); // canonical -> { url, type, sourceType, reason }
  const addCandidate = (rawUrl, base, hintType, sourceUrl, forceOther = false, allowDataAsset = false) => {
    let absolute;
    try {
      absolute = new URL(rawUrl, base).href;
    } catch {
      return;
    }
    let resolved;
    try {
      resolved = resolveReplacedUrl(absolute, undefined, { origin: session.origin, replace: session.rules.replace });
    } catch {
      return;
    }
    if (!resolved) return;
    const canonical = resolved.canonical;
    if (session.resourceIndex.has(canonical) || session.resourceIndex.has(resolved.original)) return;
    if (session._attemptedAssets.has(canonical)) return;
    const type = hintType || inferTypeFromUrl(canonical);
    if (!type) return;
    if (type === 'other' && !forceOther && !(allowDataAsset && isDataAssetUrl(canonical))) return;
    if (!candidates.has(canonical)) {
      candidates.set(canonical, {
        url: canonical,
        type,
        sourceUrl: sourceUrl || canonical,
        original: resolved.original,
        synthetic: resolved.synthetic,
      });
    }
  };

  const scanResource = (record) => {
    const url = record.finalUrl || record.canonical;
    if (isCssContent(url, record.contentType)) {
      const text = record.body.toString('utf8');
      for (const u of extractCssUrls(text, url)) addCandidate(u, url, inferTypeFromUrl(u), url);
    } else if (isJsonContent(url, record.contentType)) {
      const text = record.body.toString('utf8');
      for (const u of extractJsonUrls(text, url)) addCandidate(u, url, inferTypeFromUrl(u), url);
    } else if (/javascript|ecmascript/i.test(record.contentType) || /\.m?js$/i.test(url)) {
      const text = record.body.toString('utf8');
      for (const apiPath of extractJsApiPaths(text)) session.apiEndpoints.add(apiPath);
      const bases =
        record.pageUrls && record.pageUrls.size
          ? [...record.pageUrls]
          : [...session.pages.values()].map((p) => p.url);
      // A programmatic `fetch`/`new Request` target is part of the page graph and
      // therefore always local (invariant S2), however the config classifies the
      // URL's file type. Register same-origin fetch targets first so the candidate
      // dedup keeps their `fetch` classification and they are captured even when
      // the runtime request was never observed (e.g. a fetch gated on a GPU adapter).
      for (const fetchTarget of extractJsFetchTargets(text, url, bases)) {
        try {
          if (new URL(fetchTarget).origin !== session.origin) continue;
        } catch {
          continue;
        }
        addCandidate(fetchTarget, url, 'fetch', url);
      }
      for (const u of extractJsUrls(text, url, bases, { includeDataAssets: true })) {
        addCandidate(u, url, inferTypeFromUrl(u), url, false, true);
      }
    } else if (isHtmlContentType(record.contentType)) {
      const text = record.body.toString('utf8');
      for (const u of extractHtmlUrls(text, url)) addCandidate(u, url, inferTypeFromUrl(u), url);
      for (const u of extractManifestUrls(text, url)) addCandidate(u, url, 'other', url, true);
    }
  };

  for (const page of session.pages.values()) {
    for (const u of extractHtmlUrls(page.html, page.url)) addCandidate(u, page.url, inferTypeFromUrl(u), page.url);
    for (const u of extractManifestUrls(page.html, page.url)) addCandidate(u, page.url, 'other', page.url, true);
  }
  for (const record of session.resources) scanResource(record);
  for (const record of session.xhr) scanResource(record);

  const limit = pLimit(Math.min(4, session.concurrency));

  // Retry a transient failure (slow link, dropped connection) before giving up.
  const fetchWithRetry = async (url, timeout) => {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await request(url, { timeout });
      } catch (e) {
        lastError = e;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
      }
    }
    throw lastError;
  };

  for (let round = 0; round < 6 && candidates.size; round++) {
    const batch = [...candidates.values()];
    candidates.clear();
    const newRecords = [];
    await Promise.all(
      batch.map((cand) =>
        limit(async () => {
          if (session._attemptedAssets.has(cand.url)) return;
          session._attemptedAssets.add(cand.url);
          const info = urlInfo(cand.url);
          if (!info) return;
          if (cand.synthetic) {
            try {
              const existing = session.resourceIndex.get(cand.url) || session.resourceIndex.get(cand.original);
              if (existing) return;
              const payload = await session.payloadForRule(cand.synthetic);
              const rec = session.recordResource({
                originalCanonical: cand.original,
                targetCanonical: cand.url,
                rawUrl: cand.original,
                finalUrl: cand.url,
                type: cand.type,
                status: 200,
                headers: { 'content-type': payload.contentType },
                body: payload.buffer,
                method: 'GET',
              });
              if (rec) newRecords.push(rec);
            } catch (e) {
              session.errors.push({ stage: 'asset-completion', url: cand.url, type: cand.type, message: e.message, requiredLocal: true });
            }
            return;
          }
          if (effectivePolicy(session.rules, cand.type, info) !== 'local') return;
          try {
            const existing = session.resourceIndex.get(cand.url) || session.resourceIndex.get(cand.original);
            if (existing) return;
            // Honor the configured timeout (large CDN media over a slow link can take
            // minutes). Retry once so a transient stall does not fail the whole build.
            const timeout = session.rules.pages.timeoutMs;
            const captured = session.xhrIndex.get(`GET ${cand.url}`);
            const resp = captured && captured.status === 200
              ? { ...captured, url: captured.finalUrl }
              : await fetchWithRetry(cand.url, timeout);
            const rec = session.recordResource({
              originalCanonical: cand.original,
              targetCanonical: cand.url,
              rawUrl: cand.original,
              finalUrl: resp.url || cand.url,
              type: cand.type,
              status: resp.status,
              headers: resp.headers,
              body: resp.body,
              method: 'GET',
            });
            if (rec) newRecords.push(rec);
          } catch (e) {
            // A `fetch`-typed candidate exists only because static analysis found a
            // programmatic `fetch(...)`/`new Request(...)` literal (see extractJsFetchTargets).
            // The browser may never have issued it (e.g. a click handler), and such an
            // endpoint can legitimately be un-capturable offline — an auth/OAuth URL that
            // 302s off-origin, for instance. The runtime serves fetch/xhr dynamically and
            // degrades gracefully when a target is absent, so a speculative miss is a
            // warning, not a broken clone. Markup-referenced assets stay fatal (S6): they
            // are statically rewritten and a miss there really does break the page.
            session.errors.push({
              stage: 'asset-completion',
              url: cand.url,
              type: cand.type,
              message: e.message,
              requiredLocal: cand.type === 'fetch' ? false : true,
            });
          }
        })
      )
    );
    for (const rec of newRecords) scanResource(rec);
  }
}

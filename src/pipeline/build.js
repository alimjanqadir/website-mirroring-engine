import path from 'node:path';
import { BuildError } from '../errors.js';
import { applyTransforms, rewriteHtmlText, rewriteResourceContent } from '../rewrite.js';
import { serializeRulesForManifest } from '../rules.js';
import { isStrictOffline } from '../domain/policy.js';
import { buildRuntimeScript } from '../domain/runtime/generate.js';
import { assembleManifest, runtimeVersion } from '../domain/manifest.js';
import {
  allocateXhrPath,
  createPathAllocator,
  preferredPagePath,
  preferredResourcePath,
} from '../domain/paths.js';
import { extensionForContentType, formatBytes, normalizeBasePath, sha1, urlInfo } from '../util.js';
import { validateMirror } from './verify.js';
import { deserializeCaptureLog } from './capture-log.js';

function redirectHtml(targetUrl) {
  const escaped = targetUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="refresh" content="0; url=${escaped}">` +
    `<link rel="canonical" href="${escaped}">` +
    `<title>Redirecting</title></head><body>` +
    `<p>Redirecting to <a href="${escaped}">${escaped}</a></p>` +
    '</body></html>'
  );
}

/**
 * Turn a capture log into a mirror folder.
 *
 * Pure orchestration over the domain path/manifest allocators and the injected
 * {@link StorePort}: allocate deterministic paths, rewrite every text resource,
 * emit the runtime, verify correctness, then commit atomically.
 */
export async function assembleMirrorFolder({
  capture,
  inputUrl,
  origin,
  rules,
  outDir,
  basePath = '/',
  log = () => {},
  store,
}) {
  if (!store) throw new TypeError('assembleMirrorFolder requires a store port');
  basePath = normalizeBasePath(basePath);
  const resolvedOut = path.resolve(outDir);
  const tmpDir = `${resolvedOut}.tmp-${process.pid}-${Date.now()}`;
  const parent = path.dirname(resolvedOut);
  await store.ensureDir(parent);

  // Policy-derived severity (S6): a failure that breaks a `local` promise is fatal;
  // a failure for a resource the config left non-local only degrades to a warning.
  const captureErrors = capture.errors || [];
  const fatalErrors = captureErrors.filter((e) => e.requiredLocal !== false);
  const degradableErrors = captureErrors.filter((e) => e.requiredLocal === false);
  if (fatalErrors.length) {
    throw new BuildError(
      `crawl failed with ${fatalErrors.length} error(s):\n` +
        fatalErrors
          .slice(0, 12)
          .map((e) => `  - ${e.stage || 'request'} ${e.url || ''}: ${e.message}`)
          .join('\n'),
      { errors: fatalErrors }
    );
  }
  if (!capture.pages.length) {
    throw new BuildError(`no pages were mirrored from ${inputUrl}`);
  }
  const buildWarnings = [
    ...(capture.warnings || []),
    ...degradableErrors.map((e) => `degraded (${e.type || 'resource'}) ${e.url || ''}: ${e.message}`),
  ];

  const ctx = {
    origin,
    basePath,
    rules,
    resourceIndex: new Map(),
    pages: new Map(),
    xhr: capture.xhr,
    runtimeSrc: `${basePath}_mirror/runtime.js`,
    strictOffline: isStrictOffline(rules),
  };
  const usedPaths = createPathAllocator(['_mirror/runtime.js', '_mirror/manifest.json']);
  const redirects = [];

  // Allocate paths in a deterministic order (sorted by canonical key) so the same
  // input always produces the same layout, regardless of network arrival order.
  const pages = [...capture.pages.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  // 1) allocate page paths
  for (const page of pages) {
    const preferred = preferredPagePath(page.url);
    page.localPath = usedPaths.take(preferred, (n) => `_mirror/pages/${sha1(page.key)}${n ? '-' + n : ''}.html`);
    ctx.pages.set(page.key, page);
  }
  // redirect aliases (requested URL redirected to a different final URL)
  for (const page of pages) {
    for (const aliasKey of page.redirectAliases) {
      if (aliasKey === page.key) continue;
      const aliasInfo = urlInfo(aliasKey);
      if (!aliasInfo) continue;
      const preferred = preferredPagePath(aliasKey);
      if (preferred === page.localPath) continue;
      const file = usedPaths.take(preferred, (n) => `_mirror/pages/redirect-${sha1(aliasKey)}${n ? '-' + n : ''}.html`);
      // target URL uses the page route form (directory URL for index.html files)
      const targetPath = page.localPath.endsWith('index.html')
        ? basePath + page.localPath.slice(0, -'index.html'.length)
        : basePath + page.localPath;
      redirects.push({ from: aliasKey, file, target: targetPath });
      ctx.pages.set(aliasKey, page);
    }
  }

  // 2) allocate resource paths (deterministic order)
  const resources = [...capture.resources].sort((a, b) =>
    a.canonical < b.canonical ? -1 : a.canonical > b.canonical ? 1 : 0
  );
  for (const record of resources) {
    const preferred = preferredResourcePath(record, origin);
    record.localPath = usedPaths.take(preferred, (n) => {
      let ext = path.extname(new URL(record.canonical).pathname);
      if (!ext) {
        const ctExt = extensionForContentType(record.contentType);
        ext = ctExt && ctExt !== 'bin' ? `.${ctExt}` : '';
      }
      return `_mirror/assets/${sha1(record.canonical).slice(0, 20)}${n ? '-' + n : ''}${ext}`;
    });
    for (const key of record.keys) ctx.resourceIndex.set(key, record);
    if (!ctx.resourceIndex.has(record.canonical)) ctx.resourceIndex.set(record.canonical, record);
  }
  ctx.resources = resources;

  // 3) allocate xhr paths (pure function of the record, so order does not matter)
  for (const record of capture.xhr) {
    record.localPath = allocateXhrPath(record);
  }

  await store.ensureDir(tmpDir);
  try {
    // 4) write resources (rewritten)
    for (const record of resources) {
      const rewritten = rewriteResourceContent({
        body: record.body,
        contentType: record.contentType,
        url: record.finalUrl || record.canonical,
        resourceType: record.type,
        ctx,
        rules,
      });
      record.writtenSize = rewritten.length;
      await store.writeFile(tmpDir, record.localPath, rewritten);
    }

    // 5) write cached XHR/fetch responses
    for (const record of capture.xhr) {
      const rewritten = rewriteResourceContent({
        body: record.body,
        contentType: record.contentType,
        url: record.finalUrl || record.canonical,
        resourceType: record.resourceType,
        ctx,
        rules,
      });
      record.writtenSize = rewritten.length;
      await store.writeFile(tmpDir, record.localPath, rewritten);
    }

    // 6) write HTML pages
    for (const page of pages) {
      const info = urlInfo(page.url);
      let html = page.html;
      if (rules.transforms?.length) {
        html = applyTransforms(html, { ...info, contentType: page.contentType }, 'document', rules, ctx);
      }
      html = rewriteHtmlText(html, page.url, ctx, { mode: 'page' });
      await store.writeFile(tmpDir, page.localPath, Buffer.from(html, 'utf8'));
      page.writtenSize = Buffer.byteLength(html);
    }

    // redirect aliases
    for (const redirect of redirects) {
      await store.writeFile(tmpDir, redirect.file, Buffer.from(redirectHtml(redirect.target), 'utf8'));
    }

    // 7) runtime script
    const runtimeData = {
      version: runtimeVersion([
        ...resources.map((r) => [r.canonical, r.localPath, r.writtenSize]),
        ...pages.map((p) => [p.key, p.localPath]),
        basePath,
      ]),
      origin,
      basePath,
      strictOffline: ctx.strictOffline,
      resources: Object.fromEntries([...ctx.resourceIndex.entries()].map(([k, r]) => [k, r.localPath])),
      xhr: Object.fromEntries(
        capture.xhr.flatMap((r) =>
          [...r.keys].map((k) => [k, { p: r.localPath, s: r.status, ct: r.contentType }])
        )
      ),
      pages: Object.fromEntries([...ctx.pages.entries()].map(([k, p]) => [k, p.localPath])),
    };
    const runtimeScript = buildRuntimeScript(runtimeData);
    await store.writeFile(tmpDir, '_mirror/runtime.js', Buffer.from(runtimeScript, 'utf8'));

    // 8) validate output correctness before committing
    const validation = validateMirror({
      outDir: tmpDir,
      ctx,
      rules,
      origin,
      basePath,
      buildWarnings: buildWarnings,
    });
    if (validation.errors.length) {
      throw new BuildError(
        `mirror validation failed with ${validation.errors.length} error(s):\n` +
          validation.errors
            .slice(0, 20)
            .map((e) => `  - ${e}`)
            .join('\n'),
        { errors: validation.errors, validation }
      );
    }

    // 9) manifest
    const manifest = assembleManifest({
      engineName: 'website-mirroring-engine',
      engineVersion: '0.1.0',
      builtAt: new Date().toISOString(),
      inputUrl,
      origin,
      basePath,
      preset: rules.preset,
      ruleName: rules.name,
      serializedRules: serializeRulesForManifest(rules),
      pages,
      redirects,
      resources,
      xhr: capture.xhr,
      apiEndpoints: capture.apiEndpoints || [],
      decisions: capture.decisions || [],
      warnings: validation.warnings,
      capturedBytes: capture.capturedBytes,
      requestsSeen: capture.requestsSeen,
    });
    await store.writeFile(tmpDir, '_mirror/manifest.json', Buffer.from(JSON.stringify(manifest, null, 1), 'utf8'));

    // 10) commit atomically
    await store.remove(resolvedOut);
    await store.rename(tmpDir, resolvedOut);

    if (manifest.warnings.length) {
      for (const w of manifest.warnings.slice(0, 10)) log(`warning: ${w}`);
    }
    log(
      `built ${manifest.stats.pages} page(s), ${manifest.stats.resources} resource(s), ${manifest.stats.xhr} cached request(s), ` +
        `${formatBytes(manifest.stats.writtenBytes)} -> ${resolvedOut}`
    );
    return manifest;
  } catch (e) {
    await store.remove(tmpDir).catch(() => {});
    throw e;
  }
}

/**
 * Convenience entry point: build a mirror folder directly from a capture log,
 * bypassing the browser. Used for deterministic replay and integration tests.
 */
export async function buildFromCaptureLog(captureLog, { store, ...rest }) {
  const capture = deserializeCaptureLog(captureLog);
  return assembleMirrorFolder({
    capture,
    inputUrl: rest.inputUrl ?? captureLog.inputUrl,
    origin: rest.origin ?? captureLog.origin,
    store,
    ...rest,
  });
}

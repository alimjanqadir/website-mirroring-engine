import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { BuildError } from './errors.js';
import { effectivePolicy, resolveReplacedUrl } from './rules.js';
import { extractAnchorUrls } from './rewrite.js';
import { completeAssets } from './pipeline/capture/assets.js';
import {
  discoverLinks,
  looksLikePagePath,
  pageAllowed,
  planSeeds,
  planSitemapEntries,
} from './pipeline/discover.js';
import { canonicalPageKey, contentTypeOf, isHtmlContentType, isTextContentType, urlInfo } from './util.js';
import { matchesExpectedReplayError, replayRequestKey } from './domain/replay.js';
import { createResponseCache } from './adapters/response-cache.js';

const STATIC_REUSABLE_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'media']);

function mapResourceType(rt) {
  if (rt === 'stylesheet') return 'stylesheet';
  if (rt === 'script') return 'script';
  if (rt === 'image') return 'image';
  if (rt === 'font') return 'font';
  if (rt === 'media') return 'media';
  if (rt === 'fetch') return 'fetch';
  if (rt === 'xhr') return 'xhr';
  if (rt === 'document') return 'document';
  return 'other';
}

function lowerHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) out[k.toLowerCase()] = v;
  return out;
}

function sanitizeFulfillHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const key = k.toLowerCase();
    if (['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'].includes(key)) continue;
    out[key] = v;
  }
  return out;
}

function safeHeaderObject(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const key = k.toLowerCase();
    if (['host', 'content-length', 'connection', 'accept-encoding', 'transfer-encoding', 'keep-alive', 'upgrade'].includes(key)) continue;
    out[key] = v;
  }
  return out;
}

function findBrowserIn(dir) {
  const candidates = [
    'chrome-win64/chrome.exe',
    'chrome-win/chrome.exe',
    'chrome-linux/chrome',
    'chrome-linux64/chrome',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
  ];
  for (const rel of candidates) {
    const full = path.join(dir, rel);
    try {
      if (fs.statSync(full).isFile()) return full;
    } catch {
      /* next */
    }
  }
  return null;
}

export function findChromiumExecutable() {
  const envPath = process.env.MIRROR_CHROMIUM_EXECUTABLE || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (envPath && fs.existsSync(envPath)) return envPath;
  try {
    const expected = chromium.executablePath();
    if (expected && fs.existsSync(expected)) return expected;
  } catch {
    /* ignore */
  }
  const roots = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    roots.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'));
  }
  roots.push(path.join(os.homedir(), '.cache', 'ms-playwright'));
  roots.push(path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'));

  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    const candidates = entries
      .filter((e) => e.isDirectory() && e.name.startsWith('chromium-'))
      .map((e) => path.join(root, e.name))
      .sort()
      .reverse();
    for (const dir of candidates) {
      const exe = findBrowserIn(dir);
      if (exe) return exe;
    }
  }
  return undefined;
}

export class MirrorCrawler {
  constructor({ inputUrl, origin, rules, concurrency = 4, log = () => {}, chromiumExecutable, cacheDir }) {
    this.cache = cacheDir ? createResponseCache(cacheDir) : null;
    this.inputUrl = inputUrl;
    this.origin = origin;
    this.rules = rules;
    this.concurrency = Math.max(1, Number(concurrency) || 4);
    this.log = log;
    this.chromiumExecutable = chromiumExecutable;
    this.pages = new Map();
    this.pageAliases = new Map();
    this.resourceIndex = new Map();
    this.resources = [];
    this.xhrIndex = new Map();
    this.xhr = [];
    this.replay = [];
    this.apiEndpoints = new Set();
    this.clickedLinks = new Set();
    this.clickedCount = 0;
    this.errors = [];
    this.warnings = [];
    this.decisions = [];
    this._decisionKeys = new Set();
    this.requestsSeen = 0;
    this.capturedBytes = 0;
    this._rulePayloads = new Map();
    this._attemptedAssets = new Set();
  }

  // ---- helpers ---------------------------------------------------------------

  accountBytes(oldSize, newSize, urlLabel) {
    const { maxFileBytes, maxTotalBytes } = this.rules.limits || {};
    if (maxFileBytes !== undefined && newSize > maxFileBytes) {
      throw new BuildError(
        `resource exceeds limits.maxFileBytes (${newSize} > ${maxFileBytes}): ${urlLabel}`,
        { url: urlLabel, size: newSize, limit: maxFileBytes }
      );
    }
    const nextTotal = this.capturedBytes - (oldSize || 0) + newSize;
    if (maxTotalBytes !== undefined && nextTotal > maxTotalBytes) {
      throw new BuildError(
        `mirror exceeds limits.maxTotalBytes (${nextTotal} > ${maxTotalBytes}) while capturing ${urlLabel}`,
        { url: urlLabel, total: nextTotal, limit: maxTotalBytes }
      );
    }
    this.capturedBytes = nextTotal;
  }

  /**
   * Record a non-local capture decision (`remote`/`drop`/`passthrough`) so the
   * manifest can account for every reference the mirror deliberately left alone (P6).
   */
  recordDecision(url, type, effect) {
    const key = `${effect} ${type} ${url}`;
    if (this._decisionKeys.has(key)) return;
    this._decisionKeys.add(key);
    this.decisions.push({ url, type, effect });
  }

  async payloadForRule(rule) {
    if (this._rulePayloads.has(rule)) return this._rulePayloads.get(rule);
    let payload;
    if (rule.with.kind === 'body') {
      payload = { buffer: Buffer.from(rule.with.body, 'utf8'), contentType: rule.with.contentType };
    } else if (rule.with.kind === 'file') {
      payload = { buffer: await fs.promises.readFile(rule.with.filePath), contentType: rule.with.contentType };
    } else {
      payload = null;
    }
    this._rulePayloads.set(rule, payload);
    return payload;
  }

  recordResource({ originalCanonical, targetCanonical, rawUrl, finalUrl, type, status, headers, body, method, pageUrl }) {
    const key = targetCanonical || originalCanonical;
    if (!key) return null;
    let record = this.resourceIndex.get(key);
    if (record) {
      if (originalCanonical && !record.keys.has(originalCanonical)) {
        record.keys.add(originalCanonical);
        this.resourceIndex.set(originalCanonical, record);
      }
      if (pageUrl) record.pageUrls.add(pageUrl);
      return record;
    }
    const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body || '');
    const ct = lowerHeaders(headers)['content-type'] || contentTypeOf(new URL(key).pathname);
    this.accountBytes(0, bodyBuf.length, key);
    record = {
      keys: new Set([key]),
      canonical: key,
      originalCanonical: originalCanonical || key,
      rawUrl,
      finalUrl: finalUrl || key,
      status: status || 200,
      contentType: ct,
      headers: lowerHeaders(headers),
      body: bodyBuf,
      type: type || 'other',
      method: method || 'GET',
      pageUrls: new Set(pageUrl ? [pageUrl] : []),
      localPath: null,
    };
    if (originalCanonical && originalCanonical !== key) {
      record.keys.add(originalCanonical);
      this.resourceIndex.set(originalCanonical, record);
    }
    this.resourceIndex.set(key, record);
    this.resources.push(record);
    return record;
  }

  recordXhr({ originalCanonical, targetCanonical, rawUrl, finalUrl, method, resourceType, status, headers, body }) {
    const m = (method || 'GET').toUpperCase();
    const origKey = `${m} ${originalCanonical}`;
    const targetKey = `${m} ${targetCanonical || originalCanonical}`;
    let record = this.xhrIndex.get(origKey) || this.xhrIndex.get(targetKey);
    const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body || '');
    const lower = lowerHeaders(headers);
    const ct = lower['content-type'] || 'application/octet-stream';
    if (record) {
      this.accountBytes(record.body.length, bodyBuf.length, originalCanonical);
      record.body = bodyBuf;
      record.status = status || 200;
      record.headers = lower;
      record.contentType = ct;
      record.finalUrl = finalUrl || record.finalUrl;
      for (const k of [origKey, targetKey]) {
        if (!record.keys.has(k)) record.keys.add(k);
        this.xhrIndex.set(k, record);
      }
      return record;
    }
    this.accountBytes(0, bodyBuf.length, originalCanonical);
    record = {
      keys: new Set([origKey, targetKey]),
      canonical: originalCanonical,
      targetCanonical: targetCanonical || originalCanonical,
      url: originalCanonical,
      rawUrl,
      finalUrl: finalUrl || targetCanonical || originalCanonical,
      method: m,
      resourceType: resourceType || 'fetch',
      status: status || 200,
      contentType: ct,
      headers: lower,
      body: bodyBuf,
      localPath: null,
    };
    this.xhrIndex.set(origKey, record);
    this.xhrIndex.set(targetKey, record);
    this.xhr.push(record);
    return record;
  }

  recordPage({ requestedKey, finalUrl, status, headers, body }) {
    const finalKey = canonicalPageKey(finalUrl) || requestedKey;
    if (!finalKey) return null;
    const lower = lowerHeaders(headers);
    const ct = lower['content-type'] || 'text/html; charset=utf-8';
    if (status >= 400) {
      this.warnings.push(`page ${finalUrl} returned HTTP ${status}; skipped`);
      return null;
    }
    if (!isHtmlContentType(ct)) {
      this.warnings.push(`page ${finalUrl} is not HTML (${ct}); skipped`);
      return null;
    }
    const html = Buffer.isBuffer(body) ? body.toString('utf8') : String(body || '');
    let record = this.pages.get(finalKey);
    if (!record) {
      this.accountBytes(0, Buffer.byteLength(html), finalKey);
      record = {
        key: finalKey,
        url: finalUrl,
        requestedKey,
        status,
        contentType: ct,
        headers: lower,
        html,
        body: Buffer.from(html, 'utf8'),
        redirectAliases: new Set(),
      };
      this.pages.set(finalKey, record);
    }
    if (requestedKey && requestedKey !== finalKey) {
      record.redirectAliases.add(requestedKey);
      this.pageAliases.set(requestedKey, record);
    }
    return record;
  }

  async fetchViaContext(targetUrl, req, conditional) {
    const method = req.method().toUpperCase();
    const headers = safeHeaderObject(req.headers());
    const data = method === 'GET' || method === 'HEAD' ? undefined : req.postDataBuffer() || undefined;
    return this.context.request.fetch(targetUrl, {
      method,
      headers: { ...headers, ...conditional },
      data,
      timeout: this.rules.pages.timeoutMs,
      maxRedirects: 8,
      failOnStatusCode: false,
    });
  }

  async request(url, method, headers, fetchResponse) {
    const load = async (conditions) => {
      const resp = await fetchResponse(conditions);
      try {
        return { url: resp.url(), status: resp.status(), headers: lowerHeaders(resp.headers()), body: await resp.body() };
      } finally {
        await resp.dispose();
      }
    };
    if (!this.cache || (await this.context.cookies(url)).length) return load({});
    return this.cache.fetch(url, method, headers, load);
  }

  get(url, method = 'GET', timeout = this.rules.pages.timeoutMs) {
    return this.request(url, method, {}, (headers) => this.context.request.fetch(url, {
      method, headers, timeout, maxRedirects: 8, failOnStatusCode: false,
    }));
  }

  async waitSettle(state, quietMs, timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (state.inflight === 0 && Date.now() - state.lastActivity >= quietMs) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  makeRouteHandler(page, state) {
    return async (route) => {
      const req = route.request();
      const rawUrl = req.url();
      const rt = req.resourceType();
      const method = req.method().toUpperCase();
      if (!/^https?:/i.test(rawUrl)) {
        try {
          await route.continue();
        } catch {
          /* ignore */
        }
        return;
      }
      if (rt === 'eventsource' || rt === 'websocket') {
        if (!this.warnings.includes(`streaming request not mirrored: ${rawUrl}`)) {
          this.warnings.push(`streaming request not mirrored: ${rawUrl}`);
        }
        try {
          await route.continue();
        } catch {
          /* ignore */
        }
        return;
      }
      this.requestsSeen += 1;
      const type = mapResourceType(rt);
      let currentPageUrl = null;
      try {
        const pu = page.url();
        if (/^https?:/i.test(pu)) currentPageUrl = pu;
      } catch {
        /* ignore */
      }
      let isMainDoc = false;
      if (rt === 'document') {
        try {
          isMainDoc = req.isNavigationRequest() && req.frame() === page.mainFrame();
        } catch {
          isMainDoc = false;
        }
      }
      let resolved;
      try {
        resolved = resolveReplacedUrl(rawUrl, undefined, { origin: this.origin, replace: this.rules.replace });
      } catch (e) {
        this.errors.push({ stage: 'request', url: rawUrl, type, message: e.message });
        try {
          await route.abort();
        } catch {
          /* ignore */
        }
        return;
      }
      if (!resolved) {
        try {
          await route.continue();
        } catch {
          /* ignore */
        }
        return;
      }

      const originalCanonical = resolved.original;
      const syntheticRule = resolved.synthetic;

      if (syntheticRule) {
        try {
          const payload = await this.payloadForRule(syntheticRule);
          const headers = { 'content-type': payload.contentType };
          if (isMainDoc) {
            state.doc = {
              requestedKey: canonicalPageKey(rawUrl),
              finalUrl: rawUrl,
              status: 200,
              headers,
              body: payload.buffer,
            };
          } else if (type === 'fetch' || type === 'xhr') {
            this.recordXhr({
              originalCanonical,
              targetCanonical: resolved.canonical,
              rawUrl,
              finalUrl: rawUrl,
              method,
              resourceType: type,
              status: 200,
              headers,
              body: payload.buffer,
            });
          } else {
            this.recordResource({
              originalCanonical,
              targetCanonical: resolved.canonical,
              rawUrl,
              finalUrl: rawUrl,
              type,
              status: 200,
              headers,
              body: payload.buffer,
              method,
              pageUrl: currentPageUrl,
            });
          }
          state.lastActivity = Date.now();
          await route.fulfill({ status: 200, headers, body: payload.buffer });
        } catch (e) {
          this.errors.push({ stage: 'request', url: rawUrl, type, message: e.message, requiredLocal: true });
          try {
            await route.abort();
          } catch {
            /* ignore */
          }
        }
        return;
      }

      const targetInfo = urlInfo(resolved.canonical);
      const action = effectivePolicy(this.rules, type, targetInfo);
      if (action === 'remote' || !targetInfo) {
        if (action === 'remote' && targetInfo) this.recordDecision(resolved.canonical, type, 'remote');
        try {
          if (action === 'remote' && this.rules.pages.skipRemoteMedia && ['image', 'media'].includes(type)) {
            await route.abort();
          } else await route.continue();
        } catch {
          /* ignore */
        }
        return;
      }

      if (!isMainDoc && method === 'GET' && STATIC_REUSABLE_TYPES.has(type)) {
        const existing = this.resourceIndex.get(resolved.canonical) || this.resourceIndex.get(originalCanonical);
        if (existing) {
          try {
            await route.fulfill({
              status: existing.status,
              headers: sanitizeFulfillHeaders(existing.headers),
              body: existing.body,
            });
          } catch {
            /* ignore */
          }
          state.lastActivity = Date.now();
          return;
        }
      }

      state.inflight += 1;
      state.lastActivity = Date.now();
      let resp;
      let body;
      try {
        // A mirror walks hundreds of live requests; transient resets and stalls are
        // routine. Retry a couple of times with backoff before declaring a resource
        // un-capturable, so one flaky connection does not fail the whole build.
        for (let attempt = 0; ; attempt++) {
          try {
            const requestHeaders = this.cache ? await req.allHeaders() : {};
            const target = resolved.canonical !== originalCanonical ? resolved.canonical : rawUrl;
            resp = await this.request(target, method, requestHeaders, (conditions) =>
              resolved.canonical !== originalCanonical
                ? this.fetchViaContext(target, req, conditions)
                : route.fetch({
                  ...(Object.keys(conditions).length ? { headers: { ...safeHeaderObject(req.headers()), ...conditions } } : {}),
                  timeout: this.rules.pages.timeoutMs, maxRedirects: 8,
                }));
            break;
          } catch (e) {
            if (attempt >= 2) throw e;
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            state.lastActivity = Date.now();
          }
        }
        body = resp.body;
      } catch (e) {
        this.errors.push({ stage: 'request', url: rawUrl, type, message: e.message, requiredLocal: action === 'local' });
        try {
          await route.abort();
        } catch {
          /* ignore */
        }
        state.inflight -= 1;
        state.lastActivity = Date.now();
        return;
      }

      try {
        const { status, headers } = resp;
        const finalUrl = resp.url || resolved.canonical;
        if (isMainDoc) {
          state.doc = {
            requestedKey: canonicalPageKey(rawUrl),
            finalUrl,
            status,
            headers,
            body,
          };
        } else if (type === 'fetch' || type === 'xhr') {
          this.recordXhr({
            originalCanonical,
            targetCanonical: resolved.canonical,
            rawUrl,
            finalUrl,
            method,
            resourceType: type,
            status,
            headers,
            body,
          });
        } else {
          this.recordResource({
            originalCanonical,
            targetCanonical: resolved.canonical,
            rawUrl,
            finalUrl,
            type,
            status,
            headers,
            body,
            method,
            pageUrl: currentPageUrl,
          });
        }
        const noBody = status === 204 || status === 304;
        await route.fulfill({
          status,
          headers: sanitizeFulfillHeaders(headers),
          ...(noBody ? {} : { body }),
        });
      } catch (e) {
        this.errors.push({ stage: 'capture', url: rawUrl, type, message: e.message, requiredLocal: action === 'local' });
        try {
          await route.abort();
        } catch {
          /* ignore */
        }
      } finally {
        state.inflight -= 1;
        state.lastActivity = Date.now();
      }
    };
  }

  async crawlPage(context, item) {
    const page = await context.newPage();
    page.on('dialog', async (dialog) => {
      try {
        if (dialog.type() === 'prompt') await dialog.accept(dialog.defaultValue() || 'mirror');
        else await dialog.dismiss();
      } catch {
        /* ignore */
      }
    });
    const state = { inflight: 0, lastActivity: Date.now(), doc: null };
    const handler = this.makeRouteHandler(page, state);
    await page.route('**/*', handler);
    let gotoError = null;
    try {
      await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: this.rules.pages.timeoutMs });
    } catch (e) {
      gotoError = e.message;
    }
    const settleTimeout = Math.min(15000, this.rules.pages.timeoutMs);
    await this.waitSettle(state, this.rules.pages.settleMs, settleTimeout);
    if (this.rules.pages.scroll && state.doc) {
      try {
        await page.evaluate(
          `async () => {
            const h = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0);
            const steps = 8;
            for (let i = 1; i <= steps; i++) {
              window.scrollTo(0, Math.floor(h * i / steps));
              await new Promise((r) => setTimeout(r, 90));
            }
            window.scrollTo(0, 0);
          }`
        );
        await this.waitSettle(state, Math.max(200, this.rules.pages.settleMs), Math.min(8000, this.rules.pages.timeoutMs));
      } catch {
        /* ignore */
      }
    }
    let renderedLinks = [];
    try {
      renderedLinks = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a[href], area[href]')).map((a) => a.href)
      );
    } catch {
      /* ignore */
    }
    const pageDoc = state.doc;
    if (this.rules.pages.exploreLinks && pageDoc) {
      try {
        await this.exploreLinksForPage(page, state, item);
      } catch (e) {
        this.warnings.push(`link exploration failed for ${item.url}: ${e.message}`);
      }
    }
    try {
      await page.close();
    } catch {
      /* ignore */
    }

    if (gotoError && !pageDoc) {
      const alreadyReported = this.errors.some((e) => e.url === item.url || e.url === item.key);
      if (!alreadyReported) {
        this.errors.push({ stage: 'page', url: item.url, message: gotoError });
      }
      return { links: [], page: null };
    }
    if (!pageDoc) return { links: [], page: null };

    const pageRecord = this.recordPage({
      requestedKey: item.key || canonicalPageKey(item.url),
      finalUrl: pageDoc.finalUrl,
      status: pageDoc.status,
      headers: pageDoc.headers,
      body: pageDoc.body,
    });
    if (!pageRecord) return { links: [], page: null };
    const rawLinks = extractAnchorUrls(pageRecord.html, pageDoc.finalUrl);
    return { links: [...rawLinks, ...renderedLinks], page: pageRecord };
  }

  async exploreLinksForPage(page, state, item) {
    if (this.clickedCount >= this.rules.pages.maxClickLinks) return;
    let hrefs = [];
    try {
      hrefs = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a[href]'))
          .filter((a) => !a.hasAttribute('download') && (!a.target || a.target === '_self'))
          .map((a) => a.href)
      );
    } catch {
      return;
    }
    let currentBase = '';
    try {
      const cu = new URL(page.url());
      cu.hash = '';
      currentBase = cu.href;
    } catch {
      currentBase = '';
    }
    const targets = [];
    const seen = new Set();
    for (const h of hrefs) {
      let info;
      try {
        info = urlInfo(h);
      } catch {
        continue;
      }
      if (!info || info.origin !== this.origin) continue;
      if (!pageAllowed(this.rules.pages, info)) continue;
      let base = h;
      let hash = '';
      try {
        const u = new URL(h);
        hash = u.hash;
        u.hash = '';
        base = u.href;
      } catch {
        continue;
      }
      // Skip a pure self-link (same page, no fragment) but keep distinct fragment
      // anchors: click-only handlers on the same route often hang off such links.
      if (!hash && base === currentBase) continue;
      const key = h;
      if (seen.has(key) || this.clickedLinks.has(key)) continue;
      seen.add(key);
      targets.push({ href: h, key });
    }
    for (const t of targets) {
      if (this.clickedCount >= this.rules.pages.maxClickLinks) break;
      if (this.clickedLinks.has(t.key)) continue;
      let atStart = false;
      try {
        atStart = canonicalPageKey(page.url()) === canonicalPageKey(item.url);
      } catch {
        atStart = false;
      }
      if (!atStart) {
        try {
          await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: this.rules.pages.timeoutMs });
          await this.waitSettle(state, Math.min(200, this.rules.pages.settleMs), Math.min(5000, this.rules.pages.timeoutMs));
        } catch {
          continue;
        }
      }
      const beforeUrl = page.url();
      const beforeXhr = this.xhr.length;
      const beforeResources = this.resources.length;
      let clicked = false;
      try {
        clicked = await page.evaluate((href) => {
          const a = Array.from(document.querySelectorAll('a[href]')).find(
            (x) => x.href === href && (!x.target || x.target === '_self') && !x.hasAttribute('download')
          );
          if (!a) return false;
          a.click();
          return true;
        }, t.href);
      } catch {
        clicked = false;
      }
      if (!clicked) continue;
      this.clickedCount += 1;
      await this.waitSettle(state, Math.min(400, this.rules.pages.settleMs), Math.min(5000, this.rules.pages.timeoutMs));
      await new Promise((r) => setTimeout(r, Math.min(350, Math.max(80, this.rules.pages.settleMs))));
      const changed =
        page.url() !== beforeUrl || this.xhr.length > beforeXhr || this.resources.length > beforeResources;
      if (changed) this.clickedLinks.add(t.key);
    }
  }

  enqueueLinks(links, parentDepth, parentUrl, queue, state) {
    discoverLinks({
      links,
      parentUrl,
      parentDepth,
      pages: this.rules.pages,
      origin: this.origin,
      replace: this.rules.replace,
      state,
      queue,
      warnings: this.warnings,
    });
  }

  async crawl() {
    const executablePath = this.chromiumExecutable || findChromiumExecutable();
    const launchOptions = {
      headless: true,
      // Enable hardware/software GPU rendering (SwiftShader fallback) so pages
      // that gate their work — and their network requests — on a successful GPU
      // adapter still run to completion during capture. Otherwise such a runtime
      // fetch is never observed and its resources are missed (invariant S2).
      // Generic Chromium capability flags; they do not depend on any site.
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--enable-unsafe-webgpu',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
      ],
    };
    if (executablePath) launchOptions.executablePath = executablePath;
    const browser = await chromium.launch(launchOptions);
    try {
      this.context = await browser.newContext({
        locale: 'en-US',
        timezone_id: 'UTC',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        viewport: { width: 1366, height: 900 },
        serviceWorkers: 'block',
      });

      const queue = [];
      const state = { visited: new Set(), enqueued: new Set(), truncated: false };
      planSeeds({ seeds: this.rules.pages.seeds, pages: this.rules.pages, origin: this.origin, state, queue });
      if (!queue.length) {
        throw new BuildError('no valid seed pages to crawl (check pages.seeds / pages.include / pages.exclude)');
      }

      let active = 0;
      const worker = async () => {
        for (;;) {
          if (queue.length === 0) {
            if (active === 0) return;
            await new Promise((r) => setTimeout(r, 25));
            continue;
          }
          const item = queue.shift();
          active += 1;
          try {
            const result = await this.crawlPage(this.context, item);
            if (result.page && result.page.key !== item.key) {
              state.visited.add(result.page.key);
            }
            this.enqueueLinks(result.links, item.depth, item.url, queue, state);
          } catch (e) {
            this.errors.push({ stage: 'page', url: item.url, message: e.message });
          } finally {
            active -= 1;
          }
        }
      };
      await Promise.all(Array.from({ length: this.concurrency }, () => worker()));

      if (this.rules.pages.sitemap) {
        await this.crawlSitemap(queue, state);
        if (queue.length) {
          const worker2 = async () => {
            for (;;) {
              if (queue.length === 0) {
                if (active === 0) return;
                await new Promise((r) => setTimeout(r, 25));
                continue;
              }
              const item = queue.shift();
              active += 1;
              try {
                const result = await this.crawlPage(this.context, item);
                this.enqueueLinks(result.links, item.depth, item.url, queue, state);
              } catch (e) {
                this.errors.push({ stage: 'page', url: item.url, message: e.message });
              } finally {
                active -= 1;
              }
            }
          };
          await Promise.all(Array.from({ length: this.concurrency }, () => worker2()));
        }
      }

      await this.completeAssets();
      // The build gate will report fatal capture errors. Do not start an expensive
      // replay harvest for a capture that can never be published.
      if (!this.errors.some((error) => error.requiredLocal !== false)) await this.harvestReplay();
      if (this.cache) this.log(`response cache: ${JSON.stringify(this.cache.stats)}`);

      return {
        pages: [...this.pages.values()],
        pageAliases: this.pageAliases,
        resources: this.resources,
        xhr: this.xhr,
        replay: this.replay,
        apiEndpoints: [...this.apiEndpoints].sort(),
        decisions: this.decisions,
        errors: this.errors,
        warnings: this.warnings,
        requestsSeen: this.requestsSeen,
        capturedBytes: this.capturedBytes,
      };
    } finally {
      try {
        await this.context?.close();
      } catch {
        /* ignore */
      }
      await browser.close();
    }
  }

  async crawlSitemap(queue, state) {
    try {
      const resp = await this.get(`${this.origin}/sitemap.xml`, 'GET', Math.min(20000, this.rules.pages.timeoutMs));
      if (resp.status !== 200) return;
      const text = resp.body.toString('utf8');
      planSitemapEntries({
        sitemapText: text,
        origin: this.origin,
        replace: this.rules.replace,
        pages: this.rules.pages,
        state,
        queue,
      });
    } catch {
      /* sitemap is optional */
    }
  }

  // ---- asset completion ------------------------------------------------------

  async completeAssets() {
    return completeAssets(this, (url, { timeout }) => this.get(url, 'GET', timeout));
  }

  // ---- replay bundle harvest ------------------------------------------------

  /**
   * Every captured body that is text, so a `discover.links` regex can be applied
   * uniformly to pages, static resources and cached requests.
   */
  *capturedTexts() {
    for (const page of this.pages.values()) if (page.html) yield page.html;
    for (const record of this.resources) {
      if (isTextContentType(record.contentType)) yield record.body.toString('utf8');
    }
    for (const record of this.xhr) {
      if (isTextContentType(record.contentType)) yield record.body.toString('utf8');
    }
  }

  /** Fill a replay URL template, replacing `{id}` with the discovered id. */
  applyReplayTemplate(template, id) {
    return template.replace(/\{id\}/g, encodeURIComponent(id));
  }

  /**
   * Compile a whole family of detail requests into one replay bundle (spec: `replay`).
   *
   * A site with thousands of same-template detail routes (e.g. `/game/<id>`) requests a
   * per-id endpoint when the page renders. Instead of rendering every route, discover the
   * ids from links already present on the mirrored pages, fetch each request once, and hand
   * the responses back to the build so it can fold them into a single local bundle the
   * runtime replays — no detail page is captured.
   */
  async harvestReplay() {
    const replay = this.rules.replay;
    if (!replay || !replay.requests.length) return;
    for (const [familyIndex, family] of replay.requests.entries()) {
      const ids = new Set(family.ids);
      if (family.catalog) {
        const { url, collection, field } = family.catalog;
        const target = new URL(url, this.origin);
        const record = [...this.xhr, ...this.resources].find((r) => {
          const u = new URL(r.canonical);
          return u.origin === target.origin && u.pathname === target.pathname && (!target.search || u.search === target.search);
        });
        const rows = record && JSON.parse(record.body)[collection];
        if (!Array.isArray(rows)) throw new BuildError(`missing replay catalog collection ${url}: ${collection}`);
        for (const row of rows) {
          if (family.catalog.whenTruthy && !row[family.catalog.whenTruthy]) continue;
          if (typeof row[field] !== 'string' || !row[field]) throw new BuildError(`missing ${field} in ${url}: ${collection}`);
          ids.add(row[field]);
        }
      }
      if (family.linksSrc) {
        const re = new RegExp(family.linksSrc, 'g');
        for (const text of this.capturedTexts()) {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(text)) !== null) {
            const id = m[1] !== undefined ? m[1] : m[0];
            if (id) ids.add(id);
            if (re.lastIndex === m.index) re.lastIndex += 1;
          }
        }
      }
      const targets = new Set();
      for (const id of ids) {
        const filled = this.applyReplayTemplate(family.urlTemplate, id);
        if (filled) targets.add(filled);
      }
      for (const url of family.urls) targets.add(url);
      const ordered = [...targets].filter(Boolean).sort();
      const seenKeys = new Set();
      const unique = [];
      for (const raw of ordered) {
        let url;
        try {
          url = new URL(raw, this.origin).href;
        } catch {
          continue;
        }
        const key = replayRequestKey(family.method, url, family.keyParams);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        unique.push({ url, key });
      }
      // Fetch the family concurrently: it can hold thousands of ids, and a sequential
      // loop would make the feature unusable on exactly the sites it targets.
      const workers = Math.min(this.concurrency, unique.length);
      this.log(`replay ${family.id}: ${unique.length} requests`);
      if (this.cache) this.log(`response cache so far: ${JSON.stringify(this.cache.stats)}`);
      let cursor = 0;
      let completed = 0;
      const fetchOne = async () => {
        while (cursor < unique.length) {
          const { url, key } = unique[cursor++];
          let resp;
          let expectedError;
          try {
            for (let attempt = 0; ; attempt++) {
              try {
                resp = await this.get(url, family.method);
                expectedError = matchesExpectedReplayError(family.expectedError, resp);
                if (expectedError || resp.status < 500 || attempt >= 2 || family.method !== 'GET') break;
              } catch (err) {
                if (attempt >= 2 || family.method !== 'GET') throw err;
              }
              await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
            }
          } catch (e) {
            throw new BuildError(`replay harvest failed for ${url}: ${e.message}`);
          }
          if (expectedError) {
            this.warnings.push(`replay ${family.id}: preserved expected HTTP ${resp.status} for ${url}`);
          } else if (resp.status >= 400 && ![404, 410].includes(resp.status)) {
            throw new BuildError(`replay harvest got HTTP ${resp.status} for ${url}`);
          }
          const { body, status, headers } = resp;
          this.accountBytes(0, body.length, url);
          this.replay.push({
            familyIndex,
            key,
            url,
            method: family.method,
            status,
            contentType: headers['content-type'] || 'application/json; charset=utf-8',
            headers,
            body,
          });
          completed++;
          if (completed % 250 === 0 || completed === unique.length) {
            this.log(`replay ${family.id}: ${completed}/${unique.length}`);
          }
        }
      };
      await Promise.all(Array.from({ length: workers }, fetchOne));
    }
  }
}

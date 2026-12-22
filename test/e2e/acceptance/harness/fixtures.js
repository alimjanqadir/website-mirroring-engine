import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { mirrorSite } from '../../../../src/index.js';
import { CONTEXT_OPTIONS } from './context.js';
import { INTERACTION_INIT_SCRIPT, waitForQuiescence } from './interaction.js';
import { startStaticServer } from './static-server.js';

const TMP_ROOT = path.resolve('.tmp-tests', 'e2e');

// Minimal preset keeps images and media remote; everything else must stay local.
const MINIMAL_REMOTE_TYPES = new Set(['image', 'media']);

function instrumentPage(page) {
  const audit = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    badResponses: [],
    requests: [],
    externalAllowed: [],
    externalBlocked: [],
    lastNetworkAt: Date.now(),
  };

  const markNetwork = () => {
    audit.lastNetworkAt = Date.now();
  };

  page.on('console', (message) => {
    if (message.type() === 'error') audit.consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => audit.pageErrors.push(String(error)));
  page.on('request', (request) => {
    markNetwork();
    audit.requests.push({
      url: request.url(),
      method: request.method(),
      resourceType: request.resourceType(),
    });
  });
  page.on('response', () => markNetwork());
  page.on('requestfinished', () => markNetwork());
  page.on('requestfailed', (request) => {
    markNetwork();
    audit.failedRequests.push({
      url: request.url(),
      resourceType: request.resourceType(),
      error: request.failure()?.errorText ?? 'unknown',
    });
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      audit.badResponses.push({ url: response.url(), status: response.status() });
    }
  });

  return audit;
}

async function openTrackedPage(browser, url, { preset, mirrorOrigin, site } = {}) {
  const context = await browser.newContext(CONTEXT_OPTIONS);
  await context.addInitScript(INTERACTION_INIT_SCRIPT);
  const page = await context.newPage();
  const audit = instrumentPage(page);

  if (mirrorOrigin) {
    await context.route('**/*', async (route) => {
      const request = route.request();
      const requestUrl = request.url();
      if (requestUrl.startsWith(mirrorOrigin)) return route.continue();

      const resourceType = request.resourceType();
      if (preset === 'minimal' && MINIMAL_REMOTE_TYPES.has(resourceType)) {
        audit.externalAllowed.push({ url: requestUrl, resourceType });
        return route.continue();
      }

      audit.externalBlocked.push({ url: requestUrl, resourceType });
      return route.abort();
    });
  }

  for (const proxy of site?.onlineProxy ?? []) {
    await context.route(proxy.pattern, async (route) => {
      try {
        const response = await context.request.get(proxy.url);
        const headers = {};
        for (const name of ['content-type', 'cache-control']) {
          const value = response.headers()[name];
          if (value) headers[name] = value;
        }
        await route.fulfill({ status: response.status(), headers, body: await response.body() });
      } catch {
        await route.abort();
      }
    });
  }

  const response = await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
  await waitForQuiescence(page, { audit, quietMs: 500, timeoutMs: 8000 });

  return { context, page, audit, response };
}

export const test = base.extend({
  preset: ['full', { option: true }],
  site: [null, { option: true }],

  mirror: async ({ preset, site }, use) => {
    if (!site?.url) throw new Error('site fixture option is required');

    await fsp.mkdir(TMP_ROOT, { recursive: true });
    const tmpDir = await fsp.mkdtemp(path.join(TMP_ROOT, `${site.id}-${preset}-`));
    const outDir = path.join(tmpDir, 'mirror');
    const logs = [];
    let server;

    try {
      const manifest = await mirrorSite({
        url: site.url,
        rules: { ...(site.mirror ?? {}), preset },
        outDir,
        concurrency: 1,
        log: (message) => logs.push(message),
      });

      server = await startStaticServer(outDir);
      await use({
        preset,
        outDir,
        logs,
        manifest,
        site,
        origin: server.origin,
        sitePath: new URL(site.url).pathname,
      });
    } finally {
      await server?.close();
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  },

  online: async ({ browser, site }, use) => {
    const tracked = await openTrackedPage(browser, site.url, { site });
    try {
      await use(tracked);
    } finally {
      await tracked.context.close();
    }
  },

  mirrorPage: async ({ browser, mirror }, use) => {
    const tracked = await openTrackedPage(browser, mirror.origin + mirror.sitePath, {
      preset: mirror.preset,
      mirrorOrigin: mirror.origin,
      site: mirror.site,
    });
    try {
      await use(tracked);
    } finally {
      await tracked.context.close();
    }
  },
});

export { expect };

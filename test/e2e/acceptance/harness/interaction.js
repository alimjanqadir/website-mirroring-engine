import { createHash } from 'node:crypto';

export const INTERACTION_INIT_SCRIPT = `
(() => {
  if (window.__e2eInteractions) return;
  const state = { events: [], routes: [] };
  const summarize = (el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || null,
    text: String(el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
  });
  for (const type of ['click', 'pointerdown', 'input', 'change', 'submit', 'keydown']) {
    window.addEventListener(type, (event) => {
      const target = event.target && event.target.nodeType === 1
        ? event.target.closest('a,button,input,select,textarea,label,summary,[role],[onclick]')
        : null;
      state.events.push({ type, target: target ? summarize(target) : null });
    }, true);
  }
  for (const key of ['pushState', 'replaceState']) {
    const original = history[key];
    history[key] = function (data, title, url) {
      try {
        state.routes.push({
          type: key,
          url: url == null ? location.href : new URL(String(url), location.href).href,
        });
      } catch {}
      return original.apply(this, arguments);
    };
  }
  window.addEventListener('popstate', () => state.routes.push({ type: 'popstate', url: location.href }));
  window.addEventListener('hashchange', () => state.routes.push({ type: 'hashchange', url: location.href }));
  window.__e2eInteractions = {
    reset() {
      state.events.length = 0;
      state.routes.length = 0;
    },
    snapshot() {
      return { events: state.events.slice(), routes: state.routes.slice() };
    },
  };
})();
`;

const INTERACTIVE_SELECTOR =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, ' +
  '[role="button"], [role="tab"], [role="menuitem"], [role="link"], [onclick]';

export async function discoverAffordances(page, pageUrl) {
  return page.evaluate(
    ({ selector, currentUrl }) => {
      const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
      const isVisible = (el) => {
        if (el.disabled) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        if (el.closest('[aria-hidden="true"]')) return false;
        return true;
      };

      for (const old of document.querySelectorAll('[data-e2e-action]')) {
        old.removeAttribute('data-e2e-action');
      }

      const current = new URL(currentUrl);
      const seen = new Set();
      const out = [];
      let index = 0;

      for (const el of document.querySelectorAll(selector)) {
        if (!isVisible(el)) continue;

        const tag = el.tagName.toLowerCase();
        const type = (el.getAttribute('type') || '').toLowerCase();
        const role = el.getAttribute('role') || '';
        const label = normalizeText(
          el.getAttribute('aria-label') ||
            el.textContent ||
            el.getAttribute('title') ||
            el.getAttribute('value') ||
            el.getAttribute('placeholder') ||
            el.getAttribute('alt') ||
            ''
        ).slice(0, 120);

        let kind = 'control';
        let href = null;
        let resolved = null;
        let targetPath = null;
        let targetSearch = '';
        const targetAttr = el.getAttribute('target') || null;

        if (tag === 'a' && el.hasAttribute('href')) {
          href = el.getAttribute('href');
          if (href && href.trim() !== '' && !/^(javascript:|#)/i.test(href.trim())) {
            try {
              resolved = new URL(href, currentUrl);
              kind = resolved.origin === current.origin ? 'navigation' : 'external';
              targetPath = resolved.pathname;
              targetSearch = resolved.search;
            } catch {
              kind = 'control';
            }
          }
        }

        const fingerprint = [
          tag,
          type,
          role,
          label,
          kind === 'navigation'
            ? `${targetPath}${targetSearch}`
            : kind === 'external'
              ? resolved
                ? resolved.host
                : ''
              : '',
        ].join('|');

        if (seen.has(fingerprint)) continue;
        seen.add(fingerprint);

        index += 1;
        const actionId = `a${index}`;
        el.setAttribute('data-e2e-action', actionId);
        out.push({
          actionId,
          tag,
          type,
          role,
          label,
          kind,
          href,
          targetAttr,
          target: resolved ? resolved.href : null,
          targetPath,
          targetSearch,
          fingerprint,
        });
      }

      return out;
    },
    { selector: INTERACTIVE_SELECTOR, currentUrl: pageUrl }
  );
}

export function normalizePagePath(pathname) {
  if (!pathname) return pathname;
  let value = pathname;
  if (value.endsWith('/index.html')) value = value.slice(0, -'index.html'.length);
  if (!value.endsWith('/')) value += '/';
  return value;
}

export function classifyAffordances(affordances, { scopePaths, currentPath }) {
  const inScope = [];
  const outOfScope = [];
  const external = [];
  const self = [];

  for (const affordance of affordances) {
    if (affordance.kind === 'external') {
      external.push(affordance);
      continue;
    }
    if (affordance.kind === 'navigation') {
      const normalizedTarget = normalizePagePath(affordance.targetPath);
      if (normalizedTarget === normalizePagePath(currentPath) && !affordance.targetSearch) {
        self.push(affordance);
        continue;
      }
      if (scopePaths.has(normalizedTarget)) {
        inScope.push(affordance);
      } else {
        outOfScope.push(affordance);
      }
      continue;
    }
    inScope.push(affordance);
  }

  return { all: affordances, inScope, outOfScope, external, self };
}

export function selectActions(inScope, { maxActions = 12 } = {}) {
  const sorted = [...inScope].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'control' ? -1 : 1;
    return a.fingerprint.localeCompare(b.fingerprint);
  });
  return sorted.slice(0, maxActions);
}

async function frameStabilitySignature(page) {
  const parts = [];
  for (const frame of page.frames()) {
    try {
      const info = await frame.evaluate(() => ({
        url: location.href,
        ready: document.readyState,
        elements: document.querySelectorAll('*').length,
        textLength: (document.body ? document.body.innerText : '').length,
        canvases: [...document.querySelectorAll('canvas')]
          .map((canvas) => `${canvas.width}x${canvas.height}`)
          .join(','),
      }));
      parts.push(`${info.url}|${info.ready}|${info.elements}|${info.textLength}|${info.canvases}`);
    } catch {
      parts.push('detached');
    }
  }
  return parts.sort().join('||');
}

export async function waitForQuiescence(page, { audit, quietMs = 600, timeoutMs = 8000, pollMs = 120 } = {}) {
  const start = Date.now();
  let lastSignature = '';
  let stableSince = Date.now();
  while (Date.now() - start < timeoutMs) {
    const signature = await frameStabilitySignature(page);
    if (signature !== lastSignature) {
      lastSignature = signature;
      stableSince = Date.now();
    }
    const networkQuiet = Date.now() - (audit?.lastNetworkAt ?? 0) >= quietMs;
    if (networkQuiet && Date.now() - stableSince >= quietMs) return;
    await page.waitForTimeout(pollMs);
  }
}

export async function resetPage(page, url, { settleMs = 500, audit } = {}) {
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
  await waitForQuiescence(page, { audit, quietMs: Math.max(300, Math.min(settleMs, 700)), timeoutMs: 6000 });
  await page.evaluate(() => window.__e2eInteractions?.reset?.()).catch(() => {});
}

export function normalizeUrlValue(rawUrl, { mirrorOrigin, siteOrigin }) {
  try {
    const url = new URL(rawUrl);
    if (mirrorOrigin && siteOrigin && url.origin === mirrorOrigin) {
      const site = new URL(siteOrigin);
      return `${site.origin}${url.pathname}${url.search}${url.hash}`;
    }
    return url.href;
  } catch {
    return rawUrl;
  }
}

export function urlKey(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return rawUrl;
  }
}

function hashText(text) {
  return createHash('sha1').update(text).digest('hex');
}

// Live readouts (FPS/frame timings, GPU pass durations, spare buffer counts,
// gauges) change between two separately-timed runs even for the exact same page,
// so a raw text hash is not a stable parity signal for pages that render them.
// Collapse numeric runs to compare structure/labels instead of live values.
export function hashStableText(text) {
  const collapsed = String(text || '').replace(/\d+(?:[.,]\d+)?/g, '#');
  return createHash('sha1').update(collapsed).digest('hex');
}

export async function captureOutcome(page, { mirrorOrigin, siteOrigin } = {}) {
  const raw = await page.evaluate(() => {
    const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const text = normalize(document.body ? document.body.innerText : '');
    return {
      url: location.href,
      title: document.title,
      text,
      elementCount: document.querySelectorAll('*').length,
      iframeCount: document.querySelectorAll('iframe').length,
      imageCount: document.querySelectorAll('img').length,
      canvases: [...document.querySelectorAll('canvas')].map((canvas) => ({
        width: canvas.width,
        height: canvas.height,
      })),
      interactions: window.__e2eInteractions ? window.__e2eInteractions.snapshot() : { events: [], routes: [] },
    };
  });

  const normalizedUrl = normalizeUrlValue(raw.url, { mirrorOrigin, siteOrigin });

  const frames = [];
  for (const frame of page.frames()) {
    try {
      const frameInfo = await frame.evaluate(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const text = normalize(document.body ? document.body.innerText : '');
        return {
          url: location.href,
          title: document.title,
          text,
          canvases: [...document.querySelectorAll('canvas')].map((canvas) => ({
            width: canvas.width,
            height: canvas.height,
          })),
        };
      });
      const frameUrl = normalizeUrlValue(frameInfo.url, { mirrorOrigin, siteOrigin });
      frames.push({
        url: frameUrl,
        urlKey: urlKey(frameUrl),
        title: frameInfo.title,
        textHash: hashText(frameInfo.text),
        textStableHash: hashStableText(frameInfo.text),
        textLength: frameInfo.text.length,
        canvases: frameInfo.canvases,
      });
    } catch {
      /* frame may be detached while capturing */
    }
  }
  frames.sort((a, b) => a.url.localeCompare(b.url));

  return {
    url: normalizedUrl,
    urlKey: urlKey(normalizedUrl),
    title: raw.title,
    textHash: hashText(raw.text),
    textStableHash: hashStableText(raw.text),
    textLength: raw.text.length,
    textSample: raw.text.slice(0, 240),
    elementCount: raw.elementCount,
    iframeCount: raw.iframeCount,
    imageCount: raw.imageCount,
    canvases: raw.canvases,
    frames,
    interactions: raw.interactions,
  };
}

function normalizeRequests(requests, { mirrorOrigin, siteOrigin }) {
  return requests.map((request) => ({
    method: request.method,
    resourceType: request.resourceType,
    url: normalizeUrlValue(request.url, { mirrorOrigin, siteOrigin }),
  }));
}

function destructiveReason(action) {
  const label = `${action.label || ''} ${action.href || ''}`;
  if (/(logout|log out|sign out|delete|remove|unsubscribe|purchase|buy|checkout|pay now)/i.test(label)) {
    return 'destructive-or-out-of-scope-control';
  }
  if (action.tag === 'input' && ['file', 'password'].includes(action.type)) return 'unsupported-input';
  return null;
}

export async function runAction(page, action, options) {
  const {
    entryUrl,
    entryPath,
    scopePaths,
    settleMs = 600,
    audit,
    mirrorOrigin,
    siteOrigin,
  } = options;

  await resetPage(page, entryUrl, { settleMs, audit });
  const affordances = await discoverAffordances(page, entryUrl);
  const discovered = classifyAffordances(affordances, {
    scopePaths,
    currentPath: entryPath,
  });
  const current = discovered.inScope.find((item) => item.fingerprint === action.fingerprint);
  if (!current) {
    return { fingerprint: action.fingerprint, action, performed: false, reason: 'affordance-missing' };
  }

  const skipReason = destructiveReason(current);
  if (skipReason) {
    return { fingerprint: action.fingerprint, action: current, performed: false, reason: skipReason };
  }

  const requestStart = audit.requests.length;
  const errorStart = {
    console: audit.consoleErrors.length,
    page: audit.pageErrors.length,
    failed: audit.failedRequests.length,
    bad: audit.badResponses.length,
  };

  const locator = page.locator(`[data-e2e-action="${current.actionId}"]`);
  try {
    if (current.kind === 'navigation') {
      if (current.targetAttr === '_blank') {
        return { fingerprint: action.fingerprint, action: current, performed: false, reason: 'new-tab-link' };
      }
      await locator.click({ timeout: 5000 });
    } else if (current.tag === 'select') {
      const optionCount = await locator.locator('option').count();
      if (optionCount > 1) await locator.selectOption({ index: 1 });
      else await locator.click({ timeout: 5000 });
    } else if (
      current.tag === 'input' &&
      ['text', 'search', 'email', 'number', 'url', 'tel'].includes(current.type)
    ) {
      await locator.fill('e2e-test', { timeout: 5000 });
    } else {
      await locator.click({ timeout: 5000 });
    }
  } catch (error) {
    return {
      fingerprint: action.fingerprint,
      action: current,
      performed: false,
      reason: `action-error: ${String(error.message || error).split('\n')[0]}`,
    };
  }

  await page.waitForLoadState('load', { timeout: 4000 }).catch(() => {});
  await waitForQuiescence(page, { audit, quietMs: Math.max(400, Math.min(settleMs, 800)), timeoutMs: 10000 });
  await page.evaluate(() => document.fonts.ready.then(() => true)).catch(() => {});
  await waitForQuiescence(page, { audit, quietMs: 300, timeoutMs: 4000 });

  const outcome = await captureOutcome(page, { mirrorOrigin, siteOrigin });
  const requests = normalizeRequests(audit.requests.slice(requestStart), { mirrorOrigin, siteOrigin });
  const deltas = {
    consoleErrors: audit.consoleErrors.slice(errorStart.console),
    pageErrors: audit.pageErrors.slice(errorStart.page),
    failedRequests: audit.failedRequests.slice(errorStart.failed),
    badResponses: audit.badResponses.slice(errorStart.bad),
  };

  return {
    fingerprint: action.fingerprint,
    action: current,
    performed: true,
    outcome,
    requests,
    deltas,
  };
}

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { SITES } from './harness/catalog.js';
import { expect, test } from './harness/fixtures.js';
import {
  classifyAffordances,
  discoverAffordances,
  normalizePagePath,
  runAction,
  selectActions,
} from './harness/interaction.js';

const site = SITES.webgpuSamples;

function fingerprintSet(affordances) {
  return affordances.map((item) => item.fingerprint).sort();
}

function summarizeRun(run) {
  return {
    fingerprint: run.fingerprint,
    performed: run.performed,
    reason: run.reason ?? null,
    outcome: run.outcome
      ? {
          urlKey: run.outcome.urlKey,
          title: run.outcome.title,
          textHash: run.outcome.textHash,
          textLength: run.outcome.textLength,
          elementCount: run.outcome.elementCount,
          iframeCount: run.outcome.iframeCount,
          imageCount: run.outcome.imageCount,
          canvases: run.outcome.canvases,
          frames: run.outcome.frames,
          interactions: run.outcome.interactions,
        }
      : null,
    requests: run.requests ?? [],
    deltas: run.deltas ?? null,
  };
}

function comparableOutcome(run) {
  return {
    urlKey: run.outcome.urlKey,
    title: run.outcome.title,
    // Compare a numeric-normalized hash so inherently live readouts (FPS/frame
    // timings, GPU pass durations, spare buffer counts) do not break parity while
    // structural differences still do.
    textStableHash: run.outcome.textStableHash,
    iframeCount: run.outcome.iframeCount,
    canvases: run.outcome.canvases,
    frames: run.outcome.frames.map((frame) => ({
      url: frame.url,
      urlKey: frame.urlKey,
      title: frame.title,
      textStableHash: frame.textStableHash,
      canvases: frame.canvases,
    })),
  };
}

function nonBenignFailures(failedRequests = []) {
  return failedRequests.filter(
    (item) => !(item.resourceType === 'document' && item.error === 'net::ERR_ABORTED')
  );
}

function summarizeAudit(audit) {
  return {
    consoleErrors: audit.consoleErrors,
    pageErrors: audit.pageErrors,
    failedRequests: audit.failedRequests,
    badResponses: audit.badResponses,
    requestCount: audit.requests.length,
    externalAllowed: audit.externalAllowed,
    externalBlocked: audit.externalBlocked,
  };
}

test.describe('webgpu-samples', () => {
  test.use({ site });

  test('interaction coverage and online/offline parity', async (
    { preset, online, mirror, mirrorPage },
    testInfo
  ) => {
    const entryPath = normalizePagePath(new URL(site.url).pathname);
    const mirrorEntryUrl = mirror.origin + mirror.sitePath;
    const scopePaths = new Set(
      mirror.manifest.pages.map((page) => normalizePagePath(new URL(page.url).pathname))
    );
    const settleMs = site.interactions?.settleMs ?? 600;
    const maxActions = site.interactions?.maxActions ?? 12;

    let onlineDiscovery;
    let mirrorDiscovery;
    let planned = [];
    let onlineRuns = [];
    let mirrorRuns = [];

    await test.step('mirror build covers the entry page and bounded linked pages', async () => {
      expect(mirror.manifest.pages.length).toBeGreaterThan(0);
      expect(scopePaths.has(entryPath)).toBe(true);
      expect(scopePaths.size).toBeGreaterThan(1);
    });

    await test.step('discover interactive affordances online and in the mirror', async () => {
      await testInfo.attach(`online-entry-${preset}.png`, {
        body: await online.page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });
      await testInfo.attach(`mirror-entry-${preset}.png`, {
        body: await mirrorPage.page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });

      const onlineAffordances = await discoverAffordances(online.page, site.url);
      const mirrorAffordances = await discoverAffordances(mirrorPage.page, mirrorEntryUrl);

      onlineDiscovery = classifyAffordances(onlineAffordances, { scopePaths, currentPath: entryPath });
      mirrorDiscovery = classifyAffordances(mirrorAffordances, { scopePaths, currentPath: entryPath });

      expect.soft(fingerprintSet(mirrorDiscovery.all)).toEqual(fingerprintSet(onlineDiscovery.all));
      expect.soft(onlineDiscovery.inScope.length).toBeGreaterThan(0);
      expect.soft(fingerprintSet(mirrorDiscovery.inScope)).toEqual(fingerprintSet(onlineDiscovery.inScope));

      planned = selectActions(onlineDiscovery.inScope, { maxActions });
      expect.soft(planned.length).toBeGreaterThan(0);
    });

    await test.step('exercise every planned in-scope interaction', async () => {
      const siteOrigin = new URL(site.url).origin;

      for (const action of planned) {
        onlineRuns.push(
          await runAction(online.page, action, {
            entryUrl: site.url,
            entryPath,
            scopePaths,
            settleMs,
            audit: online.audit,
          })
        );
      }

      for (const action of planned) {
        mirrorRuns.push(
          await runAction(mirrorPage.page, action, {
            entryUrl: mirrorEntryUrl,
            entryPath,
            scopePaths,
            settleMs,
            audit: mirrorPage.audit,
            mirrorOrigin: mirror.origin,
            siteOrigin,
          })
        );
      }
    });

    await test.step('verify interaction coverage and outcome parity', async () => {
      expect.soft(onlineRuns.every((run) => run.performed)).toBe(true);
      expect.soft(mirrorRuns.every((run) => run.performed)).toBe(true);

      for (let index = 0; index < planned.length; index += 1) {
        expect.soft(mirrorRuns[index].performed, `mirror action: ${planned[index].fingerprint}`).toBe(true);
        expect.soft(
          comparableOutcome(mirrorRuns[index]),
          `outcome parity: ${planned[index].fingerprint}`
        ).toEqual(comparableOutcome(onlineRuns[index]));
        expect.soft(mirrorRuns[index].deltas?.pageErrors ?? [], `page errors: ${planned[index].fingerprint}`).toEqual([]);
        expect.soft(mirrorRuns[index].deltas?.consoleErrors ?? [], `console errors: ${planned[index].fingerprint}`).toEqual([]);
        expect.soft(mirrorRuns[index].deltas?.badResponses ?? [], `bad responses: ${planned[index].fingerprint}`).toEqual([]);
        expect.soft(
          nonBenignFailures(mirrorRuns[index].deltas?.failedRequests),
          `failed requests: ${planned[index].fingerprint}`
        ).toEqual([]);
      }

      expect.soft(online.audit.pageErrors).toEqual([]);
      expect.soft(online.audit.consoleErrors).toEqual([]);
      expect.soft(online.audit.badResponses).toEqual([]);
      expect.soft(nonBenignFailures(online.audit.failedRequests)).toEqual([]);
      expect.soft(mirrorPage.audit.pageErrors).toEqual([]);
      expect.soft(mirrorPage.audit.consoleErrors).toEqual([]);
      expect.soft(mirrorPage.audit.badResponses).toEqual([]);
      expect.soft(nonBenignFailures(mirrorPage.audit.failedRequests)).toEqual([]);
      expect.soft(mirrorPage.audit.externalBlocked).toEqual([]);
      if (preset === 'full') {
        expect.soft(mirrorPage.audit.externalAllowed).toEqual([]);
      }
    });

    await test.step('write interaction coverage report', async () => {
      const report = {
        site: site.id,
        preset,
        scope: { entryPath, scopePaths: [...scopePaths] },
        mirror: {
          pages: mirror.manifest.pages.map((page) => page.url),
          stats: mirror.manifest.stats,
          warnings: mirror.manifest.warnings ?? [],
        },
        discovery: {
          online: {
            all: onlineDiscovery.all.length,
            inScope: onlineDiscovery.inScope.length,
            outOfScope: onlineDiscovery.outOfScope.length,
            external: onlineDiscovery.external.length,
            self: onlineDiscovery.self.length,
          },
          mirror: {
            all: mirrorDiscovery.all.length,
            inScope: mirrorDiscovery.inScope.length,
            outOfScope: mirrorDiscovery.outOfScope.length,
            external: mirrorDiscovery.external.length,
            self: mirrorDiscovery.self.length,
          },
        },
        coverage: {
          planned: planned.length,
          exercisedOnline: onlineRuns.filter((run) => run.performed).length,
          exercisedMirror: mirrorRuns.filter((run) => run.performed).length,
          scopedRatio: planned.length
            ? mirrorRuns.filter((run) => run.performed).length / planned.length
            : 0,
          internalAffordanceCoverage: (() => {
            const internal = onlineDiscovery.inScope.length + onlineDiscovery.outOfScope.length;
            return internal ? onlineRuns.filter((run) => run.performed).length / internal : 0;
          })(),
        },
        outOfScope: onlineDiscovery.outOfScope.map((item) => ({
          label: item.label,
          targetPath: item.targetPath,
          fingerprint: item.fingerprint,
        })),
        runs: planned.map((action, index) => ({
          action: {
            fingerprint: action.fingerprint,
            kind: action.kind,
            tag: action.tag,
            label: action.label,
            targetPath: action.targetPath,
          },
          online: summarizeRun(onlineRuns[index]),
          mirror: summarizeRun(mirrorRuns[index]),
        })),
        audits: {
          online: summarizeAudit(online.audit),
          mirrorPage: summarizeAudit(mirrorPage.audit),
        },
      };

      const reportDir = path.resolve('.tmp-tests', 'reports');
      await fsp.mkdir(reportDir, { recursive: true });
      const reportPath = path.join(reportDir, `${site.id}-${preset}.json`);
      await fsp.writeFile(reportPath, JSON.stringify(report, null, 2));

      await testInfo.attach(`report-${preset}.json`, {
        body: JSON.stringify(report, null, 2),
        contentType: 'application/json',
      });
    });
  });
});

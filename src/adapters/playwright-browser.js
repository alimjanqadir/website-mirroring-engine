import { MirrorCrawler, findChromiumExecutable } from '../crawler.js';
import { BrowserEnginePort } from '../ports/browser.js';

/**
 * Playwright-backed {@link BrowserEnginePort}.
 *
 * The heavy capture implementation lives in `crawler.js`; this adapter is the seam
 * the pipeline depends on, so the browser can be swapped for a capture-log replay.
 */
export function createPlaywrightBrowserEngine({ CrawlerImpl = MirrorCrawler } = {}) {
  const engine = {
    async capture(options) {
      const crawler = new CrawlerImpl(options);
      return crawler.crawl();
    },
  };
  BrowserEnginePort.assert(engine);
  return engine;
}

export { findChromiumExecutable };

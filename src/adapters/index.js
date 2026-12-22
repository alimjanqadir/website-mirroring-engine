import { createFsStore } from './fs-store.js';
import { createCheerioHtmlParser } from './cheerio-html.js';
import { createPostcssCssParser } from './postcss-css.js';
import { createAcornJsParser } from './acorn-js.js';
import { createNodeHttp } from './node-http.js';
import { createPlaywrightBrowserEngine } from './playwright-browser.js';

export { createFsStore } from './fs-store.js';
export { createCheerioHtmlParser } from './cheerio-html.js';
export { createPostcssCssParser } from './postcss-css.js';
export { createAcornJsParser } from './acorn-js.js';
export { createNodeHttp } from './node-http.js';
export { createPlaywrightBrowserEngine, findChromiumExecutable } from './playwright-browser.js';

/**
 * Assemble the default adapter set: the concrete technologies the engine runs on
 * unless a caller injects replacements (for tests or a different capture backend).
 */
export function createDefaultAdapters() {
  return {
    store: createFsStore(),
    http: createNodeHttp(),
    parsers: {
      html: createCheerioHtmlParser(),
      css: createPostcssCssParser(),
      js: createAcornJsParser(),
    },
    browser: createPlaywrightBrowserEngine(),
  };
}

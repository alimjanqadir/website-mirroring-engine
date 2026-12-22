import { definePort } from './port.js';

/**
 * Content parsers the pipeline uses to extract URLs from and rewrite mirrored
 * documents. Splitting them behind ports keeps the pipeline independent of the
 * concrete parse technology (cheerio / postcss / acorn).
 *
 * @typedef {object} HtmlParser
 * @property {(html: string, url: string) => string[]} extractResourceUrls
 * @property {(html: string, url: string) => string[]} extractAnchorUrls
 * @property {(html: string, url: string) => string[]} extractManifestUrls
 * @property {(html: string, url: string, ctx: object, opts?: object) => string} rewrite
 *
 * @typedef {object} CssParser
 * @property {(css: string, url: string) => string[]} extractUrls
 * @property {(css: string, url: string, ctx: object) => string} rewrite
 *
 * @typedef {object} JsParser
 * @property {(js: string, url: string, bases?: string[]) => string[]} extractUrls
 * @property {(js: string) => string[]} extractApiPaths
 * @property {(js: string, url: string, ctx: object) => string} rewrite
 */
export const HtmlParserPort = definePort(
  'HtmlParser',
  ['extractResourceUrls', 'extractAnchorUrls', 'extractManifestUrls', 'rewrite'],
  { description: 'extract and rewrite URLs in HTML' }
);

export const CssParserPort = definePort('CssParser', ['extractUrls', 'rewrite'], {
  description: 'extract and rewrite URLs in CSS',
});

export const JsParserPort = definePort('JsParser', ['extractUrls', 'extractApiPaths', 'rewrite'], {
  description: 'extract and rewrite URLs in JavaScript',
});

/** Assert a complete parsers bundle (`{ html, css, js }`). */
export const ParsersPort = {
  name: 'Parsers',
  assert(value) {
    if (!value || typeof value !== 'object') {
      throw new TypeError('port Parsers must be an object with html/css/js parsers');
    }
    HtmlParserPort.assert(value.html);
    CssParserPort.assert(value.css);
    JsParserPort.assert(value.js);
    return value;
  },
};

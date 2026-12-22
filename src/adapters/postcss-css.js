import { extractCssUrls, rewriteCssText } from '../rewrite.js';
import { CssParserPort } from '../ports/parsers.js';

/** postcss-backed {@link CssParserPort}. */
export function createPostcssCssParser() {
  const parser = {
    extractUrls: (css, url) => extractCssUrls(css, url),
    rewrite: (css, url, ctx) => rewriteCssText(css, url, ctx),
  };
  CssParserPort.assert(parser);
  return parser;
}

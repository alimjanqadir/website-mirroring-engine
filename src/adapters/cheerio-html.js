import {
  extractAnchorUrls,
  extractHtmlUrls,
  extractManifestUrls,
  rewriteHtmlText,
} from '../rewrite.js';
import { HtmlParserPort } from '../ports/parsers.js';

/** cheerio-backed {@link HtmlParserPort}. */
export function createCheerioHtmlParser() {
  const parser = {
    extractResourceUrls: (html, url) => extractHtmlUrls(html, url),
    extractAnchorUrls: (html, url) => extractAnchorUrls(html, url),
    extractManifestUrls: (html, url) => extractManifestUrls(html, url),
    rewrite: (html, url, ctx, opts) => rewriteHtmlText(html, url, ctx, opts),
  };
  HtmlParserPort.assert(parser);
  return parser;
}

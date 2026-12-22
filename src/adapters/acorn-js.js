import { extractJsApiPaths, extractJsUrls, rewriteJsText } from '../rewrite.js';
import { JsParserPort } from '../ports/parsers.js';

/** acorn-backed {@link JsParserPort}. */
export function createAcornJsParser() {
  const parser = {
    extractUrls: (js, url, bases) => extractJsUrls(js, url, bases),
    extractApiPaths: (js) => extractJsApiPaths(js),
    rewrite: (js, url, ctx) => rewriteJsText(js, url, ctx),
  };
  JsParserPort.assert(parser);
  return parser;
}

import * as acorn from 'acorn';
import * as walk from 'acorn-walk';
import * as cheerio from 'cheerio';
import MagicString from 'magic-string';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { BuildError } from './errors.js';
import { resolveReplacedUrl } from './rules.js';
import { EXTRACT_ATTRIBUTES, REWRITE_ATTRIBUTES } from './domain/attributes.js';
import {
  canonicalPageKey,
  canonicalizeUrl,
  inferTypeFromUrl,
  isCssContent,
  isHtmlContentType,
  isJsContent,
  isJsonContent,
  isTextContentType,
  matchUrlPattern,
  urlInfo,
  isDataAssetUrl,
} from './util.js';

const SKIP_PROTOCOL = /^(?:data|blob|about|javascript|mailto|tel|sms|file|ftp|ws|wss):/i;

// Sites routinely build HTML in a JS string and hand it to `document.write`/`innerHTML`
// (e.g. `document.write('<link rel="stylesheet" href="/assets/a.css">')`). The URL-bearing
// attributes inside that markup are references like any other, so they must be rewritten
// and extracted too — otherwise a mirror served under a base path leaves their
// root-absolute `/assets/...` values pointing at the host root. Derived from the shared
// attribute registry so JS-embedded markup stays in sync with real markup.
const EMBEDDED_HTML_ATTR_KINDS = (() => {
  const kinds = new Map();
  for (const { attr, kind } of REWRITE_ATTRIBUTES) if (!kinds.has(attr)) kinds.set(attr, kind);
  return kinds;
})();

const EMBEDDED_HTML_ATTR_RE = (() => {
  // Longest name first so `data-srcset` wins over `src`; the lookbehind keeps a bare `src`
  // from matching inside `data-src`.
  const names = [...EMBEDDED_HTML_ATTR_KINDS.keys()].sort((a, b) => b.length - a.length);
  return new RegExp(`(?<![\\w-])(${names.join('|')})(\\s*=\\s*)(["'])([^"']*)\\3`, 'gi');
})();

/**
 * Visit each URL-bearing attribute value inside an HTML snippet held in a JS string,
 * calling `fn(value, kind)`. The attribute name, spacing and quotes are preserved, so
 * markup the site inspects verbatim stays byte-identical apart from the replaced URLs.
 */
function replaceEmbeddedHtmlUrls(value, fn) {
  if (value.indexOf('<') === -1) return value;
  return value.replace(EMBEDDED_HTML_ATTR_RE, (match, name, sep, quote, url) => {
    if (!url || url.startsWith('#') || SKIP_PROTOCOL.test(url)) return match;
    const next = fn(url, EMBEDDED_HTML_ATTR_KINDS.get(name.toLowerCase()) || 'asset');
    if (next == null || next === url) return match;
    return `${name}${sep}${quote}${next}${quote}`;
  });
}

function rewriteEmbeddedHtmlUrls(value, baseUrl, ctx) {
  return replaceEmbeddedHtmlUrls(value, (url, kind) =>
    kind === 'srcset' ? rewriteSrcset(url, baseUrl, ctx) : resolveReference(url, baseUrl, ctx));
}

function extractEmbeddedHtmlUrls(value) {
  const out = [];
  replaceEmbeddedHtmlUrls(value, (url, kind) => {
    if (kind === 'srcset') {
      for (const part of url.split(',')) {
        const u = part.trim().split(/\s+/)[0];
        if (u) out.push(u);
      }
    } else {
      out.push(url);
    }
    return url; // keep the snippet unchanged; this is a read-only scan
  });
  return out;
}

/**
 * Encode a rewritten string as a JS literal. `</` is escaped as `<\/` so a value such as
 * `"</script>"` cannot terminate the surrounding inline `<script>` when the code is
 * serialized back into HTML.
 */
function jsStringLiteral(value) {
  return JSON.stringify(value).replace(/<\//g, '<\\/');
}

function localUrl(ctx, relPath, hash = '') {
  return ctx.basePath + relPath.split('/').map(encodeURIComponent).join('/') + hash;
}

export function pageLocalUrl(ctx, localPath, originalUrl = '') {
  if (localPath.endsWith('index.html')) {
    const dir = localPath.slice(0, -'index.html'.length);
    let out = ctx.basePath + dir + (ctx.basePath.endsWith('/') ? '' : '/');
    if (dir && originalUrl) {
      try {
        const pathname = new URL(originalUrl).pathname;
        if (/\/index\.html?$/i.test(pathname)) {
          // Explicit index.html URL: keep the file URL so relative references stay in this directory.
          return ctx.basePath + localPath;
        }
        if (!pathname.endsWith('/')) out = out.replace(/\/$/, '');
      } catch {
        /* keep trailing slash */
      }
    }
    return out;
  }
  return ctx.basePath + localPath;
}

function originalAbsolute(urlString, hash) {
  const u = new URL(urlString);
  u.hash = '';
  return u.href.replace(/#$/, '') + hash;
}

function lookupRecord(ctx, canonical) {
  if (!canonical) return null;
  return ctx.resourceIndex.get(canonical) || null;
}

/**
 * Resolve a URL reference found in HTML/CSS/JS/JSON to its mirrored URL (local)
 * or its original absolute URL (remote / unmirrored).
 */
export function resolveReference(raw, baseUrl, ctx, { forPageLink = false, frame = false, localizeSameOrigin = false, onlyRewriteKnown = false } = {}) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || SKIP_PROTOCOL.test(trimmed)) return raw;

  let u;
  try {
    u = new URL(trimmed, baseUrl);
  } catch {
    return raw;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
  const hash = u.hash;
  const originalCanonical = canonicalizeUrl(u.href);
  if (!originalCanonical) return raw;

  let resolvedCanonical = originalCanonical;
  let synthetic = null;
  try {
    const rep = resolveReplacedUrl(originalCanonical, undefined, {
      origin: ctx.origin,
      replace: ctx.rules.replace,
    });
    if (rep) {
      resolvedCanonical = rep.canonical;
      synthetic = rep.synthetic;
    }
  } catch (e) {
    throw new BuildError(`rule evaluation failed while resolving ${originalCanonical}: ${e.message}`);
  }

  if (forPageLink || frame) {
    const pageKey = canonicalPageKey(resolvedCanonical);
    const page = pageKey ? ctx.pages.get(pageKey) : null;
    if (page) return pageLocalUrl(ctx, page.localPath, page.url) + hash;
    const origPageKey = canonicalPageKey(originalCanonical);
    const origPage = origPageKey ? ctx.pages.get(origPageKey) : null;
    if (origPage) return pageLocalUrl(ctx, origPage.localPath, origPage.url) + hash;
    if (forPageLink) {
      if (resolvedCanonical === originalCanonical) return raw;
      return originalAbsolute(resolvedCanonical, hash);
    }
    // Frame src pointing at a page that was not captured as a separate document
    // resource: fall through and try the resource index (e.g. subframe documents).
  }

  if (synthetic || resolvedCanonical) {
    let record = lookupRecord(ctx, resolvedCanonical);
    if (!record && originalCanonical !== resolvedCanonical) record = lookupRecord(ctx, originalCanonical);
    if (record && record.localPath) {
      // Preserve relative references when the mirrored layout matches the original path layout.
      // Site scripts often compare attribute values verbatim (e.g. img.getAttribute('src') === 'images/a.png').
      const isRelativeRef = !/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !trimmed.startsWith('/') && !trimmed.startsWith('//');
      if (isRelativeRef) {
        const originalPath = new URL(originalCanonical).pathname.replace(/^\/+/, '');
        const expectedLocal = ctx.basePath + originalPath;
        const actualLocal = ctx.basePath + record.localPath;
        if (actualLocal === expectedLocal) return raw;
      }
      // Keep the reference's own query (e.g. the origin's `?v=` cache-buster). The file on
      // disk has no query - a static server ignores it - but the URL differs, so the clone
      // busts caches exactly like the origin does instead of being frozen on a stale copy.
      return localUrl(ctx, record.localPath, u.search + hash);
    }
  }
  if (onlyRewriteKnown && trimmed.startsWith('/') && !trimmed.startsWith('//') && !synthetic) {
    return raw;
  }
  if (localizeSameOrigin && ctx.strictOffline) {
    try {
      const target = new URL(resolvedCanonical);
      if (target.origin === new URL(ctx.origin).origin) {
        return ctx.basePath + target.pathname.replace(/^\/+/, '') + target.search + hash;
      }
    } catch {
      /* fall through */
    }
  }
  return originalAbsolute(resolvedCanonical, hash);
}

function looksLikeHttpOrRoot(value) {
  return /^https?:\/\//i.test(value) || (value.startsWith('/') && !value.startsWith('//'));
}

/**
 * A bare relative string in JS (e.g. `video.src = '../assets/a.mp4'`) is only
 * treated as a URL when it resolves to a recognizable asset file. This lets the
 * policy rewrite reach relative asset literals — keeping them local, or (when the
 * config leaves the type remote) pointing them back at the original origin —
 * without touching unrelated strings.
 */
function isRelativeAssetReference(value, baseUrl) {
  if (!value || value.startsWith('//') || SKIP_PROTOCOL.test(value)) return false;
  // A URL reference never contains raw whitespace or HTML markup. Without this guard a
  // markup string (e.g. `document.write("<link rel=\"stylesheet\" href=\"/a.css\">")`)
  // resolves against the base to a path that merely *ends* in a known extension, so the
  // whole markup literal gets turned into an encoded absolute URL and corrupted.
  if (/[\s<>]/.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false; // some other absolute scheme
  let resolved;
  try {
    resolved = new URL(value, baseUrl);
  } catch {
    return false;
  }
  // A value that does not change the base's path names no file of its own: a bare query
  // (`?v=`), a fragment (`#x`), or control-only text the URL parser strips. Resolving such a
  // value inherits the referencing script's own path and extension, wrongly rewriting e.g.
  // `'?'` into the script's URL. Those are never asset references.
  if (resolved.pathname === new URL(baseUrl).pathname) return false;
  return inferTypeFromUrl(resolved.href) !== 'other' || isDataAssetUrl(resolved.href);
}

function rewriteCssValue(value, baseUrl, ctx) {
  const parsed = valueParser(value);
  parsed.walk((node) => {
    if (node.type === 'function' && node.value.toLowerCase() === 'url') {
      const first = (node.nodes || []).find((n) => n.type === 'string' || n.type === 'word');
      if (!first) return;
      const raw = first.value;
      if (!raw || raw.startsWith('#') || /^data:/i.test(raw)) return;
      const next = resolveReference(raw, baseUrl, ctx);
      if (next !== raw) {
        first.type = 'string';
        first.value = next;
        first.quote = '"';
      }
    }
  });
  return parsed.toString();
}

export function rewriteCssText(css, cssUrl, ctx) {
  let root;
  try {
    root = postcss.parse(css, { from: undefined });
  } catch {
    return css;
  }
  root.walkDecls((decl) => {
    if (decl.value && decl.value.includes('url(')) {
      decl.value = rewriteCssValue(decl.value, cssUrl, ctx);
    }
  });
  root.walkAtRules((atRule) => {
    if (atRule.name.toLowerCase() !== 'import' || !atRule.params) return;
    const parsed = valueParser(atRule.params);
    let changed = false;
    parsed.walk((node) => {
      if (node.type === 'string' || node.type === 'word') {
        const raw = node.value;
        if (!raw || raw.startsWith('#') || /^data:/i.test(raw)) return;
        const next = resolveReference(raw, cssUrl, ctx);
        if (next !== raw) {
          node.type = 'string';
          node.value = next;
          node.quote = '"';
          changed = true;
        }
      }
    });
    if (changed) atRule.params = parsed.toString();
  });
  return root.toString();
}

function rewriteInlineStyle(style, baseUrl, ctx) {
  if (!style || !/url\(/i.test(style)) return style;
  try {
    const root = postcss.parse(`x{${style}}`);
    root.walkDecls((decl) => {
      if (decl.value && decl.value.includes('url(')) {
        decl.value = rewriteCssValue(decl.value, baseUrl, ctx);
      }
    });
    const rule = root.first;
    if (!rule || !rule.nodes) return style;
    return rule.nodes.map((node) => node.toString()).join(';');
  } catch {
    return style;
  }
}

function parseJsSource(code) {
  const attempts = [
    { sourceType: 'module', allowAwaitOutsideFunction: true },
    { sourceType: 'script', allowReturnOutsideFunction: true },
  ];
  for (const opts of attempts) {
    try {
      return acorn.parse(code, {
        ecmaVersion: 'latest',
        allowHashBang: true,
        ...opts,
      });
    } catch {
      /* try next */
    }
  }
  return null;
}

// Several passes parse the same captured body back-to-back (JS: API paths then URL
// literals; HTML: resource refs then manifest). Memoize only the most recent parse so
// each body is parsed once per pass without an unbounded cache. The acorn AST is never
// mutated (JS rewrites edit the source via MagicString), and the cheerio trees handed to
// extractors are read-only, so reuse is safe across extract and rewrite.
let lastJsParse = { code: null, ast: null };
function parseJs(code) {
  if (code === lastJsParse.code) return lastJsParse.ast;
  const ast = parseJsSource(code);
  lastJsParse = { code, ast };
  return ast;
}

let lastHtmlParse = { html: null, $: null };
function loadHtmlForExtract(html) {
  if (html === lastHtmlParse.html) return lastHtmlParse.$;
  const $ = cheerio.load(html);
  lastHtmlParse = { html, $ };
  return $;
}

const SKIP_PARENT_KEY = new Set(['Property', 'MethodDefinition', 'PropertyDefinition', 'ImportSpecifier']);

// `location` is unforgeable in the browser ([LegacyUnforgeable]: a non-configurable own
// property, absent from Location.prototype), so a runtime cannot present the original
// origin. The mirror is served from another host - localhost, a project page, a file
// server - and sites commonly branch on the host they are on: `location.hostname` gates
// whole client layers (feature layers, per-origin routes). Those gates read false in
// the clone, so the layer silently never runs and the page comes out half-built. Restoring
// the captured origin as a literal in selected scripts keeps the clone behaving like the
// origin - but the engine hardcodes no site, so this is opt-in: `restoreOriginHostname`
// names the scripts (by their original captured URL) and, for inline code, the pages whose
// executable scripts may read it. Nothing is rewritten without that selection.
const HOSTNAME_ALIASES = new Set(['window', 'self', 'document', 'globalThis']);

/** Root identifier of a supported read (`location.hostname`, `window.location.hostname`), or null. */
function hostnameReadRoot(node) {
  if (node.type !== 'MemberExpression' || node.computed) return null;
  if (node.property.type !== 'Identifier' || node.property.name !== 'hostname') return null;
  const obj = node.object;
  if (obj.type === 'Identifier') return obj.name === 'location' ? 'location' : null;
  if (
    obj.type === 'MemberExpression' &&
    !obj.computed &&
    obj.property.type === 'Identifier' &&
    obj.property.name === 'location' &&
    obj.object.type === 'Identifier' &&
    HOSTNAME_ALIASES.has(obj.object.name)
  ) {
    return obj.object.name;
  }
  return null;
}

/**
 * Every name bound anywhere in the program (declarations, parameters, imports, catch and
 * destructuring patterns). `location`/`window`/… are globals a script may shadow locally;
 * doing precise scope analysis is out of scope here, so if a root name is bound *anywhere*
 * that root is left untouched for the whole script. A missed rewrite is safe; a rewrite of
 * a shadowed variable is not.
 */
function collectBoundNames(ast) {
  const names = new Set();
  const addPattern = (node) => {
    if (!node) return;
    switch (node.type) {
      case 'Identifier': names.add(node.name); break;
      case 'ObjectPattern':
        for (const prop of node.properties) addPattern(prop.type === 'RestElement' ? prop.argument : prop.value);
        break;
      case 'ArrayPattern':
        for (const el of node.elements) addPattern(el);
        break;
      case 'AssignmentPattern': addPattern(node.left); break;
      case 'RestElement': addPattern(node.argument); break;
      default: break;
    }
  };
  try {
    walk.simple(ast, {
      VariableDeclarator(node) { addPattern(node.id); },
      FunctionDeclaration(node) { if (node.id) names.add(node.id.name); for (const p of node.params) addPattern(p); },
      FunctionExpression(node) { if (node.id) names.add(node.id.name); for (const p of node.params) addPattern(p); },
      ArrowFunctionExpression(node) { for (const p of node.params) addPattern(p); },
      CatchClause(node) { addPattern(node.param); },
      ClassDeclaration(node) { if (node.id) names.add(node.id.name); },
      ClassExpression(node) { if (node.id) names.add(node.id.name); },
      ImportSpecifier(node) { names.add(node.local.name); },
      ImportDefaultSpecifier(node) { names.add(node.local.name); },
      ImportNamespaceSpecifier(node) { names.add(node.local.name); },
    });
  } catch {
    return null; // unsupported syntax: skip restoration entirely rather than risk an edit
  }
  return names;
}

/**
 * A restore only makes sense for a *read*. Assignments, compound assignments, updates,
 * `delete`, `for..in/of` targets and destructuring targets carry the identity of the
 * location itself, not its hostname: rewriting them would change behavior or produce
 * invalid JavaScript, so every such position is left alone.
 */
function isHostnameWriteTarget(ancestors) {
  const node = ancestors[ancestors.length - 1];
  const parent = ancestors.length >= 2 ? ancestors[ancestors.length - 2] : null;
  if (!parent) return false;
  switch (parent.type) {
    case 'AssignmentExpression': return parent.left === node;
    case 'UpdateExpression': return parent.argument === node;
    case 'UnaryExpression': return parent.operator === 'delete' && parent.argument === node;
    case 'ForInStatement':
    case 'ForOfStatement': return parent.left === node;
    case 'ArrayPattern':
    case 'ObjectPattern': return true;
    case 'RestElement': return parent.argument === node;
    case 'AssignmentPattern': return parent.left === node; // `= x` default values are reads
    case 'Property': {
      const grand = ancestors.length >= 3 ? ancestors[ancestors.length - 3] : null;
      return !!grand && grand.type === 'ObjectPattern' && parent.value === node;
    }
    default: return false;
  }
}

function originHostname(ctx) {
  try {
    return new URL(ctx.origin).hostname || null;
  } catch {
    return null; // no origin to restore (bare fixtures): leave the source alone
  }
}

/** True when a config opts this resource/page into origin-hostname restoration. */
function isHostnameRestoreSelected(rules, key, info) {
  const patterns = rules && rules.restoreOriginHostname && rules.restoreOriginHostname[key];
  return Array.isArray(patterns) && patterns.length > 0 && patterns.some((p) => matchUrlPattern(p, info));
}

export function rewriteJsText(js, jsUrl, ctx, { restoreHostname = false } = {}) {
  const ast = parseJs(js);
  if (!ast) return js;
  const hostname = restoreHostname ? originHostname(ctx) : null;
  const magic = new MagicString(js);
  let changed = false;
  const bound = hostname ? collectBoundNames(ast) : null;
  walk.ancestor(ast, {
    MemberExpression(node, ancestors) {
      if (!hostname) return;
      const root = hostnameReadRoot(node);
      if (!root) return;
      if (bound && bound.has(root)) return;
      if (isHostnameWriteTarget(ancestors)) return;
      magic.overwrite(node.start, node.end, jsStringLiteral(hostname));
      changed = true;
    },
    Literal(node, ancestors) {
      if (typeof node.value !== 'string') return;
      const parent = ancestors.length >= 2 ? ancestors[ancestors.length - 2] : null;
      if (parent && parent.type === 'Property' && parent.key === node && !parent.computed) return;
      if (parent && parent.type === 'ImportSpecifier' && parent.imported === node) return;
      if (parent && parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return;
      if (parent && SKIP_PARENT_KEY.has(parent.type) && parent.key === node) return;
      const value = node.value;
      // Markup held in a JS string (document.write / innerHTML): rewrite the URL-bearing
      // attributes it contains, keeping the rest of the snippet intact.
      if (value.indexOf('<') !== -1) {
        const embedded = rewriteEmbeddedHtmlUrls(value, jsUrl, ctx);
        if (embedded !== value) {
          magic.overwrite(node.start, node.end, jsStringLiteral(embedded));
          changed = true;
          return;
        }
      }
      if (!looksLikeHttpOrRoot(value) && !isRelativeAssetReference(value, jsUrl)) return;
      const next = resolveReference(value, jsUrl, ctx, { localizeSameOrigin: true, onlyRewriteKnown: true });
      if (next !== value) {
        // Only literal replacement: emit a valid JS string literal.
        magic.overwrite(node.start, node.end, jsStringLiteral(next));
        changed = true;
      }
    },
  });
  return changed ? magic.toString() : js;
}

export function rewriteJsonText(text, jsonUrl, ctx) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return text;
  }
  let changed = false;
  const walkValue = (value) => {
    if (typeof value === 'string') {
      if (!looksLikeHttpOrRoot(value)) return value;
      const next = resolveReference(value, jsonUrl, ctx, { localizeSameOrigin: true, onlyRewriteKnown: true });
      if (next !== value) changed = true;
      return next;
    }
    if (Array.isArray(value)) return value.map(walkValue);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = walkValue(v);
      return out;
    }
    return value;
  };
  const nextData = walkValue(data);
  return changed ? JSON.stringify(nextData) : text;
}

function rewriteSrcset(value, baseUrl, ctx) {
  if (!value || /data:/i.test(value)) return value;
  return value
    .split(',')
    .map((part) => {
      const m = part.match(/^(\s*)(\S+)([\s\S]*)$/);
      if (!m) return part;
      const next = resolveReference(m[2], baseUrl, ctx);
      return m[1] + next + m[3];
    })
    .join(',');
}

function rewriteAttr($, $el, attr, pageUrl, ctx, { srcset = false, pageLink = false, frame = false } = {}) {
  const raw = $el.attr(attr);
  if (raw === undefined) return;
  const next = srcset
    ? rewriteSrcset(raw, pageUrl, ctx)
    : resolveReference(raw, pageUrl, ctx, { forPageLink: pageLink, frame });
  if (next !== raw) $el.attr(attr, next);
}

function rewriteHtmlWithCheerio(html, pageUrl, ctx, { mode = 'page' } = {}) {
  const $ = cheerio.load(html);

  for (const { selector, attr, kind } of REWRITE_ATTRIBUTES) {
    $(selector).each((_, el) => {
      rewriteAttr($, $(el), attr, pageUrl, ctx, { srcset: kind === 'srcset', frame: kind === 'frame' });
    });
  }

  $('a[href], area[href]').each((_, el) => {
    const $el = $(el);
    rewriteAttr($, $el, 'href', pageUrl, ctx, { pageLink: true });
  });

  $('[style]').each((_, el) => {
    const $el = $(el);
    const style = $el.attr('style');
    if (!style || !/url\(/i.test(style)) return;
    const next = rewriteInlineStyle(style, pageUrl, ctx);
    if (next !== style) $el.attr('style', next);
  });

  $('style').each((_, el) => {
    const $el = $(el);
    const css = $el.html();
    if (!css) return;
    const next = rewriteCssText(css, pageUrl, ctx);
    if (next !== css) $el.html(next);
  });

  $('script').each((_, el) => {
    const $el = $(el);
    if ($el.attr('src')) return;
    const type = ($el.attr('type') || '').trim().toLowerCase();
    const code = $el.html();
    if (!code) return;
    let next = code;
    if (type.includes('json') || type === 'importmap') {
      next = rewriteJsonText(code, pageUrl, ctx);
    } else if (!type || type.includes('javascript') || type.includes('ecmascript')) {
      next = rewriteJsText(code, pageUrl, ctx, {
        restoreHostname: isHostnameRestoreSelected(ctx.rules, 'inlinePages', urlInfo(pageUrl)),
      });
    }
    if (next !== code) $el.html(next);
  });

  if (mode === 'page') {
    let tags = '';
    if (ctx.runtimeSrc) tags += `<script src="${ctx.runtimeSrc}" data-mirror-runtime></script>`;
    const hasIcon = $('link[rel]')
      .toArray()
      .some((el) => /(?:^|\s)(?:icon|apple-touch-icon)(?:\s|$)/i.test($(el).attr('rel') || ''));
    if (!hasIcon) tags += '<link rel="icon" href="data:,">';
    if (tags) {
      const $head = $('head').first();
      if ($head.length) {
        const charset = $head.children('meta[charset]').first();
        if (charset.length) charset.after(tags);
        else $head.prepend(tags);
      } else {
        const $html = $('html').first();
        if ($html.length) $html.prepend(`<head>${tags}</head>`);
        else $.root().prepend(`<head>${tags}</head>`);
      }
    }
  }

  return $.html();
}

export function rewriteHtmlText(html, pageUrl, ctx, { mode = 'page' } = {}) {
  return rewriteHtmlWithCheerio(html, pageUrl, ctx, { mode });
}

export function applyTransforms(content, urlInfoObj, resourceType, rules, ctx) {
  let out = content;
  let changed = false;
  for (const t of rules.transforms || []) {
    if (t.resourceTypes && !t.resourceTypes.includes(resourceType)) continue;
    if (!matchUrlPattern(t.match, urlInfoObj)) continue;
    const re = new RegExp(t.find, 'g');
    const next = out.replace(re, t.replace);
    if (next !== out) {
      out = next;
      changed = true;
    }
  }
  if (changed) validateTransformedContent(out, urlInfoObj, resourceType);
  return out;
}

function validateTransformedContent(content, info, resourceType) {
  const label = `transform result for ${info.canonical || info.href || 'resource'}`;
  if (resourceType === 'stylesheet') {
    try {
      postcss.parse(content, { from: undefined });
    } catch (e) {
      throw new BuildError(`${label} is no longer valid CSS: ${e.message}`);
    }
  }
  if (resourceType === 'script') {
    if (!parseJs(content)) {
      throw new BuildError(`${label} is no longer valid JavaScript`);
    }
  }
  if (resourceType === 'fetch' || resourceType === 'xhr') {
    if (String(info.contentType || '').includes('json') || /^\s*[\[{]/.test(content)) {
      try {
        JSON.parse(content);
      } catch (e) {
        throw new BuildError(`${label} is no longer valid JSON: ${e.message}`);
      }
    }
  }
}

export function rewriteResourceContent({ body, contentType, url, resourceType, ctx, rules }) {
  const info = urlInfo(url);
  const isText = isTextContentType(contentType) || ['script', 'stylesheet'].includes(resourceType);
  if (!isText) return body;
  let text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  if (rules.transforms && rules.transforms.length) {
    const transformType = resourceType || (isHtmlContentType(contentType) ? 'document' : inferTypeFromUrl(url));
    text = applyTransforms(text, { ...info, contentType }, transformType, rules, ctx);
  }
  const relLocalPath = ctx.selfLocalPath || '';
  if (isHtmlContentType(contentType)) {
    text = rewriteHtmlText(text, url, ctx, { mode: 'fragment' });
  } else if (isCssContent(relLocalPath || url, contentType)) {
    text = rewriteCssText(text, url, ctx);
  } else if (isJsContent(relLocalPath || url, contentType)) {
    text = rewriteJsText(text, url, ctx, {
      restoreHostname: isHostnameRestoreSelected(rules, 'scripts', info),
    });
  } else if (isJsonContent(relLocalPath || url, contentType)) {
    text = rewriteJsonText(text, url, ctx);
  }
  return Buffer.from(text, 'utf8');
}

// ---- extraction helpers (used by the crawler's asset-completion pass) ----

export function extractCssUrls(css, cssUrl) {
  const out = [];
  let root;
  try {
    root = postcss.parse(css, { from: undefined });
  } catch {
    return out;
  }
  const add = (raw) => {
    if (!raw || raw.startsWith('#') || SKIP_PROTOCOL.test(raw)) return;
    try {
      out.push(new URL(raw, cssUrl).href);
    } catch {
      /* ignore */
    }
  };
  root.walkDecls((decl) => {
    if (!decl.value || !decl.value.includes('url(')) return;
    valueParser(decl.value).walk((node) => {
      if (node.type === 'function' && node.value.toLowerCase() === 'url') {
        const first = (node.nodes || []).find((n) => n.type === 'string' || n.type === 'word');
        if (first) add(first.value);
      }
    });
  });
  root.walkAtRules((atRule) => {
    if (atRule.name.toLowerCase() !== 'import') return;
    valueParser(atRule.params).walk((node) => {
      if (node.type === 'string') add(node.value);
      else if (node.type === 'function' && node.value.toLowerCase() === 'url') {
        const first = (node.nodes || []).find((n) => n.type === 'string' || n.type === 'word');
        if (first) add(first.value);
      }
    });
  });
  return out;
}

export function extractJsApiPaths(js) {
  const out = new Set();
  const ast = parseJs(js);
  if (!ast) return [];
  const consider = (value) => {
    if (typeof value !== 'string') return;
    const v = value.trim();
    if (!/^\/(?:api(?:\/|$)|graphql(?:\/|$)|rest\/|v\d+\/)/i.test(v)) return;
    const pathOnly = v.split(/[?#]/)[0];
    if (pathOnly && pathOnly.length > 1) out.add(pathOnly);
  };
  walk.simple(ast, {
    Literal(node) {
      consider(node.value);
    },
    TemplateLiteral(node) {
      if (node.quasis && node.quasis.length) {
        const q = node.quasis[0];
        consider((q.value && (q.value.cooked || q.value.raw)) || '');
      }
    },
  });
  return [...out];
}

export function extractJsUrls(js, jsUrl, baseUrls = [], options = {}) {
  const includeDataAssets = options.includeDataAssets === true;
  // A string literal whose target is a data/binary asset file is real content even
  // when its type is "other" (.glb, .json, .bin, font metrics...). Callers that only
  // want well-known media types leave this off.
  const isDataAsset = (value) => includeDataAssets && isDataAssetUrl(value);
  const out = [];
  const ast = parseJs(js);
  if (!ast) return out;
  const bases = baseUrls && baseUrls.length ? baseUrls : [new URL(jsUrl).origin + '/'];
  walk.simple(ast, {
    Literal(node) {
      if (typeof node.value !== 'string') return;
      const value = node.value;
      if (!value) return;
      if (value.indexOf('<') !== -1) {
        // Markup assembled in a string: capture the URL-bearing attributes it references.
        for (const u of extractEmbeddedHtmlUrls(value)) {
          if (inferTypeFromUrl(u) === 'other' && !isDataAsset(u)) continue;
          try {
            out.push(new URL(u, jsUrl).href);
          } catch {
            /* ignore */
          }
        }
      }
      if (looksLikeHttpOrRoot(value)) {
        if (inferTypeFromUrl(value) === 'other' && !isDataAsset(value)) return;
        try {
          out.push(new URL(value, jsUrl).href);
        } catch {
          /* ignore */
        }
        return;
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//') || value.startsWith('#') || /\s/.test(value)) {
        return;
      }
      // Relative asset-like literals (e.g. "images/logo.png") resolve against the document URL in JS.
      const type = inferTypeFromUrl(value);
      if (type === 'other' && !isDataAsset(value)) return;
      if (type === 'script' || type === 'stylesheet') {
        // Relative module/chunk paths resolve against the script URL, not the page URL.
        try {
          out.push(new URL(value, jsUrl).href);
        } catch {
          /* ignore */
        }
        return;
      }
      for (const base of bases) {
        try {
          out.push(new URL(value, base).href);
        } catch {
          /* ignore */
        }
      }
    },
  });
  return out;
}

/**
 * String literals that are the target of a programmatic `fetch(...)` /
 * `new Request(...)`. Such requests are part of the page graph, which the config
 * always keeps local (invariant S2, `@sys/xhr-local`). The asset-completion pass
 * uses this to capture them even when the browser never issued the request during
 * the crawl (e.g. a `fetch` that only fires after a GPU adapter becomes ready), so
 * a later policy that leaves the URL-derived type remote cannot strip them.
 */
export function extractJsFetchTargets(js, jsUrl, baseUrls = []) {
  const ast = parseJs(js);
  if (!ast) return [];
  const bases = baseUrls && baseUrls.length ? baseUrls : [new URL(jsUrl).origin + '/'];
  const out = new Set();
  const resolveValue = (value) => {
    if (typeof value !== 'string' || !value) return;
    if (looksLikeHttpOrRoot(value)) {
      try {
        out.add(new URL(value, jsUrl).href);
      } catch {
        /* ignore */
      }
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//') || value.startsWith('#') || /\s/.test(value)) {
      return;
    }
    const type = inferTypeFromUrl(value);
    if (type === 'other') return;
    if (type === 'script' || type === 'stylesheet') {
      try {
        out.add(new URL(value, jsUrl).href);
      } catch {
        /* ignore */
      }
      return;
    }
    for (const base of bases) {
      try {
        out.add(new URL(value, base).href);
      } catch {
        /* ignore */
      }
    }
  };

  // Texture/style loaders commonly build an array of literals and hand each entry to
  // `fetch` (e.g. `const srcs = [..]; srcs.map(s => fetch(s))`). Resolve those simple
  // `const name = <literal | array-of-literals>` bindings so the same URLs are found
  // whichever way the fetch is written.
  const nameLiterals = new Map();
  const collectLiterals = (node, acc) => {
    if (!node) return false;
    if (node.type === 'Literal' && typeof node.value === 'string') {
      acc.push(node.value);
      return true;
    }
    if (node.type === 'ArrayExpression') {
      let all = true;
      for (const el of node.elements) {
        if (!el || el.type === 'SpreadElement' || !collectLiterals(el, acc)) all = false;
      }
      return all;
    }
    return false;
  };
  walk.simple(ast, {
    VariableDeclarator(node) {
      if (node.id && node.id.type === 'Identifier' && node.init) {
        const acc = [];
        if (collectLiterals(node.init, acc)) {
          nameLiterals.set(node.id.name, (nameLiterals.get(node.id.name) || []).concat(acc));
        }
      }
    },
  });

  const argLiterals = (arg) => {
    if (!arg) return [];
    if (arg.type === 'Literal' && typeof arg.value === 'string') return [arg.value];
    if (arg.type === 'Identifier') return nameLiterals.get(arg.name) || [];
    return [];
  };
  const bodyFetches = (node) => {
    if (!node) return false;
    let found = false;
    try {
      walk.simple(node, {
        CallExpression(n) {
          if (n.callee && n.callee.type === 'Identifier' && n.callee.name === 'fetch') found = true;
        },
      });
    } catch {
      /* ignore */
    }
    return found;
  };

  walk.simple(ast, {
    CallExpression(node) {
      const callee = node.callee;
      if (!callee) return;
      if (callee.type === 'Identifier' && callee.name === 'fetch') {
        for (const v of argLiterals(node.arguments && node.arguments[0])) resolveValue(v);
        return;
      }
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.object &&
        callee.object.type === 'Identifier' &&
        callee.property &&
        ['map', 'forEach', 'flatMap'].includes(callee.property.name)
      ) {
        const literals = nameLiterals.get(callee.object.name);
        const cb = node.arguments && node.arguments[0];
        if (
          literals &&
          cb &&
          (cb.type === 'ArrowFunctionExpression' || cb.type === 'FunctionExpression') &&
          bodyFetches(cb.body)
        ) {
          for (const v of literals) resolveValue(v);
        }
      }
    },
    NewExpression(node) {
      if (node.callee && node.callee.type === 'Identifier' && node.callee.name === 'Request') {
        for (const v of argLiterals(node.arguments && node.arguments[0])) resolveValue(v);
      }
    },
  });
  return [...out];
}

export function extractJsonUrls(text, jsonUrl) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const out = [];
  const walkValue = (value) => {
    if (typeof value === 'string') {
      // Only values that name a known asset type are references; a bare relative
      // filename (e.g. an msdf font page "ya-hei-ascii.png") is resolved against
      // the JSON's own URL so sibling assets are captured too.
      if (inferTypeFromUrl(value) === 'other') return;
      try {
        out.push(new URL(value, jsonUrl).href);
      } catch {
        /* ignore */
      }
      return;
    }
    if (Array.isArray(value)) value.forEach(walkValue);
    else if (value && typeof value === 'object') Object.values(value).forEach(walkValue);
  };
  walkValue(data);
  return out;
}

export function extractAnchorUrls(html, pageUrl) {
  const out = [];
  const $ = loadHtmlForExtract(html);
  $('a[href], area[href]').each((_, el) => {
    const raw = $(el).attr('href');
    if (!raw || SKIP_PROTOCOL.test(raw) || raw.startsWith('#')) return;
    try {
      out.push(new URL(raw, pageUrl).href);
    } catch {
      /* ignore */
    }
  });
  return out;
}

export function extractManifestUrls(html, pageUrl) {
  const out = [];
  const $ = loadHtmlForExtract(html);
  $('link[rel][href]').each((_, el) => {
    const rel = String($(el).attr('rel') || '').toLowerCase().split(/\s+/);
    if (!rel.includes('manifest')) return;
    const raw = $(el).attr('href');
    if (!raw || SKIP_PROTOCOL.test(raw) || raw.startsWith('#')) return;
    try {
      out.push(new URL(raw, pageUrl).href);
    } catch {
      /* ignore */
    }
  });
  return out;
}

export function extractHtmlUrls(html, pageUrl) {
  const out = [];
  const $ = loadHtmlForExtract(html);
  const push = (raw) => {
    if (!raw || SKIP_PROTOCOL.test(raw) || raw.startsWith('#')) return;
    try {
      out.push(new URL(raw, pageUrl).href);
    } catch {
      /* ignore */
    }
  };
  for (const { selector, attr, kind } of EXTRACT_ATTRIBUTES) {
    $(selector).each((_, el) => {
      const raw = $(el).attr(attr);
      if (!raw) return;
      if (kind === 'srcset') {
        raw.split(',').forEach((part) => push(part.trim().split(/\s+/)[0]));
      } else {
        push(raw);
      }
    });
  }
  $('style').each((_, el) => {
    const css = $(el).html();
    if (css) out.push(...extractCssUrls(css, pageUrl));
  });
  $('[style]').each((_, el) => {
    const style = $(el).attr('style');
    if (style && style.includes('url(')) out.push(...extractCssUrls(`x{${style}}`, pageUrl));
  });
  $('script').each((_, el) => {
    if ($(el).attr('src')) return;
    const code = $(el).html();
    if (code) out.push(...extractJsUrls(code, pageUrl, [pageUrl]));
  });
  return out;
}

import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { effectivePolicy } from '../rules.js';
import { isStrictOffline } from '../domain/policy.js';
import { pageLocalUrl } from '../rewrite.js';
import { inferTypeFromUrl, safeJoin, urlInfo, RESOURCE_TYPES } from '../util.js';

const SKIP_PROTOCOL = /^(?:data|blob|about|javascript|mailto|tel|sms|file|ftp|ws|wss):/i;
const NON_RESOURCE_LINK_RELS = new Set([
  'canonical',
  'alternate',
  'preconnect',
  'dns-prefetch',
  'author',
  'help',
  'license',
  'next',
  'prev',
  'search',
  'me',
  'pingback',
  'webmention',
  'shortlink',
]);

// File-existence checks run once per reference (a page can reference the same asset
// many times), so results are memoized for the duration of a single `validateMirror`
// call. The cache is cleared on entry because files are stable while verifying.
const statCache = new Map();

function fileExists(p) {
  let hit = statCache.get(p);
  if (hit === undefined) {
    try {
      hit = fs.statSync(p).isFile();
    } catch {
      hit = false;
    }
    statCache.set(p, hit);
  }
  return hit;
}

function dirExists(p) {
  const key = 'd:' + p;
  let hit = statCache.get(key);
  if (hit === undefined) {
    try {
      hit = fs.statSync(p).isDirectory();
    } catch {
      hit = false;
    }
    statCache.set(key, hit);
  }
  return hit;
}

function stripQueryHash(raw) {
  return String(raw || '').split('#')[0].split('?')[0];
}

export function localRefExists(outDir, raw, basePath, baseUrlPath = basePath) {
  let value = stripQueryHash(raw).trim();
  if (!value) return false;
  let pathname;
  if (value.startsWith('/')) {
    pathname = value;
  } else {
    try {
      pathname = new URL(value, 'http://mirror.invalid' + (baseUrlPath || basePath || '/')).pathname;
    } catch {
      return false;
    }
  }
  let rel;
  if (basePath !== '/') {
    if (!pathname.startsWith(basePath)) return false;
    rel = pathname.slice(basePath.length);
  } else {
    rel = pathname.replace(/^\/+/, '');
  }
  try {
    rel = decodeURIComponent(rel);
  } catch {
    /* keep encoded */
  }
  rel = rel.replace(/^\/+/, '');
  if (!rel) return fileExists(path.join(outDir, 'index.html'));
  let target;
  try {
    target = safeJoin(outDir, rel);
  } catch {
    return false;
  }
  if (fileExists(target)) return true;
  if (dirExists(target) && fileExists(path.join(target, 'index.html'))) return true;
  if (!path.extname(rel) && fileExists(path.join(target, 'index.html'))) return true;
  return false;
}

function isRootRelative(raw) {
  return typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//');
}

function isExternalLike(raw) {
  if (typeof raw !== 'string') return false;
  const v = raw.trim();
  if (!v || v.startsWith('#') || SKIP_PROTOCOL.test(v)) return false;
  return /^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith('//');
}

function makeChecker({ outDir, ctx, rules, basePath, errors, pageOrigin }) {
  const mirrorBase = pageOrigin; // used to resolve relative refs in output pages

  const checkLocal = (raw, label, refBase) => {
    if (!localRefExists(outDir, raw, basePath, refBase)) {
      errors.push(`missing local file for ${label}: ${raw}`);
    }
  };

  const classifyRaw = (raw, baseUrl) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed.startsWith('#') || SKIP_PROTOCOL.test(trimmed)) return { skip: true };
    if (/^(?:mailto|tel|sms):/i.test(trimmed)) return { skip: true };
    if (isExternalLike(trimmed)) {
      let info;
      try {
        info = urlInfo(new URL(trimmed, baseUrl).href);
      } catch {
        return { skip: true };
      }
      if (!info) return { skip: true };
      return { external: true, info, raw: trimmed };
    }
    if (isRootRelative(trimmed)) {
      if (basePath !== '/' && !trimmed.startsWith(basePath)) {
        errors.push(`root-relative reference outside base path "${basePath}": ${trimmed}`);
        return { skip: true };
      }
      return { local: true, raw: trimmed };
    }
    return { local: true, raw: trimmed };
  };

  const checkResourceRef = (raw, type, baseUrl, label, refBase) => {
    const c = classifyRaw(raw, baseUrl);
    if (c.skip) return;
    if (c.local) {
      checkLocal(raw, label, refBase);
      return;
    }
    if (c.external) {
      const policy = effectivePolicy(rules, type || inferTypeFromUrl(c.raw), c.info);
      if (policy === 'local') {
        errors.push(`external reference remains for local policy (${type || inferTypeFromUrl(c.raw)}): ${raw}`);
      }
    }
  };

  const checkAnchorRef = (raw, baseUrl, label, refBase) => {
    const c = classifyRaw(raw, baseUrl);
    if (c.skip) return;
    if (c.local) checkLocal(raw, label, refBase);
  };

  const checkCss = (css, cssBaseUrl, label, refBase) => {
    let root;
    try {
      root = postcss.parse(css, { from: undefined });
    } catch {
      return;
    }
    const handleValue = (value) => {
      if (!value || !value.includes('url(')) return;
      valueParser(value).walk((node) => {
        if (node.type === 'function' && node.value.toLowerCase() === 'url') {
          const first = (node.nodes || []).find((n) => n.type === 'string' || n.type === 'word');
          if (first) checkResourceRef(first.value, inferTypeFromUrl(first.value), cssBaseUrl, label, refBase);
        }
      });
    };
    root.walkDecls((d) => handleValue(d.value));
    root.walkAtRules((rule) => {
      if (rule.name.toLowerCase() !== 'import') return;
      valueParser(rule.params).walk((node) => {
        if (node.type === 'string') checkResourceRef(node.value, 'stylesheet', cssBaseUrl, label, refBase);
        else if (node.type === 'function' && node.value.toLowerCase() === 'url') {
          const first = (node.nodes || []).find((n) => n.type === 'string' || n.type === 'word');
          if (first) checkResourceRef(first.value, 'stylesheet', cssBaseUrl, label, refBase);
        }
      });
    });
  };

  const checkHtmlFile = (html, pageUrl, label, refBase) => {
    const $ = cheerio.load(html);

    $('script[src]').each((_, el) => checkResourceRef($(el).attr('src'), 'script', pageUrl, `${label} script[src]`, refBase));
    $('link[href]').each((_, el) => {
      const $el = $(el);
      const rel = String($el.attr('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (rel.some((r) => NON_RESOURCE_LINK_RELS.has(r))) return;
      let type = 'other';
      if (rel.includes('stylesheet')) type = 'stylesheet';
      else if (rel.some((r) => r === 'icon' || r === 'shortcut' || r === 'apple-touch-icon' || r === 'mask-icon')) type = 'image';
      else if (rel.includes('preload') || rel.includes('modulepreload')) {
        const as = String($el.attr('as') || '').toLowerCase();
        type = ({ style: 'stylesheet', script: 'script', font: 'font', image: 'image', video: 'media', audio: 'media', track: 'media', document: 'document', fetch: 'fetch' })[as] || 'other';
      }
      checkResourceRef($el.attr('href'), type, pageUrl, `${label} link[href]`, refBase);
    });

    const attrChecks = [
      ['img[src]', 'src', 'image'],
      ['img[srcset]', 'srcset', 'image'],
      ['img[data-src]', 'data-src', 'image'],
      ['img[data-srcset]', 'data-srcset', 'image'],
      ['source[src]', 'src', null],
      ['source[srcset]', 'srcset', null],
      ['video[src]', 'src', 'media'],
      ['video[poster]', 'poster', 'image'],
      ['audio[src]', 'src', 'media'],
      ['track[src]', 'src', 'media'],
      ['iframe[src]', 'src', 'document'],
      ['frame[src]', 'src', 'document'],
      ['embed[src]', 'src', 'other'],
      ['object[data]', 'data', 'other'],
      ['input[type="image"][src]', 'src', 'image'],
      ['[data-bg]', 'data-bg', null],
      ['[data-cover]', 'data-cover', null],
      ['[data-image]', 'data-image', null],
      ['[data-lazy-src]', 'data-lazy-src', null],
      ['[data-lazy-srcset]', 'data-lazy-srcset', null],
    ];
    for (const [selector, attr, fixedType] of attrChecks) {
      $(selector).each((_, el) => {
        const raw = $(el).attr(attr);
        if (!raw) return;
        const typeFor = (u) => fixedType || inferTypeFromUrl(u);
        if (attr.endsWith('srcset')) {
          if (/data:/i.test(raw)) return;
          raw.split(',').forEach((part) => {
            const m = part.match(/^(\s*)(\S+)/);
            if (m) checkResourceRef(m[2], typeFor(m[2]), pageUrl, `${label} ${selector}`, refBase);
          });
        } else {
          checkResourceRef(raw, typeFor(raw), pageUrl, `${label} ${selector}`, refBase);
        }
      });
    }

    $('style').each((_, el) => {
      const css = $(el).html();
      if (css) checkCss(css, pageUrl, `${label} <style>`, refBase);
    });
    $('[style]').each((_, el) => {
      const style = $(el).attr('style');
      if (style && style.includes('url(')) checkCss(`x{${style}}`, pageUrl, `${label} style=""`, refBase);
    });

    // Anchor links are intentionally left untouched for unmirrored routes (the runtime
    // redirects them to the live origin on click), so they are not treated as local assets.
  };

  return { checkHtmlFile, checkCss, checkResourceRef };
}

export function validateMirror({ outDir, ctx, rules, origin, basePath, buildWarnings = [] }) {
  statCache.clear();
  const errors = [];
  const warnings = [...buildWarnings];
  const pageOrigin = origin + '/';

  for (const [key, record] of ctx.resourceIndex.entries()) {
    if (!record.localPath) {
      errors.push(`resource has no output path: ${key}`);
      continue;
    }
    if (!fileExists(path.join(outDir, record.localPath))) {
      errors.push(`missing output file for resource ${key}: ${record.localPath}`);
    }
  }
  for (const record of ctx.xhr) {
    if (!record.localPath || !fileExists(path.join(outDir, record.localPath))) {
      errors.push(`missing output file for cached request ${record.canonical}: ${record.localPath}`);
    }
  }
  for (const page of ctx.pages.values()) {
    if (!page.localPath || !fileExists(path.join(outDir, page.localPath))) {
      errors.push(`missing output file for page ${page.url}: ${page.localPath}`);
    }
  }
  if (ctx.runtimeSrc && !fileExists(path.join(outDir, stripQueryHash(ctx.runtimeSrc).slice(basePath.length)))) {
    errors.push(`missing runtime script: ${ctx.runtimeSrc}`);
  }

  const checker = makeChecker({ outDir, ctx, rules, basePath, errors, pageOrigin });

  for (const page of ctx.pages.values()) {
    if (!page.localPath) continue;
    const file = path.join(outDir, page.localPath);
    if (!fileExists(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    // Relative references resolve against the page's public URL, not its directory-index file path.
    checker.checkHtmlFile(html, page.url, page.localPath, pageLocalUrl({ basePath }, page.localPath, page.url));
  }

  // CSS/JS resources: validate CSS references (JS is runtime-interpreted).
  for (const record of ctx.resources) {
    if (!record.localPath) continue;
    const file = path.join(outDir, record.localPath);
    if (!fileExists(file)) continue;
    if (/\.css$/i.test(record.localPath) || /css/i.test(record.contentType || '')) {
      const css = fs.readFileSync(file, 'utf8');
      checker.checkCss(css, record.finalUrl || record.canonical, record.localPath, basePath + record.localPath);
    }
  }

  // Sanity: strict offline mirrors should only have local resource records.
  const strict = isStrictOffline(rules);
  if (strict) {
    for (const type of RESOURCE_TYPES) {
      const policy = effectivePolicy(rules, type, null);
      if (type !== 'document' && policy !== 'local') {
        errors.push(`full preset has non-local policy for ${type}: ${policy}`);
      }
    }
  }

  return { errors, warnings };
}

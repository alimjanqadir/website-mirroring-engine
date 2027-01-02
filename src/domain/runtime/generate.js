import { canonicalPageKey, canonicalizeUrl, encodePairs } from '../url.js';
import { replayRequestKey } from '../replay.js';

// The browser runtime must compute the *same* canonical keys as the build so that
// captured responses and rewritten URLs line up (invariant S8). Rather than keep a
// second copy of the algorithm, embed the source of the domain functions verbatim.
function inline(fn) {
  return String(fn).replace(/^export\s+/, '');
}

const SHARED_URL_CODE = [
  `var encodePairs = ${inline(encodePairs)};`,
  `var canonicalizeUrl = ${inline(canonicalizeUrl)};`,
  `var canonicalPageKey = ${inline(canonicalPageKey)};`,
  `var replayRequestKey = ${inline(replayRequestKey)};`,
  'var canonicalUrl = canonicalizeUrl;',
  'var canonicalPage = canonicalPageKey;',
].join('\n  ');

const RUNTIME_CODE = `/* Generic offline mirror runtime (generated). */
(function () {
  'use strict';
  var D = __MIRROR_DATA__;
  var ORIGIN = D.origin;
  var BASE_PATH = D.basePath || '/';
  var BASE_TRIM = BASE_PATH.replace(/\\/+$/, '');
  var STRICT = !!D.strictOffline;
  var RESOURCES = D.resources || {};
  var PAGES = D.pages || {};
  var XHR = D.xhr || {};
  var REPLAY = D.replay || {};
  var REPLAY_FAMILIES = REPLAY.families || {};
  var REPLAY_ROUTES = (REPLAY.routes || []).map(function (src) {
    try { return new RegExp(src); } catch (e) { return null; }
  }).filter(Boolean);
  // Content-derived tag of the whole mirror, appended to every local file URL fetched below.
  // A rebuilt mirror yields a new tag, so the URL changes and an HTTP cache can never serve a
  // previous build's body - which matters because these fetches use force-cache and would
  // otherwise never revalidate (a stale catalog froze the page on old content).
  var VERSION = D.version || '';

  var scriptEl = document.currentScript;
  var BASE = (function () {
    try {
      var src = scriptEl && scriptEl.src ? scriptEl.src : location.href;
      return new URL('../', src).href;
    } catch (e) {
      return location.origin + BASE_PATH;
    }
  })();

  /* Shared canonicalization (embedded from domain/url.js). */
  __MIRROR_SHARED_URL__

  function stripBase(pathname) {
    var p = String(pathname || '');
    if (BASE_TRIM && (p === BASE_TRIM || p.indexOf(BASE_TRIM + '/') === 0)) {
      p = p.slice(BASE_TRIM.length) || '/';
    }
    return p || '/';
  }

  function isUnderBase(pathname) {
    // A root deployment (BASE_PATH '/') mounts everything at the base, so every path is
    // under it; a project deployment only covers its BASE_TRIM prefix.
    if (!BASE_TRIM) return true;
    return pathname === BASE_TRIM || pathname.indexOf(BASE_TRIM + '/') === 0;
  }

  // Pathnames (relative to the mirror root) that actually exist in the output.
  var LOCAL_FILES = {};
  (function () {
    for (var pk in PAGES) {
      var rel = PAGES[pk];
      LOCAL_FILES['/' + rel] = 1;
      if (/index\\.html$/.test(rel)) LOCAL_FILES['/' + rel.slice(0, -'index.html'.length)] = 1;
    }
    for (var rk in RESOURCES) {
      LOCAL_FILES['/' + RESOURCES[rk]] = 1;
    }
  })();

  function isKnownLocalPath(pathname) {
    var p = stripBase(pathname);
    if (LOCAL_FILES[p] || LOCAL_FILES[p + '/']) return true;
    if (p.charAt(p.length - 1) === '/' && LOCAL_FILES[p.slice(0, -1)]) return true;
    if (p.indexOf('/_mirror/') === 0) return true;
    return false;
  }

  // Client routes that render from a replay bundle (declared via the replay route
  // config). Such routes have no per-route page file, so they must not be bounced to
  // the live origin - the site's own client router renders them from replayed data.
  function isAllowedRoute(pathname) {
    var p = stripBase(pathname);
    for (var i = 0; i < REPLAY_ROUTES.length; i++) {
      if (REPLAY_ROUTES[i].test(p)) return true;
    }
    return false;
  }

  // Convert any request URL to the canonical URL of the original site.
  function originalCanonical(raw, base) {
    var u;
    try { u = new URL(String(raw), base || location.href); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.origin === location.origin) {
      var p = stripBase(u.pathname);
      return ORIGIN + p + encodePairs(u.search);
    }
    return u.origin + u.pathname + encodePairs(u.search);
  }

  function originalUrlForPassThrough(raw, base) {
    var u;
    try { u = new URL(String(raw), base || location.href); } catch (e) { return String(raw); }
    if (u.origin === location.origin) {
      var p = stripBase(u.pathname);
      return ORIGIN + p + u.search + u.hash;
    }
    return u.href;
  }

  function localFileUrl(relPath) {
    var url = new URL(relPath, BASE);
    if (VERSION) url.searchParams.set('v', VERSION);
    return url.href;
  }

  function jsonResponse(status, obj) {
    return new Response(JSON.stringify(obj), {
      status: status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }

  function lookupXhr(method, raw, base) {
    var m = String(method || 'GET').toUpperCase();
    var key = originalCanonical(raw, base);
    if (!key) return { miss: true, key: null, method: m };
    var hit = XHR[m + ' ' + key];
    if (!hit && (m === 'GET' || m === 'HEAD')) hit = XHR['GET ' + key] || XHR['HEAD ' + key];
    return { hit: hit || null, key: key, method: m };
  }

  function sanitizeStatus(st) {
    st = Number(st) || 200;
    if (st < 200 || st > 599 || st === 204 || st === 304) st = 200;
    return st;
  }

  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;

  // ---- replay bundles -------------------------------------------------------
  // A whole family of same-template requests (one detail endpoint, called once per
  // id) is compiled into a single local file. When the page issues such a request we
  // answer it from that file instead of a per-request capture, so thousands of
  // detail routes work offline without a page per route.
  function b64ToBytes(b64) {
    var bin = atob(b64 || '');
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  // Match a request against a declared replay family; null when it is not replayable.
  function replayResolve(method, raw, base) {
    var m = String(method || 'GET').toUpperCase();
    var canon = originalCanonical(raw, base);
    if (!canon) return null;
    var u;
    try { u = new URL(canon); } catch (e) { return null; }
    var families = REPLAY_FAMILIES[m + ' ' + u.origin + u.pathname];
    if (!families) return null;
    if (!Array.isArray(families)) families = [families];
    var fam = null;
    for (var f = 0; f < families.length && !fam; f++) {
      var fixed = families[f].fixedParams || [];
      var hit = true;
      for (var i = 0; i < fixed.length; i++) {
        if (u.searchParams.get(fixed[i][0]) !== fixed[i][1]) { hit = false; break; }
      }
      if (hit) fam = families[f];
    }
    if (!fam) return null;
    var key = replayRequestKey(m, canon, fam.keyParams);
    if (!key) return null;
    return { key: key, file: fam.file };
  }

  var REPLAY_BUNDLES = {};
  // Resolve a replay hit to { status, contentType, bytes }, or null when the bundle
  // has no entry for the key (e.g. an id that was not discovered).
  function loadReplayEntry(found) {
    if (!nativeFetch) return Promise.resolve(null);
    var pending = REPLAY_BUNDLES[found.file];
    if (!pending) {
      pending = nativeFetch(localFileUrl(found.file), { cache: 'force-cache' }).then(function (r) {
        return r.ok ? r.json() : {};
      }, function () { return {}; });
      REPLAY_BUNDLES[found.file] = pending;
    }
    return pending.then(function (bundle) {
      var entry = bundle && bundle[found.key];
      if (!entry) return null;
      return {
        status: sanitizeStatus(entry.s),
        contentType: entry.ct || 'application/json; charset=utf-8',
        bytes: b64ToBytes(entry.b),
      };
    }, function () { return null; });
  }

  if (nativeFetch) {
    window.fetch = function (input, init) {
      var method = (init && init.method) || (input && input.method) || 'GET';
      var raw = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
      if (/^(data|blob|about|javascript):/i.test(raw)) return nativeFetch(input, init);
      var base = document.baseURI || location.href;
      var found = lookupXhr(method, raw, base);
      if (found.hit) {
        return nativeFetch(localFileUrl(found.hit.p), { cache: 'force-cache' }).then(function (r) {
          if (!r.ok) return jsonResponse(404, {});
          return r.arrayBuffer().then(function (buf) {
            var headers = { 'Content-Type': found.hit.ct || 'application/octet-stream' };
            return new Response(buf, { status: sanitizeStatus(found.hit.s), headers: headers });
          });
        }, function () { return jsonResponse(404, {}); });
      }
      // A whole-family replay bundle answers the per-id detail requests offline.
      var replayHit = replayResolve(method, raw, base);
      if (replayHit) {
        return loadReplayEntry(replayHit).then(function (entry) {
          if (entry) {
            return new Response(entry.bytes, {
              status: entry.status,
              headers: { 'Content-Type': entry.contentType }
            });
          }
          if (STRICT) return jsonResponse(404, {});
          return nativeFetch(originalUrlForPassThrough(raw, base), init);
        }, function () {
          if (STRICT) return jsonResponse(404, {});
          return nativeFetch(originalUrlForPassThrough(raw, base), init);
        });
      }
      // A script can also fetch a captured non-XHR asset (image, model, font data...).
      // Serve it from the mirror so runtime loads work offline in every preset.
      var resourceRel = lookupResourceByRaw(raw, base);
      if (resourceRel) {
        return nativeFetch(localFileUrl(resourceRel), { cache: 'force-cache' }).then(function (r) {
          if (!r.ok) return jsonResponse(404, {});
          var ct = r.headers.get('content-type') || 'application/octet-stream';
          return r.arrayBuffer().then(function (buf) {
            return new Response(buf, { status: r.status || 200, headers: { 'Content-Type': ct } });
          });
        }, function () { return jsonResponse(404, {}); });
      }
      var originalKey = originalCanonical(raw, base);
      var sameAsOriginSite = originalKey && originalKey.indexOf(ORIGIN + '/') === 0;
      if (isLocalMirrorRequest(raw, base)) return nativeFetch(input, init);
      if (STRICT) {
        if (found.method === 'GET' || found.method === 'HEAD') return Promise.resolve(jsonResponse(404, {}));
        return Promise.resolve(jsonResponse(403, { ok: false, error: 'This request is not available in the offline mirror.' }));
      }
      if (found.method === 'GET' || found.method === 'HEAD') {
        return nativeFetch(originalUrlForPassThrough(raw, base), init);
      }
      if (sameAsOriginSite) {
        return nativeFetch(originalUrlForPassThrough(raw, base), init);
      }
      return nativeFetch(input, init);
    };
  }

  (function () {
    var X = window.XMLHttpRequest;
    if (!X || !X.prototype) return;
    var nativeOpen = X.prototype.open;
    var nativeSend = X.prototype.send;

    // Populate a mirrored XHR result synchronously-ish (next tick) without a network hop.
    function deliver(xhr, status, text) {
      setTimeout(function () {
        try {
          var rt = xhr.responseType;
          Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true });
          Object.defineProperty(xhr, 'status', { value: status, configurable: true });
          Object.defineProperty(xhr, 'statusText', { value: status === 404 ? 'Not Found' : status === 403 ? 'Forbidden' : 'OK', configurable: true });
          Object.defineProperty(xhr, 'responseText', { value: text, configurable: true });
          Object.defineProperty(xhr, 'response', { value: rt === 'json' ? JSON.parse(text) : text, configurable: true });
        } catch (e) {}
        try { xhr.dispatchEvent(new Event('readystatechange')); } catch (e) {}
        try { xhr.dispatchEvent(new Event('load')); } catch (e) {}
        try { xhr.dispatchEvent(new Event('loadend')); } catch (e) {}
        if (typeof xhr.onreadystatechange === 'function') { try { xhr.onreadystatechange(); } catch (e) {} }
        if (typeof xhr.onload === 'function') { try { xhr.onload(); } catch (e) {} }
      }, 0);
    }

    X.prototype.open = function (method, url) {
      this.__mirrorReq = { method: String(method || 'GET').toUpperCase(), url: String(url), args: arguments };
      return nativeOpen.apply(this, arguments);
    };
    X.prototype.send = function () {
      var info = this.__mirrorReq;
      var sendArgs = arguments;
      if (!info) return nativeSend.apply(this, arguments);
      var xhr = this;
      var base = document.baseURI || location.href;
      var found = lookupXhr(info.method, info.url, base);
      if (found.hit) {
        nativeOpen.call(this, info.method, localFileUrl(found.hit.p));
        return nativeSend.apply(this, sendArgs);
      }
      // A whole-family replay bundle answers the per-id detail requests offline.
      var replayHit = replayResolve(info.method, info.url, base);
      if (replayHit) {
        var miss = function () {
          if (STRICT) {
            deliver(xhr, 404, '{}');
            return;
          }
          nativeOpen.call(xhr, info.method, originalUrlForPassThrough(info.url, base));
          nativeSend.apply(xhr, sendArgs);
        };
        loadReplayEntry(replayHit).then(function (entry) {
          if (!entry) return miss();
          var text = '';
          try { text = new TextDecoder().decode(entry.bytes); } catch (e) { text = ''; }
          deliver(xhr, entry.status, text);
        }, miss);
        return undefined;
      }
      // Serve a captured non-XHR asset requested over XHR, like the fetch path above.
      var resourceRel = lookupResourceByRaw(info.url, base);
      if (resourceRel) {
        nativeOpen.call(this, info.method, localFileUrl(resourceRel));
        return nativeSend.apply(this, sendArgs);
      }
      // A fetch/XHR to an already-rewritten mirror-local path: the initial open() already
      // used the local URL, so just send without re-targeting the live origin.
      if (isLocalMirrorRequest(info.url, base)) return nativeSend.apply(this, sendArgs);
      if (STRICT) {
        var status = (info.method === 'GET' || info.method === 'HEAD') ? 404 : 403;
        var text = status === 403 ? JSON.stringify({ ok: false, error: 'This request is not available in the offline mirror.' }) : '{}';
        deliver(this, status, text);
        return undefined;
      }
      nativeOpen.call(this, info.method, originalUrlForPassThrough(info.url, base));
      return nativeSend.apply(this, sendArgs);
    };
  })();

  try {
    if (navigator.sendBeacon) navigator.sendBeacon = function () { return true; };
  } catch (e) {}

  var clickGuard = false;
  function armClickGuard() {
    clickGuard = true;
    try { setTimeout(function () { clickGuard = false; }, 0); } catch (e) { clickGuard = false; }
  }

  (function () {
    var H = window.history;
    if (!H || !H.pushState || !H.replaceState) return;
    ['pushState', 'replaceState'].forEach(function (k) {
      var orig = H[k];
      H[k] = function (state, title, url) {
        var nextUrl = url;
        if (typeof nextUrl === 'string' && nextUrl.charAt(0) === '/' && nextUrl.charAt(1) !== '/') {
          if (BASE_TRIM && !isUnderBase(nextUrl.split(/[?#]/)[0])) nextUrl = BASE_TRIM + nextUrl;
        }
        // SPA routers synchronously push client routes during click handling. When a click
        // leads to an unmirrored route, send the visit to the live origin instead of letting
        // the router fall over a missing route - but never while the site's own click handler
        // is doing something else (embedding an iframe, opening a lightbox, etc.).
        if (clickGuard && nextUrl !== undefined && nextUrl !== null && nextUrl !== '') {
          var next;
          try { next = new URL(String(nextUrl), location.href); } catch (e) { next = null; }
          if (
            next &&
            (next.protocol === 'http:' || next.protocol === 'https:') &&
            next.origin === location.origin &&
            !isKnownLocalPath(next.pathname) &&
            !isAllowedRoute(next.pathname)
          ) {
            location.href = ORIGIN + stripBase(next.pathname) + next.search + next.hash;
            return undefined;
          }
        }
        return orig.call(H, state, title, nextUrl);
      };
    });
  })();

  function lookupResourceByRaw(raw, base) {
    if (typeof raw !== 'string' || !raw) return null;
    var trimmed = raw.trim();
    if (!trimmed || trimmed.charAt(0) === '#' || /^(data|blob|about|javascript|mailto|tel):/i.test(trimmed)) return null;
    var canon = originalCanonical(trimmed, base || location.href);
    if (!canon) return null;
    return RESOURCES[canon] || null;
  }

  // A fetch/XHR whose URL the build already rewrote to a mirror-local path (e.g.
  // /_mirror/assets/<hash>.php, or a capture placed at its natural path). The URL already
  // points at a real file, so serve it natively rather than bouncing the request to the live
  // origin. The check is path-based and ignores any version query the build preserved, but a
  // query still rules it out when the path is not a known local file: such a request names a
  // distinct origin resource (e.g. /api/x.php?page=2) that must re-resolve, not be served the
  // wrong local body.
  function isLocalMirrorRequest(raw, base) {
    if (typeof raw !== 'string' || !raw) return false;
    var abs;
    try { abs = new URL(raw, base || location.href); } catch (e) { return false; }
    if (abs.origin !== location.origin) return false;
    if (abs.pathname.indexOf(BASE_PATH + '_mirror/') === 0) return true;
    if (abs.search) return false;
    return isUnderBase(abs.pathname) && isKnownLocalPath(abs.pathname);
  }

  function resolveDynamicResource(raw, base) {
    if (typeof raw !== 'string' || !raw) return raw;
    var trimmed = raw.trim();
    if (!trimmed || trimmed.charAt(0) === '#' || /^(data|blob|about|javascript|mailto|tel):/i.test(trimmed)) return raw;
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) return raw;
    var abs;
    try {
      abs = new URL(trimmed, base || location.href);
    } catch (e) {
      return raw;
    }
    var mirrorOrigin = new URL(location.origin).origin;
    var siteOrigin = new URL(ORIGIN).origin;
    var target;
    if (abs.origin === mirrorOrigin) {
      if (abs.pathname.indexOf(BASE_PATH + '_mirror/') === 0) return raw;
      // The build already rewrote this reference to a file that exists in the mirror. Leave
      // it untouched: re-resolving it would bounce the asset to the live origin (the tables
      // key on the origin URL, not the mirror path), which breaks the offline copy's CSS/JS.
      // Any version query the build preserved stays with it.
      if (isUnderBase(abs.pathname) && isKnownLocalPath(abs.pathname)) return raw;
      var p = stripBase(abs.pathname);
      target = siteOrigin + p + encodePairs(abs.search) + abs.hash;
    } else if (abs.origin === siteOrigin) {
      target = siteOrigin + abs.pathname + encodePairs(abs.search) + abs.hash;
    } else {
      return raw;
    }
    var pageKey = canonicalPage(target);
    var pageRel = pageKey ? PAGES[pageKey] : null;
    if (pageRel) {
      var pageLocal = pageRel.endsWith('index.html') ? BASE_PATH + pageRel.slice(0, -'index.html'.length) : BASE_PATH + pageRel;
      if (abs.origin === mirrorOrigin && abs.pathname === pageLocal) return raw;
      return pageLocal + abs.search + abs.hash;
    }
    var rel = lookupResourceByRaw(trimmed, base);
    if (rel) {
      var localPath = BASE_PATH + rel;
      if (abs.origin === mirrorOrigin && abs.pathname === localPath) return raw;
      return localPath;
    }
    if (STRICT) return raw;
    return target;
  }

  function fixSrcset(value, base) {
    if (typeof value !== 'string' || value.indexOf('data:') === 0) return value;
    return value.split(',').map(function (part) {
      var m = part.match(/^(\\s*)(\\S+)([\\s\\S]*)$/);
      if (!m) return part;
      return m[1] + resolveDynamicResource(m[2], base) + m[3];
    }).join(',');
  }

  function fixStyleAttr(el) {
    var v = el.getAttribute && el.getAttribute('style');
    if (!v || v.indexOf('url(') < 0) return;
    var nv = v.replace(/url\\(\\s*(['"]?)([^)'"]+)\\1\\s*\\)/g, function (mm, q, u) {
      var next = resolveDynamicResource(u, document.baseURI || location.href);
      return 'url(' + q + next + q + ')';
    });
    if (nv !== v) el.setAttribute('style', nv);
  }

  function fixAttr(el, attr) {
    var v = el.getAttribute && el.getAttribute(attr);
    if (!v) return;
    var nv = (attr === 'srcset' || attr === 'data-srcset' || attr === 'data-lazy-srcset')
      ? fixSrcset(v, document.baseURI || location.href)
      : resolveDynamicResource(v, document.baseURI || location.href);
    if (nv !== v) el.setAttribute(attr, nv);
  }

  function fixElement(el) {
    if (!el || el.nodeType !== 1) return;
    var tag = el.tagName;
    if (tag === 'A' || tag === 'AREA') return;
    if (tag === 'SCRIPT') { fixAttr(el, 'src'); return; }
    if (tag === 'LINK') { fixAttr(el, 'href'); fixStyleAttr(el); return; }
    if (tag === 'IMG' || tag === 'SOURCE') {
      fixAttr(el, 'src'); fixAttr(el, 'srcset'); fixAttr(el, 'data-src'); fixAttr(el, 'data-srcset'); fixStyleAttr(el); return;
    }
    if (tag === 'VIDEO') { fixAttr(el, 'src'); fixAttr(el, 'poster'); fixStyleAttr(el); return; }
    if (tag === 'AUDIO' || tag === 'TRACK' || tag === 'EMBED' || tag === 'IFRAME' || tag === 'FRAME') {
      fixAttr(el, 'src'); fixStyleAttr(el); return;
    }
    ['data-bg', 'data-cover', 'data-image', 'data-lazy-src', 'data-src', 'data-srcset', 'data-lazy-srcset'].forEach(function (a) { fixAttr(el, a); });
    fixStyleAttr(el);
  }

  function fixTree(root) {
    if (!root) return;
    if (root.nodeType === 1) fixElement(root);
    if (!root.querySelectorAll) return;
    var list = root.querySelectorAll('img,source,video,audio,track,embed,iframe,frame,script,link,[style*="url("],[data-src],[data-srcset],[data-bg],[data-cover],[data-image],[data-lazy-src]');
    for (var i = 0; i < list.length; i++) fixElement(list[i]);
  }

  var mutationTimer = null;
  function onMutations(mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var m = mutations[i];
      if (m.type === 'childList') {
        for (var j = 0; j < m.addedNodes.length; j++) {
          var n = m.addedNodes[j];
          if (n.nodeType === 1) fixTree(n);
        }
      } else if (m.type === 'attributes') {
        var t = m.target;
        if (t && t.nodeType === 1) fixElement(t);
      }
    }
  }

  function startObserver() {
    try {
      var mo = new MutationObserver(onMutations);
      mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'srcset', 'href', 'poster', 'style', 'data-src', 'data-srcset', 'data-bg', 'data-cover', 'data-image']
      });
    } catch (e) {}
    fixTree(document);
    // Register after SPA routers (which attach during hydration) so their click handling wins.
    window.addEventListener('click', onClick, false);
  }

  function isIgnoredHref(raw) {
    if (!raw || raw.charAt(0) === '#') return true;
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:/i.test(raw)) return true;
    return false;
  }

  // The mirror-local URL an anchor click should lead to, or null when the link needs no help
  // (a foreign or in-page reference, or a file already local to the mirror). A "same" match marks
  // an anchor that already points exactly at that URL, so the browser default is already right.
  function anchorDestination(a) {
    var raw = a.getAttribute('href') || '';
    if (isIgnoredHref(raw)) return null;
    var u;
    try { u = new URL(raw, location.href); } catch (err) { return null; }
    var mirrorOrigin = new URL(location.origin).origin;
    var siteOrigin = new URL(ORIGIN).origin;
    var isMirror = u.origin === mirrorOrigin;
    var isSite = u.origin === siteOrigin;
    if (!isMirror && !isSite) return null;
    if (isMirror && u.pathname.indexOf(BASE_PATH + '_mirror/') === 0) return null;
    var originalPath = isMirror ? stripBase(u.pathname) : u.pathname;
    var originalTarget = siteOrigin + originalPath + u.search + u.hash;
    var dest;

    // A mirrored page (a document with its own file): point at that local file.
    var pageKey = canonicalPage(originalTarget, location.href);
    var pageRel = pageKey ? PAGES[pageKey] : null;
    if (!pageRel) {
      var pageKeyNoQuery = canonicalPage(siteOrigin + originalPath);
      pageRel = pageKeyNoQuery ? PAGES[pageKeyNoQuery] : null;
    }
    if (pageRel) {
      dest = (pageRel.endsWith('index.html') ? BASE_PATH + pageRel.slice(0, -'index.html'.length) : BASE_PATH + pageRel) + u.search + u.hash;
    } else {
      // A mirrored resource (image, stylesheet, media, ...): its own local file.
      var canon = originalCanonical(raw, location.href);
      var resourceRel = canon ? RESOURCES[canon] : null;
      if (resourceRel) {
        dest = BASE_PATH + resourceRel + u.search + u.hash;
      } else if (isAllowedRoute(u.pathname)) {
        // A client route the mirror answers from a replay bundle: keep the visit inside the
        // mirror. The route has no page file, but the host's deep-link fallback (404.html)
        // boots the site's own router at this path, so a new tab or shared link stays offline.
        dest = BASE_TRIM + originalPath + u.search + u.hash;
      } else {
        // Any other route: the live origin, never a missing local path.
        dest = originalTarget;
      }
    }
    var abs;
    try { abs = new URL(dest, location.href); } catch (err) { abs = null; }
    return {
      url: dest,
      same: !!abs && isMirror && u.origin === abs.origin && u.pathname === abs.pathname && u.search === abs.search && u.hash === abs.hash,
    };
  }

  // Whether this activation opens the link somewhere other than this tab: a middle/modified
  // click, or a non-_self target. Those cannot be taken over, so the href must already be right.
  function opensElsewhere(e, a) {
    var target = a.target || '';
    return e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (target && target !== '_self');
  }

  function onClick(e) {
    if (e.defaultPrevented) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.hasAttribute('download')) return;
    var dest = anchorDestination(a);
    if (!dest) return;
    if (opensElsewhere(e, a)) {
      // The browser opens it (new tab/iframe/...); just make sure the href is correct.
      if (!dest.same) a.setAttribute('href', dest.url);
      return;
    }
    if (dest.same) return;
    e.preventDefault();
    location.href = dest.url;
  }

  // A middle-button, modified or right click - or any non-_self target - navigates in another
  // browsing context (a new tab, window, or the right-click menu). The runtime never receives a
  // click it can take over for those, so fix the anchor's href on pointer-down, before the
  // browser acts on it. A plain same-tab left click is left alone, so the site's own router
  // keeps handling it client-side.
  function onPointerDown(e) {
    if (e.defaultPrevented) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.hasAttribute('download')) return;
    if (!opensElsewhere(e, a)) return;
    var dest = anchorDestination(a);
    if (dest && !dest.same) a.setAttribute('href', dest.url);
  }

  // Capture-phase guard: SPA routers attach click handlers during hydration and would
  // otherwise handle links to routes that were not mirrored, ending in a client error.
  // Instead of stopping the click before the site's own handlers run (which breaks
  // iframe embeds, lightboxes and other in-page interactions), remember that a click is
  // in flight and let the history patch below redirect only client-side route changes
  // that point at unmirrored paths.
  function onClickCapture(e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.hasAttribute('download')) return;
    var raw = a.getAttribute('href') || '';
    if (isIgnoredHref(raw)) return;
    var u;
    try { u = new URL(raw, location.href); } catch (err) { return; }
    var mirrorOrigin = new URL(location.origin).origin;
    var siteOrigin = new URL(ORIGIN).origin;
    if (u.origin !== mirrorOrigin && u.origin !== siteOrigin) return;
    armClickGuard();
  }
  window.addEventListener('click', onClickCapture, true);
  // Runs before the browser acts on a new-tab/right-click/middle-click activation, so a link
  // that opens in another context still lands on the mirror-local URL instead of the host root.
  window.addEventListener('mousedown', onPointerDown, true);

  window.__MIRROR__ = {
    origin: ORIGIN,
    basePath: BASE_PATH,
    base: BASE,
    strictOffline: STRICT,
    canonicalUrl: canonicalUrl,
    resolveResource: resolveDynamicResource,
    isLocalPath: function (p) { return !!RESOURCES[canonicalUrl(p, location.href)]; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  } else {
    startObserver();
  }
})();`;

export function buildRuntimeScript(data) {
  const json = JSON.stringify(data || {}).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return RUNTIME_CODE.replace('__MIRROR_SHARED_URL__', () => SHARED_URL_CODE).replace('__MIRROR_DATA__', () => json);
}

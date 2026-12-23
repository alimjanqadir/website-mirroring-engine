import { promises as fsp } from 'node:fs';

/**
 * A **capture log** is the serializable record a capture source produces and the
 * build stage consumes: every page, resource and cached request, with bodies
 * embedded as base64. It is the seam that makes the build stage testable without a
 * browser — `deserializeCaptureLog(readCaptureLog(fixture))` yields exactly the
 * shape `MirrorCrawler.crawl()` returns.
 */
export const CAPTURE_LOG_VERSION = 1;

function encodeBody(body) {
  if (body === undefined || body === null) return '';
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return buffer.toString('base64');
}

function decodeBody(base64) {
  return base64 ? Buffer.from(base64, 'base64') : Buffer.alloc(0);
}

/** Turn a crawler result into a plain, serializable capture log. */
export function serializeCaptureLog(crawl, { inputUrl, origin } = {}) {
  return {
    version: CAPTURE_LOG_VERSION,
    inputUrl: inputUrl ?? crawl.inputUrl ?? null,
    origin: origin ?? crawl.origin ?? null,
    pages: (crawl.pages || []).map((page) => ({
      key: page.key,
      url: page.url,
      requestedKey: page.requestedKey,
      status: page.status,
      contentType: page.contentType,
      headers: page.headers || {},
      html: page.html,
      redirectAliases: [...(page.redirectAliases || [])],
    })),
    resources: (crawl.resources || []).map((record) => ({
      keys: [...(record.keys || [])],
      canonical: record.canonical,
      originalCanonical: record.originalCanonical,
      rawUrl: record.rawUrl,
      finalUrl: record.finalUrl,
      status: record.status,
      contentType: record.contentType,
      headers: record.headers || {},
      type: record.type,
      method: record.method,
      pageUrls: [...(record.pageUrls || [])],
      bodyBase64: encodeBody(record.body),
    })),
    xhr: (crawl.xhr || []).map((record) => ({
      keys: [...(record.keys || [])],
      canonical: record.canonical,
      targetCanonical: record.targetCanonical,
      url: record.url,
      rawUrl: record.rawUrl,
      finalUrl: record.finalUrl,
      method: record.method,
      resourceType: record.resourceType,
      status: record.status,
      contentType: record.contentType,
      headers: record.headers || {},
      bodyBase64: encodeBody(record.body),
    })),
    replay: (crawl.replay || []).map((record) => ({
      familyIndex: record.familyIndex,
      key: record.key,
      url: record.url,
      method: record.method,
      status: record.status,
      contentType: record.contentType,
      headers: record.headers || {},
      bodyBase64: encodeBody(record.body),
    })),
    apiEndpoints: [...(crawl.apiEndpoints || [])],
    decisions: (crawl.decisions || []).map((d) => ({ url: d.url, type: d.type, effect: d.effect })),
    warnings: [...(crawl.warnings || [])],
    errors: [...(crawl.errors || [])],
    requestsSeen: crawl.requestsSeen || 0,
    capturedBytes: crawl.capturedBytes || 0,
  };
}

/** Rebuild the in-memory crawl result the build stage expects from a capture log. */
export function deserializeCaptureLog(log) {
  const pages = (log.pages || []).map((page) => ({
    key: page.key,
    url: page.url,
    requestedKey: page.requestedKey,
    status: page.status,
    contentType: page.contentType,
    headers: page.headers || {},
    html: page.html || '',
    body: Buffer.from(page.html || '', 'utf8'),
    redirectAliases: new Set(page.redirectAliases || []),
    localPath: null,
  }));

  const resources = (log.resources || []).map((record) => ({
    keys: new Set(record.keys || []),
    canonical: record.canonical,
    originalCanonical: record.originalCanonical,
    rawUrl: record.rawUrl,
    finalUrl: record.finalUrl,
    status: record.status,
    contentType: record.contentType,
    headers: record.headers || {},
    type: record.type,
    method: record.method || 'GET',
    pageUrls: new Set(record.pageUrls || []),
    body: decodeBody(record.bodyBase64),
    localPath: null,
  }));

  const xhr = (log.xhr || []).map((record) => ({
    keys: new Set(record.keys || []),
    canonical: record.canonical,
    targetCanonical: record.targetCanonical,
    url: record.url,
    rawUrl: record.rawUrl,
    finalUrl: record.finalUrl,
    method: record.method || 'GET',
    resourceType: record.resourceType,
    status: record.status,
    contentType: record.contentType,
    headers: record.headers || {},
    body: decodeBody(record.bodyBase64),
    localPath: null,
  }));

  const replay = (log.replay || []).map((record) => ({
    familyIndex: record.familyIndex,
    key: record.key,
    url: record.url,
    method: record.method || 'GET',
    status: record.status,
    contentType: record.contentType,
    headers: record.headers || {},
    body: decodeBody(record.bodyBase64),
  }));

  return {
    pages,
    resources,
    xhr,
    replay,
    pageAliases: new Map(),
    apiEndpoints: [...(log.apiEndpoints || [])],
    decisions: [...(log.decisions || [])],
    warnings: [...(log.warnings || [])],
    errors: [...(log.errors || [])],
    requestsSeen: log.requestsSeen || 0,
    capturedBytes: log.capturedBytes || 0,
  };
}

export async function readCaptureLog(filePath) {
  return JSON.parse(await fsp.readFile(filePath, 'utf8'));
}

export async function writeCaptureLog(filePath, log) {
  await fsp.writeFile(filePath, JSON.stringify(log, null, 2), 'utf8');
}

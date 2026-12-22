import { HttpPort } from '../ports/http.js';

/**
 * `fetch`-backed {@link HttpPort}. Returns the body as a Buffer so callers can
 * treat binary and text captures uniformly.
 */
export function createNodeHttp(fetchImpl = globalThis.fetch) {
  const http = {
    async fetch(url, { method = 'GET', headers, body, timeout } = {}) {
      const controller = new AbortController();
      const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
      try {
        const response = await fetchImpl(url, {
          method,
          headers,
          body,
          redirect: 'follow',
          signal: controller.signal,
        });
        const buffer = Buffer.from(await response.arrayBuffer());
        return {
          url: response.url || url,
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: buffer,
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
  HttpPort.assert(http);
  return http;
}

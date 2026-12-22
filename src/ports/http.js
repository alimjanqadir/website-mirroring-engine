import { definePort } from './port.js';

/**
 * HTTP client used for non-browser fetches (asset completion, capture-log replay).
 *
 * @typedef {object} HttpPort
 * @property {(url: string, options?: object) => Promise<{ url: string, status: number, headers: Record<string,string>, body: Buffer }>} fetch
 */
export const HttpPort = definePort('Http', ['fetch'], {
  description: 'fetch a URL and return status, headers and body bytes',
});

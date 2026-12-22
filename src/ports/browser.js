import { definePort } from './port.js';

/**
 * Capture source for the engine.
 *
 * @typedef {object} BrowserEngine
 * @property {(options: object) => Promise<object>} capture
 *   Run a capture for the given site and resolve with a **capture log**
 *   (see `pipeline/capture-log.js`) — the serializable record of every page,
 *   resource and cached request the build stage consumes.
 *
 * The only shipped implementation drives a real browser, but the engine only ever
 * sees this port, so a recorded capture log can stand in for it (tests, replay).
 */
export const BrowserEnginePort = definePort('BrowserEngine', ['capture'], {
  description: 'produce a capture log for a site',
});

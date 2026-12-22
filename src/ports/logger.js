import { definePort } from './port.js';

/**
 * Structured logger. The engine reports progress and non-fatal problems through
 * this port; nothing in the engine calls `console` directly.
 *
 * @typedef {object} Logger
 * @property {(message: string) => void} info
 * @property {(message: string) => void} warn
 * @property {(message: string) => void} error
 */
export const LoggerPort = definePort('Logger', ['info', 'warn', 'error'], {
  description: 'report progress and warnings',
});

/** Build a logger from the legacy single-function `log` option. */
export function createLogger(log = () => {}) {
  const emit = typeof log === 'function' ? log : () => {};
  return {
    info: (message) => emit(message),
    warn: (message) => emit(`warning: ${message}`),
    error: (message) => emit(`error: ${message}`),
  };
}

/** A logger that discards everything. */
export function createNullLogger() {
  return { info() {}, warn() {}, error() {} };
}

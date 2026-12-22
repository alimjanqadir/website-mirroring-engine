import { definePort } from './port.js';

/**
 * Output store the build stage writes the mirror folder through.
 *
 * @typedef {object} Store
 * @property {(dir: string) => Promise<void>} ensureDir
 * @property {(path: string) => Promise<Buffer>} readFile
 * @property {(root: string, relPath: string, data: Buffer|string) => Promise<string>} writeFile
 * @property {(path: string) => Promise<boolean>} exists
 * @property {(dir: string) => Promise<void>} remove
 * @property {(from: string, to: string) => Promise<void>} rename
 * @property {(path: string) => Promise<import('node:fs').Stats>} stat
 */
export const StorePort = definePort(
  'Store',
  ['ensureDir', 'readFile', 'writeFile', 'exists', 'remove', 'rename', 'stat'],
  { description: 'write the mirror tree to a durable location' }
);

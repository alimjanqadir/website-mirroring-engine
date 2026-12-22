import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { safeJoin } from '../util.js';
import { StorePort } from '../ports/store.js';

/**
 * Filesystem-backed {@link StorePort}. Writes are confined to the target root via
 * `safeJoin`, and the build stage commits atomically by renaming a temp directory.
 */
export function createFsStore() {
  const store = {
    async ensureDir(dir) {
      await fsp.mkdir(dir, { recursive: true });
    },
    async readFile(filePath) {
      return fsp.readFile(filePath);
    },
    async writeFile(root, relPath, data) {
      const target = safeJoin(root, relPath);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, data);
      return target;
    },
    async exists(target) {
      try {
        await fsp.access(target);
        return true;
      } catch {
        return false;
      }
    },
    async remove(dir) {
      await fsp.rm(dir, { recursive: true, force: true });
    },
    async rename(from, to) {
      await fsp.rename(from, to);
    },
    async stat(target) {
      return fsp.stat(target);
    },
  };
  StorePort.assert(store);
  return store;
}

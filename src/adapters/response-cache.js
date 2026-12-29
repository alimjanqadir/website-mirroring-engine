import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const digest = (value) => createHash('sha256').update(value).digest('hex');

function freshUntil(headers, now) {
  const control = headers['cache-control'] || '';
  if (/\bno-cache\b/i.test(control)) return 0;
  const match = /(?:^|,)\s*max-age=(\d+)(?=,|\s|$)/i.exec(control);
  if (!match) return 0;
  const date = Date.parse(headers.date);
  const age = Math.max(Number(headers.age || 0) * 1000, Number.isFinite(date) ? now - date : 0);
  return now + Number(match[1]) * 1000 - age;
}

// Keep each representation atomic so completed requests survive an interrupted crawl.
// Key by the actual request, not by the runtime's intentionally looser replay key.
export function createResponseCache(dir) {
  const stats = { fresh: 0, validated: 0, downloaded: 0, bypassed: 0 };
  return {
    stats,
    async fetch(url, method, headers, load) {
      if (method !== 'GET' || /\bno-store\b/i.test(headers['cache-control'] || '') || Object.keys(headers).some((h) =>
        /^(authorization|proxy-authorization|cookie|range|if-.*)$/i.test(h))) {
        stats.bypassed++;
        return load({});
      }
      const key = digest(JSON.stringify([url, Object.entries(headers).sort()]));
      const folder = path.join(dir, 'v1', key.slice(0, 2));
      const file = path.join(folder, key + '.json');
      let saved;
      try {
        const entry = JSON.parse(await readFile(file, 'utf8'));
        const body = Buffer.from(entry.body, 'base64');
        if (digest(body) === entry.hash && entry.headers && entry.status === 200 && entry.url === url) {
          saved = { ...entry, body };
        }
      } catch (e) {
        if (e.code && e.code !== 'ENOENT' && !(e instanceof TypeError)) throw e;
      }
      if (saved && saved.freshUntil > Date.now() && !headers['cache-control'] && !headers.pragma) {
        stats.fresh++;
        return saved;
      }
      const conditions = {};
      if (saved?.headers.etag) conditions['if-none-match'] = saved.headers.etag;
      if (saved?.headers['last-modified']) conditions['if-modified-since'] = saved.headers['last-modified'];
      let response = await load(conditions);
      if (response.status === 304 && response.url !== url) response = await load({});
      const unchanged = response.status === 304 && saved && Object.keys(conditions).length;
      if (unchanged) {
        stats.validated++;
        response = { ...saved, headers: { ...saved.headers, ...response.headers } };
      } else {
        stats.downloaded++;
      }
      if (response.status === 200 && response.url === url && !response.headers['set-cookie'] &&
          response.headers.vary !== '*' && !/\b(no-store|private)\b/i.test(response.headers['cache-control'] || '')) {
        const until = freshUntil(response.headers, Date.now());
        if (response.headers.etag || response.headers['last-modified'] || until > Date.now()) {
          const entry = { ...response, freshUntil: until, hash: digest(response.body), body: response.body.toString('base64') };
          await mkdir(folder, { recursive: true });
          const tmp = `${file}.${randomUUID()}.tmp`;
          try {
            await writeFile(tmp, JSON.stringify(entry));
            await rename(tmp, file);
          } finally {
            await rm(tmp, { force: true });
          }
          return response;
        }
      }
      if (saved) await rm(file, { force: true });
      return response;
    },
  };
}

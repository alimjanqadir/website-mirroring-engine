import { promises as fsp } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import mime from 'mime-types';

export async function startStaticServer(rootDir) {
  const root = path.resolve(rootDir);
  const sockets = new Set();

  const server = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      let relative = decodeURIComponent(requestUrl.pathname);
      if (relative.endsWith('/')) relative += 'index.html';

      let filePath = path.resolve(root, relative.replace(/^\/+/, ''));
      if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('forbidden');
        return;
      }

      let stat;
      try {
        stat = await fsp.stat(filePath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }

      if (stat.isDirectory()) {
        if (!requestUrl.pathname.endsWith('/')) {
          res.writeHead(301, {
            Location: `${requestUrl.pathname}/${requestUrl.search}`,
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        filePath = path.join(filePath, 'index.html');
        try {
          stat = await fsp.stat(filePath);
        } catch {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
      }

      const body = await fsp.readFile(filePath);
      const contentType = mime.contentType(path.extname(filePath)) || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String(error));
    }
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

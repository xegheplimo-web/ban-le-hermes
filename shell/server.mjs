// server.mjs — static server zero-dependency (node:http + node:fs) phục vụ prototype/.
// Dùng bởi shell/main.mjs (Electron) và chạy độc lập để debug/E2E.
//
//   node shell/server.mjs            → in POS_URL=http://127.0.0.1:<port>/thu-ngan.html
//   POS_PORT=4810 node shell/server.mjs → ghim port
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prototype');
export const DEFAULT_DOC = 'thu-ngan.html';
export const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Tạo http.Server phục vụ file tĩnh dưới `root` (mặc định prototype/).
 * - Chỉ GET/HEAD; method khác → 405.
 * - `/` → DEFAULT_DOC; path traversal (kể cả %2e/%2f đã decode) → 403.
 * - Symlink thoát khỏi root → 403 (realpath check).
 */
export function createStaticServer({ root = DEFAULT_ROOT, index = DEFAULT_DOC } = {}) {
  const rootResolved = path.resolve(root);
  return http.createServer(async (req, res) => {
    const fail = (status, msg) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(msg);
    };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Method not allowed');
      const url = new URL(req.url || '/', `http://${HOST}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return fail(400, 'Bad request');
      }
      if (pathname === '/') pathname = '/' + index;
      const filePath = path.resolve(rootResolved, '.' + pathname);
      const rel = path.relative(rootResolved, filePath);
      const escapes = (r) => r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r);
      if (rel === '' || escapes(rel)) return fail(403, 'Forbidden');

      const [st, realRoot, realFile] = await Promise.all([
        stat(filePath).catch(() => null),
        realpath(rootResolved).catch(() => rootResolved),
        realpath(filePath).catch(() => null),
      ]);
      if (!st || !st.isFile() || !realFile) return fail(404, 'Not found');
      if (escapes(path.relative(realRoot, realFile))) return fail(403, 'Forbidden');

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'content-length': st.size,
        'cache-control': 'no-store',
      });
      if (req.method === 'HEAD') return res.end();
      createReadStream(filePath)
        .on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); })
        .pipe(res);
    } catch {
      if (!res.headersSent) fail(500, 'Internal error');
      else res.end();
    }
  });
}

/**
 * Listen trên 127.0.0.1. port = 0 → OS cấp port trống (mặc định).
 * Trả về { server, port, url } — url là gốc http://127.0.0.1:<port>.
 */
export async function startServer({ root = DEFAULT_ROOT, index = DEFAULT_DOC, port = Number(process.env.POS_PORT || 0), host = HOST } = {}) {
  const server = createStaticServer({ root, index });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const bound = server.address();
  const actualPort = typeof bound === 'object' && bound ? bound.port : port;
  return { server, port: actualPort, url: `http://${host}:${actualPort}` };
}

// Chạy độc lập: node shell/server.mjs
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { url } = await startServer();
  console.log(`POS_URL=${url}/${DEFAULT_DOC}`);
}

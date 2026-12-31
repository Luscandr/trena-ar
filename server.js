import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const ALLOWED_ROOT_FILES = new Set([
  '/index.html',
  '/style.css',
  '/manifest.webmanifest',
  '/sw.js',
]);

const ALLOWED_PREFIXES = ['/dist/', '/icons/'];

function resolveSafePath(rawUrl) {
  const urlPath = (rawUrl || '/').split('?')[0];
  const normalized = path.posix.normalize(urlPath === '/' ? '/index.html' : urlPath);

  const isAllowed =
    ALLOWED_ROOT_FILES.has(normalized) ||
    ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix));

  if (!isAllowed || normalized.includes('..')) {
    return null;
  }

  const fullPath = path.join(__dirname, normalized.slice(1));
  if (!fullPath.startsWith(__dirname + path.sep)) {
    return null;
  }
  return { fullPath, normalized };
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end('{"ok":true}');
    return;
  }

  const resolved = resolveSafePath(req.url);
  if (!resolved) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  fs.stat(resolved.fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(resolved.fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isImmutable = resolved.normalized.startsWith('/icons/');
    const cacheControl = isImmutable ? 'public, max-age=86400' : 'no-cache';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': cacheControl,
      'Permissions-Policy':
        'camera=(self), xr-spatial-tracking=(self), accelerometer=(self), gyroscope=(self)',
      'X-Content-Type-Options': 'nosniff',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(resolved.fullPath).pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Trena AR listening on http://localhost:${PORT}`);
});

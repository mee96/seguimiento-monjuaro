import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const root = resolve('dist/seguimiento/browser');
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const file = resolve(root, '.' + path);
  const data = file.startsWith(root + sep) ? await readFile(file).catch(() => null) : null;
  res.setHeader(
    'Content-Type',
    data ? (types[extname(file)] ?? 'application/octet-stream') : types['.html'],
  );
  res.end(data ?? (await readFile(resolve(root, 'index.html'))));
}).listen(4173, 'localhost');

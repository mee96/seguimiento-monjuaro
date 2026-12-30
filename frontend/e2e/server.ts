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
// Same headers as Cloudflare Pages, so every browser test runs under the published policy.
// HSTS is left out: this server uses plain HTTP.
const headers = (await readFile(resolve(root, '_headers'), 'utf8'))
  .split('\n')
  .filter((line) => line.startsWith('  ') && !line.includes('Strict-Transport-Security'))
  .map((line) => line.trim().split(/: (.*)/, 2) as [string, string]);
createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const file = resolve(root, '.' + path);
  const data = file.startsWith(root + sep) ? await readFile(file).catch(() => null) : null;
  for (const [name, value] of headers) res.setHeader(name, value);
  res.setHeader(
    'Content-Type',
    data ? (types[extname(file)] ?? 'application/octet-stream') : types['.html'],
  );
  res.end(data ?? (await readFile(resolve(root, 'index.html'))));
}).listen(4173, 'localhost');

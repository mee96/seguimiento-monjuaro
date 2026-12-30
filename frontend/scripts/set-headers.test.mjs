import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const page = '<head></head><body><script src="main.js" type="module"></script></body>';

function run(t, { url = 'https://fictional.invalid/', index = page, notFound = false } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'set-headers-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const build = join(cwd, 'dist/seguimiento/browser');
  for (const path of ['scripts', 'src/environments'])
    mkdirSync(join(cwd, path), { recursive: true });
  mkdirSync(build, { recursive: true });
  copyFileSync(new URL('./set-headers.mjs', import.meta.url), join(cwd, 'scripts/set-headers.mjs'));
  if (url)
    writeFileSync(
      join(cwd, 'src/environments/environment.generated.ts'),
      `export const environment = ${JSON.stringify({ supabaseUrl: url }, null, 2)};\n`,
    );
  writeFileSync(join(build, 'index.html'), index);
  if (notFound) writeFileSync(join(build, '404.html'), '');
  const { status, stderr } = spawnSync(process.execPath, ['scripts/set-headers.mjs'], {
    cwd,
    encoding: 'utf8',
  });
  const output = join(build, '_headers');
  return { status, stderr, headers: existsSync(output) ? readFileSync(output, 'utf8') : null };
}

test('allows requests only to this site, Firebase Authentication and the configured Supabase origin', (t) => {
  const { status, headers } = run(t);
  assert.equal(status, 0);
  assert.match(
    headers,
    /connect-src 'self' https:\/\/fictional\.invalid https:\/\/identitytoolkit\.googleapis\.com https:\/\/securetoken\.googleapis\.com;/,
  );
  assert.match(headers, /default-src 'none'; script-src 'self';/);
  assert.match(headers, /frame-ancestors 'none'/);
  assert.match(headers, /X-Robots-Tag: noindex/);
  assert.ok(headers.split('\n').every((line) => line.length < 2000));
});

for (const [name, options] of [
  ['an inline script', { index: `${page}<script>run()</script>` }],
  ['an inline event handler', { index: `${page}<link onload="run()">` }],
  ['a missing environment', { url: null }],
  ['a 404 page', { notFound: true }],
]) {
  test(`stops the build with ${name}`, (t) => {
    const { status, stderr, headers } = run(t, options);
    assert.equal(status, 1);
    assert.notEqual(stderr, '');
    assert.equal(headers, null);
  });
}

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

const url = 'https://fictional.invalid';
const key = 'sb_publishable_' + 'fake-only';

function jwt(role) {
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
  return [encode({ alg: 'fake' }), encode({ role }), 'fake'].join('.');
}

function run(t, env, { stale = false, dotenv } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'set-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync(new URL('./set-env.mjs', import.meta.url), join(cwd, 'scripts/set-env.mjs'));
  const output = join(cwd, 'src/environments/environment.generated.ts');
  if (stale) {
    mkdirSync(join(cwd, 'src/environments'), { recursive: true });
    writeFileSync(output, 'stale');
  }
  if (dotenv) writeFileSync(join(cwd, '.env'), dotenv);

  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--env-file-if-exists=.env', 'scripts/set-env.mjs'],
    { cwd, env, encoding: 'utf8' },
  );
  assert.notEqual(status, null);
  const log = stdout + stderr;
  for (const value of [
    env.SUPABASE_URL,
    env.SUPABASE_ANON_KEY,
    url,
    key,
    'fictional',
    'fake-only',
    'ci-placeholder',
    'example.invalid',
  ]) {
    if (value?.trim()) assert.ok(!log.includes(value), 'Output exposed a value');
  }
  if (status !== 0) {
    assert.ok(!existsSync(output));
    return { status, log };
  }
  const source = readFileSync(output, 'utf8');
  return { status, log, source };
}

function succeeds(result, supabaseUrl, supabaseAnonKey) {
  assert.equal(result.status, 0);
  const expected = JSON.stringify({ supabaseUrl, supabaseAnonKey }, null, 2);
  assert.ok(
    result.source.trim().endsWith(`export const environment = ${expected};`),
    'Unexpected environment export',
  );
}

function fails(result, variable) {
  assert.notEqual(result.status, 0);
  assert.ok(result.log.includes(variable));
}

test('loads a local file and safely serializes quotes, backslashes and newlines', (t) => {
  const quoted = key + '"};\nthrow new Error(); //\\';
  succeeds(run(t, { SUPABASE_ANON_KEY: quoted }, { dotenv: `SUPABASE_URL=${url}\n` }), url, quoted);
});

for (const host of ['localhost', '127.0.0.1']) {
  test(`accepts local HTTP on ${host} and an anonymous JWT`, (t) => {
    const local = `http://${host}:54321`;
    const anon = jwt('anon');
    succeeds(run(t, { SUPABASE_URL: local, SUPABASE_ANON_KEY: anon }), local, anon);
  });
}

test('missing values explain local setup and remove a stale file', (t) => {
  const result = run(t, {}, { stale: true });
  fails(result, 'SUPABASE_URL');
  assert.ok(result.log.includes('Copy .env.example to .env'));
});
test('CI alone cannot enable placeholders', (t) =>
  fails(run(t, { CI: 'true' }), 'SUPABASE_ANON_KEY'));
test('empty and blank values count as missing outside Actions', (t) =>
  fails(
    run(t, { SUPABASE_URL: '', SUPABASE_ANON_KEY: '  ', GITHUB_ACTIONS: 'false' }),
    'SUPABASE_URL',
  ));
test('Actions announces placeholders only when both values are missing', (t) => {
  for (const env of [{}, { SUPABASE_URL: ' ', SUPABASE_ANON_KEY: '' }]) {
    const result = run(t, { ...env, GITHUB_ACTIONS: 'true' });
    succeeds(result, 'https://example.invalid', 'ci-placeholder');
    assert.ok(result.log.includes('placeholders'));
  }
});
test('Actions uses supplied public values', (t) =>
  succeeds(
    run(t, { GITHUB_ACTIONS: 'true', SUPABASE_URL: url, SUPABASE_ANON_KEY: key }),
    url,
    key,
  ));

for (const [context, flags] of [
  ['local', {}],
  ['Actions', { GITHUB_ACTIONS: 'true' }],
]) {
  test(`${context}: rejects a missing URL`, (t) =>
    fails(run(t, { ...flags, SUPABASE_ANON_KEY: key }), 'SUPABASE_URL'));
  test(`${context}: rejects a blank key`, (t) =>
    fails(run(t, { ...flags, SUPABASE_URL: url, SUPABASE_ANON_KEY: '  ' }), 'SUPABASE_ANON_KEY'));
  test(`${context}: rejects malformed URLs, insecure protocols, credentials, queries and fragments`, (t) => {
    for (const invalid of [
      'malformed',
      'http://fictional.invalid',
      'http://127.1',
      'http://localhost.invalid',
      'ftp://localhost',
      'https://fake@fictional.invalid',
      'https://:fake@fictional.invalid',
      url + '?fake',
      url + '#fake',
      url + '?',
      url + '#',
    ]) {
      fails(run(t, { ...flags, SUPABASE_URL: invalid, SUPABASE_ANON_KEY: key }), 'SUPABASE_URL');
    }
  });
  test(`${context}: rejects secret, malformed and non-anonymous keys and removes stale output`, (t) => {
    for (const invalid of [
      'sb_secret_' + 'fake-only',
      'sb_publishable_',
      'unknown',
      'fake.bad.fake',
      jwt('service_role'),
      jwt('authenticated'),
      jwt(undefined),
    ]) {
      fails(
        run(t, { ...flags, SUPABASE_URL: url, SUPABASE_ANON_KEY: invalid }, { stale: true }),
        'SUPABASE_ANON_KEY',
      );
    }
  });
}

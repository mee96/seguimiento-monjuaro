import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = join(import.meta.dirname, '../src/environments');
const output = join(directory, 'environment.generated.ts');

function validUrl(value) {
  const url = URL.parse(value);
  const authority = /^https?:\/\/([^/]+)/i.exec(value)?.[1];
  if (!url || !authority || authority.includes('@') || /[?#\\\s]/.test(value)) return false;
  return url.protocol === 'https:' || /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(authority);
}

function validKey(value) {
  if (value.startsWith('sb_publishable_')) return value.length > 'sb_publishable_'.length;
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value) || value.startsWith('sb_secret_')) return false;

  // Guard against a privileged role. This does not verify the JWT signature.
  try {
    const payload = Buffer.from(value.split('.')[1], 'base64url');
    return JSON.parse(payload.toString('utf8'))?.role === 'anon';
  } catch {
    return false;
  }
}

function readEnvironment() {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim();

  if (!supabaseUrl && !supabaseAnonKey) {
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(
        'GitHub Actions: using placeholders for missing SUPABASE_URL and SUPABASE_ANON_KEY.',
      );
      return { supabaseUrl: 'https://example.invalid', supabaseAnonKey: 'ci-placeholder' };
    }
    throw new Error(
      'SUPABASE_URL and SUPABASE_ANON_KEY are missing. Copy .env.example to .env and fill in both variables.',
    );
  }
  if (!supabaseUrl) throw new Error('SUPABASE_URL is missing.');
  if (!supabaseAnonKey) throw new Error('SUPABASE_ANON_KEY is missing.');
  if (!validUrl(supabaseUrl))
    throw new Error(
      'SUPABASE_URL must use HTTPS (HTTP only for localhost or 127.0.0.1) without credentials, query or fragment.',
    );
  if (!validKey(supabaseAnonKey))
    throw new Error('SUPABASE_ANON_KEY must be a publishable key or a JWT with the anon role.');
  return { supabaseUrl, supabaseAnonKey };
}

try {
  const environment = readEnvironment();
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    output,
    `// prettier-ignore\nexport const environment = ${JSON.stringify(environment, null, 2)};\n`,
  );
} catch (error) {
  console.error(error.code ? 'Could not generate the environment file.' : error.message);
  process.exitCode = 1;
  try {
    rmSync(output, { force: true });
  } catch {
    console.error('Could not remove the previous environment file.');
  }
}

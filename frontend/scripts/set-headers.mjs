import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Writes the Cloudflare Pages `_headers` file next to the production build. The policy only
// allows requests to Firebase Authentication and to the Supabase origin that was built into the app.
const root = join(import.meta.dirname, '..');
const environment = join(root, 'src/environments/environment.generated.ts');
const build = join(root, 'dist/seguimiento/browser');

try {
  const url = /"supabaseUrl": "([^"]+)"/.exec(readFileSync(environment, 'utf8'))?.[1];
  if (!url) throw new Error('The generated environment has no Supabase URL.');

  // An inline script would be blocked by the policy and leave the app without its styles.
  const index = readFileSync(join(build, 'index.html'), 'utf8');
  if (/<script(?![^>]*\ssrc=)|\son\w+=/i.test(index))
    throw new Error('index.html has inline scripts, which the content security policy blocks.');
  if (existsSync(join(build, '404.html')))
    throw new Error('404.html would turn off the fallback to index.html on Cloudflare Pages.');

  const policy = [
    "default-src 'none'",
    "script-src 'self'",
    // Angular adds component styles as inline <style> elements. Static hosting cannot issue nonces.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    "font-src 'self'",
    // The data in Supabase, and the sign-in and its renewal in Firebase.
    `connect-src 'self' ${new URL(url).origin} https://identitytoolkit.googleapis.com https://securetoken.googleapis.com`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  writeFileSync(
    join(build, '_headers'),
    [
      '/*',
      `  Content-Security-Policy: ${policy}`,
      '  Strict-Transport-Security: max-age=31536000',
      '  X-Content-Type-Options: nosniff',
      '  X-Frame-Options: DENY',
      '  Referrer-Policy: no-referrer',
      '  Permissions-Policy: camera=(), geolocation=(), microphone=(), payment=(), usb=()',
      '  Cross-Origin-Opener-Policy: same-origin',
      '  X-Robots-Tag: noindex, nofollow',
      '',
    ].join('\n'),
  );
} catch (error) {
  console.error(error.code ? 'Could not write the headers file.' : error.message);
  process.exitCode = 1;
}

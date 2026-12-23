// Vercel hosts only the web client. The api, sync, worker, Postgres and Redis run
// elsewhere, at MIRRO_BACKEND_URL (a Vercel environment variable, read at build time).
import { backendOrigin } from './scripts/backend-origin.mjs';

const backend = backendOrigin();
if (!backend) console.warn('MIRRO_BACKEND_URL is not set: this deployment will show the client, but nothing can sign in or load.');

export const config = {
  framework: null,
  installCommand: 'npm ci --ignore-scripts',
  buildCommand: 'npm run build',
  outputDirectory: 'apps/web/dist',
  rewrites: [
    // Forwarding /api keeps it on the page's own address, so the sign-in cookie is
    // first-party and the test hooks work here too. Vercel does not document
    // WebSockets through this kind of rewrite, so the client opens /sync directly.
    ...(backend ? [{ source: '/api/:path*', destination: `${backend}/api/:path*` }] : []),
    // path-style links such as /b/<id> and /s/<token>; files are served before this applies.
    // A script from an older version must be a 404, not this page cached for a year.
    { source: '/((?!api/|assets/).*)', destination: '/index.html' },
  ],
  headers: [
    { source: '/api/:path*', headers: [{ key: 'x-vercel-enable-rewrite-caching', value: '0' }] },
    { source: '/assets/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
  ],
};

// Sign-in with Better Auth: email + password, Google, GitHub, Facebook and
// Microsoft, with several provider accounts linkable to one Mirro user.
//
// Better Auth owns identity (its auth_user / auth_account / auth_session /
// auth_verification tables, in our Postgres). Everything else in Mirro keeps
// using the `users` table and our own short JWT: after any sign-in the browser
// exchanges its Better Auth session cookie for that JWT at /api/auth/token. So
// roles, the sync server and the eval hooks are unchanged.
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { signInLimitHooks } from './signInLimit.js';
import { signUpQueue } from './signUpQueue.js';

export const PROVIDERS = {
  google: { label: 'Google', id: 'GOOGLE_CLIENT_ID', secret: 'GOOGLE_CLIENT_SECRET' },
  github: { label: 'GitHub', id: 'GITHUB_CLIENT_ID', secret: 'GITHUB_CLIENT_SECRET' },
  facebook: { label: 'Facebook', id: 'FACEBOOK_CLIENT_ID', secret: 'FACEBOOK_CLIENT_SECRET' },
  microsoft: { label: 'Microsoft', id: 'MICROSOFT_CLIENT_ID', secret: 'MICROSOFT_CLIENT_SECRET' },
};

/** Providers switch on only when both their client id and secret are set. */
export function enabledProviders(env = process.env) {
  return Object.entries(PROVIDERS).filter(([, p]) => env[p.id] && env[p.secret]).map(([k]) => k);
}

function socialProviders(env) {
  const out = {};
  for (const key of enabledProviders(env)) {
    const p = PROVIDERS[key];
    out[key] = { clientId: env[p.id], clientSecret: env[p.secret] };
    if (key === 'microsoft') out[key].tenantId = env.MICROSOFT_TENANT_ID || 'common'; // personal + work accounts
  }
  return out;
}

export function authOptions(pool, { onUserCreated, env = process.env } = {}) {
  const baseURL = env.BETTER_AUTH_URL || env.PUBLIC_URL || `http://localhost:${env.PORT || 4000}`;
  const origins = [baseURL, 'http://localhost:5173', 'http://localhost:4000', ...(env.TRUSTED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)];
  return {
    appName: 'Mirro',
    baseURL,
    basePath: '/api/ba',
    secret: env.BETTER_AUTH_SECRET || env.JWT_SECRET || 'dev-secret-change-me-dev-secret-change-me',
    trustedOrigins: [...new Set(origins)],
    database: pool,
    user: { modelName: 'auth_user' },
    session: { modelName: 'auth_session' },
    account: {
      modelName: 'auth_account',
      accountLinking: {
        enabled: true,
        // signing in with a provider whose verified email matches an existing,
        // verified Mirro account joins that account instead of creating a new one
        trustedProviders: ['google', 'github', 'microsoft', 'facebook'],
        // a signed-in user may deliberately attach e.g. a GitHub account that
        // uses a different email; this needs an active session plus the
        // provider's own consent screen, so it can't be done to someone else
        allowDifferentEmails: true,
      },
    },
    verification: { modelName: 'auth_verification' },
    emailAndPassword: { enabled: true, minPasswordLength: 8, autoSignIn: true },
    socialProviders: socialProviders(env),
    hooks: signInLimitHooks(),
    rateLimit: {
      // Better Auth refuses the fourth sign-up or sign-in in 10 seconds from one address, but
      // everyone in one room shares an address. Sign-ups wait in line instead (signUpQueue.js).
      // Sign-in keeps a limit because it slows down password guessing; signInLimit.js caps the
      // guesses on any one account.
      customRules: { '/sign-up/email': false, '/sign-in/email': { window: 10, max: 10 } },
    },
    plugins: [signUpQueue()],
    databaseHooks: {
      user: {
        create: { after: async (user) => onUserCreated?.(user) },
        update: {
          after: async (user) => {
            if (user?.id && user.name) await pool.query('UPDATE users SET name = $2 WHERE id = $1', [user.id, user.name]);
          },
        },
      },
    },
    advanced: {
      useSecureCookies: baseURL.startsWith('https://'),
      // Sign-in attempts are limited per visitor address. Behind Vercel, x-forwarded-for
      // ends up holding Vercel's address, so everyone would share one limit. Vercel puts
      // the visitor's own address in x-real-ip and x-vercel-forwarded-for, and some hosts
      // (Railway) overwrite x-real-ip, so the Vercel-only header is read first. A direct
      // caller can forge it, which is why signInLimit.js also limits attempts per account.
      ipAddress: { ipAddressHeaders: ['x-vercel-forwarded-for', 'x-real-ip', 'x-forwarded-for'] },
    },
  };
}

export async function createAuth(pool, opts) {
  const options = authOptions(pool, opts);
  const { runMigrations } = await getMigrations(options);
  await runMigrations();
  return { auth: betterAuth(options), options };
}

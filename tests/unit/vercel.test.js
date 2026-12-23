import { describe, it, expect, vi, afterEach } from 'vitest';
import { backendOrigin } from '../../scripts/backend-origin.mjs';

const load = async (url) => {
  vi.resetModules();
  vi.stubEnv('MIRRO_BACKEND_URL', url);
  return (await import('../../vercel.mjs')).config;
};
afterEach(() => vi.unstubAllEnvs());

describe('hosting the client on Vercel', () => {
  it('reads the backend address however it is pasted', () => {
    for (const v of ['https://mac.example.ts.net', 'https://mac.example.ts.net/', ' mac.example.ts.net ']) {
      expect(backendOrigin({ MIRRO_BACKEND_URL: v })).toBe('https://mac.example.ts.net');
    }
    expect(backendOrigin({})).toBe(null);
    expect(() => backendOrigin({ MIRRO_BACKEND_URL: 'https://' })).toThrow(/MIRRO_BACKEND_URL/);
  });

  it('forwards /api to the backend and never answers it with the page', async () => {
    const { rewrites } = await load('https://mac.example.ts.net');
    expect(rewrites[0]).toEqual({ source: '/api/:path*', destination: 'https://mac.example.ts.net/api/:path*' });
    const page = new RegExp(`^${rewrites[1].source}$`);
    expect(page.test('/b/abc')).toBe(true);
    expect(page.test('/api/health')).toBe(false);
    expect(page.test('/assets/index-old.js')).toBe(false); // else the page is cached as that script for a year
  });

  it('still builds before there is a backend', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rewrites } = await load('');
    expect(rewrites.map((r) => r.destination)).toEqual(['/index.html']);
    expect(warn).toHaveBeenCalledOnce();
  });
});

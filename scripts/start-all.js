// Runs sync, api and worker as separate child processes (useful for a single
// container deployment and local demos). In production each runs as its own service.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.PORT || '4000';
const syncPort = process.env.SYNC_PORT || '4001';
const env = {
  ...process.env,
  SYNC_INTERNAL_URL: process.env.SYNC_INTERNAL_URL || `http://127.0.0.1:${syncPort}`,
};
const services = [
  ['sync', 'apps/sync/src/index.js', { PORT: syncPort }],
  ['api', 'apps/api/src/index.js', { PORT: port }],
  ['worker', 'apps/worker/src/index.js', {}],
];
const children = services.map(([name, file, extra], i) => {
  const child = spawn(process.execPath, [path.join(root, file)], { env: { ...env, ...extra, SKIP_MIGRATE: i === 0 ? '0' : process.env.SKIP_MIGRATE || '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = (s) => s.toString().split('\n').filter(Boolean).map((l) => `[${name}] ${l}`).join('\n');
  child.stdout.on('data', (d) => console.log(tag(d)));
  child.stderr.on('data', (d) => console.error(tag(d)));
  child.on('exit', (code) => {
    console.error(`[${name}] exited with ${code}; stopping`);
    children.forEach((c) => c.kill());
    process.exit(code || 1);
  });
  return child;
});
const stop = () => { children.forEach((c) => c.kill('SIGTERM')); setTimeout(() => process.exit(0), 3000); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

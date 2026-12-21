// Container entrypoint: MIRRO_SERVICE=api|sync|worker|all picks what this container runs.
const which = process.env.MIRRO_SERVICE || 'all';
const files = { api: '../apps/api/src/index.js', sync: '../apps/sync/src/index.js', worker: '../apps/worker/src/index.js', all: './start-all.js' };
if (!files[which]) {
  console.error(`Unknown MIRRO_SERVICE "${which}" (use api, sync, worker or all)`);
  process.exit(1);
}
const mod = await import(files[which]);
if (which === 'api') await mod.startApi();
if (which === 'sync') {
  const app = await mod.startSync();
  const stop = async () => { await app.close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
if (which === 'worker') {
  const w = await mod.startWorker();
  process.on('SIGTERM', async () => { await w.close(); process.exit(0); });
}

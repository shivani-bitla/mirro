// Load check using only the public test hooks: many users writing at once.
//   MIRRO_URL=https://your-deployment node tests/load/eval-load.js [writes=400] [concurrency=40]
const BASE = process.env.MIRRO_URL || 'http://localhost:4000';
const WRITES = Number(process.argv[2] || 400);
const CONC = Number(process.argv[3] || 40);

const j = async (method, path, token, body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const s = (await j('POST', '/api/eval/session')).body;
console.log('board', s.board_id, `open: ${BASE}/#/b/${s.board_id}?token=${s.viewer_token}`);
const writers = [s.owner_token, s.editor_token];
const ids = [];
let next = 0, errors = 0;
const lat = [];
const t0 = Date.now();
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < WRITES) {
    const i = next++;
    const t = Date.now();
    const tok = writers[i % 2];
    let r;
    if (i % 4 === 3 && ids.length) r = await j('PATCH', `/api/boards/${s.board_id}/objects/${ids[i % ids.length]}`, tok, { x: i, text: `patched ${i}` });
    else {
      r = await j('POST', `/api/boards/${s.board_id}/objects`, tok, { type: 'sticky', x: (i % 40) * 220, y: Math.floor(i / 40) * 220, w: 200, h: 200, text: `load ${i}` });
      if (r.body?.id) ids.push(r.body.id);
    }
    if (r.status >= 300) errors++;
    lat.push(Date.now() - t);
  }
}));
const total = Date.now() - t0;
const objs = (await j('GET', `/api/boards/${s.board_id}/objects`, s.viewer_token)).body.objects;
lat.sort((a, b) => a - b);
console.log(`${WRITES} writes in ${total} ms (${Math.round((WRITES / total) * 1000)}/s), p50 ${lat[lat.length >> 1]} ms, p95 ${lat[Math.floor(lat.length * 0.95)]} ms, errors ${errors}`);
console.log(`objects on board: ${objs.length} (expected ${ids.length})`);
const denied = await j('POST', `/api/boards/${s.board_id}/objects`, s.viewer_token, { type: 'sticky' });
console.log(`viewer write -> ${denied.status} (expected 403)`);
process.exit(objs.length === ids.length && errors === 0 && denied.status === 403 ? 0 : 1);

// Mirro AI worker: pulls jobs from Postgres (SKIP LOCKED, woken by LISTEN/NOTIFY),
// calls the model, and lands the result on the board as ONE tracked CRDT
// transaction through the sync service, so it is synced to everyone and undoable.
import pg from 'pg';
import { poolConfig, openPool, migrate } from '@mirro/shared/node';
import { clusterChange, diagramChange, summaryChange, bounds, syncOrder, placeGroups, placeInFreeSpace } from '@mirro/shared';
import * as AI from './ai.js';

const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN || 'dev-internal-token';
const SYNC_URLS = (process.env.SYNC_INTERNAL_URLS || process.env.SYNC_INTERNAL_URL || 'http://localhost:4001').split(',').map((s) => s.trim());
const CONCURRENCY = Number(process.env.AI_CONCURRENCY || 3);

async function sync(method, path, body) {
  const base = syncOrder(SYNC_URLS, path.split('/')[3] || '')[0];
  const res = await fetch(base + path, {
    method,
    headers: { 'x-internal-token': INTERNAL_TOKEN, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`sync ${res.status} ${data.error || ''}`);
  return data;
}

/** Tell open browsers that a board's comments and a user's notifications changed, on every sync instance (as in the api). */
const announce = (boardId, userId) => Promise.allSettled(SYNC_URLS.map((base) => fetch(`${base}/internal/notify`, {
  method: 'POST',
  headers: { 'x-internal-token': INTERNAL_TOKEN, 'content-type': 'application/json' },
  body: JSON.stringify({ boardId, userIds: [userId] }),
})));

export async function processJob(pool, job, log = console) {
  const progress = (p, message) => pool.query('UPDATE ai_jobs SET progress = $2, message = $3, updated_at = now() WHERE id = $1', [job.id, p, message]);
  const { rows: [user] } = await pool.query('SELECT id, name FROM users WHERE id = $1', [job.user_id]);
  const meta = { kind: `ai-${job.kind}`, by: job.user_id, byName: user?.name, jobId: job.id };
  const input = job.input || {};
  await progress(10, 'Reading the board');
  const { objects } = job.kind === 'correct' ? {} : await sync('GET', `/internal/boards/${job.board_id}/objects`);
  const at = { x: Number(input.x) || 0, y: Number(input.y) || 0 };
  let result;

  if (job.kind === 'cluster') {
    let notes = objects.filter((o) => o.type === 'sticky');
    if (Array.isArray(input.object_ids) && input.object_ids.length) {
      const sel = new Set(input.object_ids);
      notes = notes.filter((o) => sel.has(o.id));
    }
    if (notes.length < 2) throw new Error('Select at least 2 sticky notes to cluster');
    await progress(30, `Finding themes in ${notes.length} notes`);
    const { themes, engine, fallback } = await AI.cluster(notes);
    await progress(80, `Arranging ${themes.length} themes`);
    const change = placeGroups(clusterChange(themes, notes), objects);
    const r = await sync('POST', `/internal/boards/${job.board_id}/actions`, { change, meta: { ...meta, label: `Clustered ${notes.length} notes into ${themes.length} themes` } });
    result = { actionId: r.actionId, themes: themes.map((t) => ({ label: t.label, count: t.noteIds.length })), engine, fallback, frameId: r.created.theme0 };
  } else if (job.kind === 'diagram') {
    await progress(30, 'Designing the diagram');
    const d = await AI.diagram(String(input.prompt));
    await progress(80, `Drawing ${d.nodes.length} components`);
    const change = placeInFreeSpace(diagramChange(d, at), objects);
    const r = await sync('POST', `/internal/boards/${job.board_id}/actions`, { change, meta: { ...meta, label: `Diagram: ${d.title || input.prompt}`.slice(0, 120) } });
    result = { actionId: r.actionId, title: d.title, nodes: d.nodes.length, edges: d.edges.length, engine: d.engine, fallback: d.fallback, frameId: r.created.frame };
  } else if (job.kind === 'summary') {
    if (!objects.length) throw new Error('The board is empty');
    await progress(30, `Reading ${objects.length} objects`);
    const s = await AI.summary(objects);
    await progress(80, 'Writing the summary to the board');
    const b = bounds(objects);
    const place = input.x !== undefined ? at : { x: b.x + b.w + 120, y: b.y };
    const change = placeInFreeSpace(summaryChange(s, place), objects);
    const r = await sync('POST', `/internal/boards/${job.board_id}/actions`, { change, meta: { ...meta, label: 'Board summary' } });
    result = { actionId: r.actionId, summary: s.summary, themes: s.themes, actionItems: s.actionItems, engine: s.engine, fallback: s.fallback, frameId: r.created.frame };
  } else if (job.kind === 'critique') {
    await progress(30, 'Reviewing the design');
    const { comments, engine, fallback } = await AI.critique(objects);
    await progress(80, `Leaving ${comments.length} comments`);
    const bot = await ensureBot(pool);
    for (const c of comments) {
      await pool.query('INSERT INTO comments (id, board_id, object_id, author_id, body) VALUES ($1,$2,$3,$4,$5)',
        [`c_${Math.random().toString(36).slice(2, 14)}`, job.board_id, c.objectId, bot, c.comment]);
    }
    await pool.query(
      "INSERT INTO notifications (id, user_id, board_id, kind, body, actor_name) VALUES ($1,$2,$3,'ai','Design critique finished: ' || $4 || ' comments','Mirro AI')",
      [`n_${Math.random().toString(36).slice(2, 14)}`, job.user_id, job.board_id, String(comments.length)]);
    announce(job.board_id, job.user_id);
    result = { comments: comments.length, engine, fallback };
  } else if (job.kind === 'correct') {
    result = await AI.correct(input.texts); // whoever asked puts it in place; the board isn't touched
  } else {
    throw new Error(`unknown job kind ${job.kind}`);
  }
  const message = result.fallback ? `Done. ${AI.PROVIDER} was unavailable, so this used the built-in rules` : 'Done';
  await pool.query("UPDATE ai_jobs SET status = 'done', progress = 100, message = $3, result = $2, updated_at = now() WHERE id = $1", [job.id, JSON.stringify(result), message]);
  log.info?.(`[worker] ${job.kind} ${job.id} done`);
  return result;
}

async function ensureBot(pool) {
  const { rows } = await pool.query("SELECT id FROM users WHERE email = 'ai@mirro.bot'");
  if (rows[0]) return rows[0].id;
  await pool.query("INSERT INTO users (id, email, name, handle, is_bot) VALUES ('u_mirro_ai', 'ai@mirro.bot', 'Mirro AI', 'mirroai', TRUE) ON CONFLICT DO NOTHING");
  return 'u_mirro_ai';
}

/** Claim one queued job atomically; several workers can run side by side. */
async function claim(pool) {
  const { rows } = await pool.query(
    `UPDATE ai_jobs SET status = 'running', attempts = attempts + 1, progress = 5, message = 'Starting', updated_at = now()
     WHERE id = (SELECT id FROM ai_jobs WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING *`);
  return rows[0] || null;
}

export async function startWorker({ log = console } = {}) {
  const pool = openPool();
  if (process.env.SKIP_MIGRATE !== '1') await migrate(pool);
  // jobs left "running" by a crashed worker go back to the queue
  await pool.query("UPDATE ai_jobs SET status = 'queued' WHERE status = 'running' AND updated_at < now() - interval '5 minutes' AND attempts < 3");
  let active = 0;
  let stopped = false;
  const pump = async () => {
    while (!stopped && active < CONCURRENCY) {
      const job = await claim(pool).catch(() => null);
      if (!job) return;
      active++;
      processJob(pool, job, log)
        .catch(async (e) => {
          log.error(`[worker] job ${job.id} failed:`, e.message);
          await pool.query("UPDATE ai_jobs SET status = 'failed', error = $2, message = $2, updated_at = now() WHERE id = $1", [job.id, e.message.slice(0, 500)]);
        })
        .catch((e) => log.error(`[worker] job ${job.id}: could not save that it failed:`, e.message)) // failStuck will
        .finally(() => { active--; pump(); });
    }
  };
  // Postgres announces new jobs on this connection. If it drops, the poll below finds the
  // jobs and connects again.
  let listener = null;
  const listen = async () => {
    if (listener || stopped) return;
    const client = listener = new pg.Client(poolConfig());
    const lost = () => { if (listener === client) listener = null; };
    client.on('error', lost).on('end', lost).on('notification', () => pump());
    try {
      await client.connect();
      await client.query('LISTEN ai_jobs');
    } catch {
      lost();
      client.end().catch(() => {});
    }
  };
  // A job whose outcome could not be saved would look like it is running forever, and open
  // AI panels ask about running jobs more often. It may have reached the board, so don't rerun it.
  const failStuck = () => pool.query(
    `UPDATE ai_jobs SET status = 'failed', error = $1, message = $1, updated_at = now()
     WHERE status = 'running' AND updated_at < now() - interval '5 minutes'`, ['This was interrupted. Please run it again.']).catch(() => {});
  const poll = setInterval(() => { listen(); pump(); }, 2000);
  const cleanUp = setInterval(failStuck, 60_000);
  await listen();
  pump();
  const { model, keyName, hasKey } = AI.provider();
  log.info?.(`[worker] ready (model: ${AI.aiEnabled() ? model : `built-in rules, ${hasKey ? 'AI_DISABLE is set' : `no ${keyName}`}`})`);
  return {
    close: async () => { stopped = true; clearInterval(poll); clearInterval(cleanUp); await listener?.end(); await pool.end(); },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const w = await startWorker();
  process.on('SIGTERM', async () => { await w.close(); process.exit(0); });
}

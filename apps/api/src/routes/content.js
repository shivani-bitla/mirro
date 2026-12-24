// Objects (the public REST contract used by automated tests), comments,
// notifications, version history and AI job endpoints.
import express from 'express';
import * as Y from 'yjs';
import { OBJECT_TYPES, listObjects } from '@mirro/shared';
import { wrap, HttpError, id, requireBoardRole, sync, announce } from '../lib.js';

const B = '/boards/:boardId';

export default function contentRoutes(pool) {
  const r = express.Router();

  // ---- objects: every write goes into the live CRDT doc on the sync server ----
  r.get(`${B}/objects`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    res.json(await sync('GET', `/internal/boards/${req.params.boardId}/objects`));
  }));

  r.post(`${B}/objects`, requireBoardRole(pool, 'editor'), wrap(async (req, res) => {
    const body = req.body || {};
    if (body.type !== undefined && !OBJECT_TYPES.includes(body.type)) {
      throw new HttpError(400, 'invalid_type', `type must be one of ${OBJECT_TYPES.join(', ')}`);
    }
    const out = await sync('POST', `/internal/boards/${req.params.boardId}/objects`, { ...body, createdBy: req.user.id });
    res.status(201).json(out);
  }));

  r.get(`${B}/objects/:objectId`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    res.json(await sync('GET', `/internal/boards/${req.params.boardId}/objects/${encodeURIComponent(req.params.objectId)}`));
  }));

  r.patch(`${B}/objects/:objectId`, requireBoardRole(pool, 'editor'), wrap(async (req, res) => {
    res.json(await sync('PATCH', `/internal/boards/${req.params.boardId}/objects/${encodeURIComponent(req.params.objectId)}`, req.body || {}));
  }));

  r.delete(`${B}/objects/:objectId`, requireBoardRole(pool, 'editor'), wrap(async (req, res) => {
    res.json(await sync('DELETE', `/internal/boards/${req.params.boardId}/objects/${encodeURIComponent(req.params.objectId)}`));
  }));

  // ---- comments + mentions + notifications ----
  r.get(`${B}/comments`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT c.id, c.object_id, c.parent_id, c.body, c.resolved, c.created_at, c.author_id, u.name AS author_name, u.handle AS author_handle, u.is_bot AS author_is_bot
       FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.board_id = $1 ORDER BY c.created_at`, [req.params.boardId]);
    res.json({ comments: rows });
  }));

  r.post(`${B}/comments`, requireBoardRole(pool, 'commenter'), wrap(async (req, res) => {
    const { object_id: objectId = null, parent_id: parentId = null } = req.body || {};
    const body = String(req.body?.body || '').trim().slice(0, 5000);
    if (!body) throw new HttpError(400, 'empty_comment');
    const comment = await addComment(pool, { boardId: req.params.boardId, objectId, parentId, author: req.user, body });
    res.status(201).json({ comment });
  }));

  r.patch(`${B}/comments/:commentId`, requireBoardRole(pool, 'commenter'), wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT author_id FROM comments WHERE id = $1 AND board_id = $2', [req.params.commentId, req.params.boardId]);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    if (typeof req.body?.resolved === 'boolean') {
      await pool.query('UPDATE comments SET resolved = $2 WHERE id = $1', [req.params.commentId, req.body.resolved]);
    }
    if (typeof req.body?.body === 'string') {
      if (rows[0].author_id !== req.user.id) throw new HttpError(403, 'forbidden', 'Only the author can edit a comment');
      await pool.query('UPDATE comments SET body = $2 WHERE id = $1', [req.params.commentId, req.body.body.slice(0, 5000)]);
    }
    announce({ boardId: req.params.boardId });
    res.json({ ok: true });
  }));

  r.delete(`${B}/comments/:commentId`, requireBoardRole(pool, 'commenter'), wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT author_id FROM comments WHERE id = $1 AND board_id = $2', [req.params.commentId, req.params.boardId]);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    if (rows[0].author_id !== req.user.id && req.role !== 'owner') throw new HttpError(403, 'forbidden');
    await pool.query('DELETE FROM comments WHERE id = $1', [req.params.commentId]);
    announce({ boardId: req.params.boardId });
    res.json({ ok: true });
  }));

  r.get('/notifications', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT n.id, n.board_id, n.comment_id, n.kind, n.body, n.actor_name, n.read_at, n.created_at, b.title AS board_title, c.object_id
       FROM notifications n LEFT JOIN boards b ON b.id = n.board_id LEFT JOIN comments c ON c.id = n.comment_id
       WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 50`, [req.user.id]);
    res.json({ notifications: rows, unread: rows.filter((n) => !n.read_at).length });
  }));

  r.post('/notifications/read', wrap(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
    if (ids) await pool.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2) AND read_at IS NULL', [req.user.id, ids]);
    else await pool.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    announce({ userIds: [req.user.id] }); // clears the badge in their other tabs and devices
    res.json({ ok: true });
  }));

  // ---- version history ----
  r.get(`${B}/versions`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT v.id, v.label, v.kind, v.object_count, v.created_at, u.name AS created_by_name FROM board_versions v
       LEFT JOIN users u ON u.id = v.created_by WHERE v.board_id = $1 ORDER BY v.created_at DESC LIMIT 100`, [req.params.boardId]);
    res.json({ versions: rows });
  }));

  r.post(`${B}/versions`, requireBoardRole(pool, 'editor'), wrap(async (req, res) => {
    const v = await saveVersion(pool, req.params.boardId, { label: req.body?.label || 'Saved version', kind: 'manual', userId: req.user.id });
    res.status(201).json(v);
  }));

  r.get(`${B}/versions/:versionId/objects`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT data FROM board_versions WHERE id = $1 AND board_id = $2', [req.params.versionId, req.params.boardId]);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(rows[0].data));
    res.json({ objects: listObjects(doc) });
  }));

  r.post(`${B}/versions/:versionId/restore`, requireBoardRole(pool, 'editor'), wrap(async (req, res) => {
    // safety net: snapshot the current state first so the restore itself can be rolled back
    await saveVersion(pool, req.params.boardId, { label: 'Before restore', kind: 'pre-restore', userId: req.user.id });
    const out = await sync('POST', `/internal/boards/${req.params.boardId}/restore`, {
      versionId: req.params.versionId, by: req.user.id, byName: req.user.name,
    });
    res.json(out);
  }));

  // ---- tracked server actions (AI results, restores): list + undo ----
  r.get(`${B}/actions`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    res.json(await sync('GET', `/internal/boards/${req.params.boardId}/actions`));
  }));

  r.post(`${B}/actions/:actionId/revert`, requireBoardRole(pool, 'editor'), wrap(async (req, res) => {
    res.json(await sync('POST', `/internal/boards/${req.params.boardId}/actions/${req.params.actionId}/revert`, { by: req.user.id }));
  }));

  // ---- AI facilitator jobs (processed asynchronously by the worker) ----
  const AI_KINDS = { cluster: 'editor', diagram: 'editor', summary: 'editor', critique: 'commenter', correct: 'commenter' };
  r.post(`${B}/ai/:kind`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    const kind = req.params.kind;
    const needed = AI_KINDS[kind];
    if (!needed) throw new HttpError(404, 'unknown_ai_kind');
    const rank = { viewer: 1, commenter: 2, editor: 3, owner: 4 };
    if (rank[req.role] < rank[needed]) throw new HttpError(403, 'forbidden', `Requires ${needed} role`);
    const input = req.body || {};
    if (kind === 'diagram' && !String(input.prompt || '').trim()) throw new HttpError(400, 'prompt_required');
    if (kind === 'correct') {
      const { texts } = input;
      if (!Array.isArray(texts) || !texts.length || !texts.every((t) => typeof t === 'string' && t.trim())) throw new HttpError(400, 'texts_required');
      if (texts.length > 50 || texts.join('').length > 10_000) throw new HttpError(400, 'too_long', 'That is too much text to correct at once. Try less of it.');
    }
    const jid = id('job');
    await pool.query('INSERT INTO ai_jobs (id, board_id, user_id, kind, input, message) VALUES ($1,$2,$3,$4,$5,$6)',
      [jid, req.params.boardId, req.user.id, kind, JSON.stringify(input), 'Queued']);
    await pool.query("SELECT pg_notify('ai_jobs', $1)", [jid]);
    res.status(202).json({ job_id: jid, status: 'queued' });
  }));

  // corrections are left out: they can hold a comment that its writer hasn't posted
  r.get(`${B}/ai/jobs`, requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT j.id, j.kind, j.status, j.progress, j.message, j.result, j.error, j.created_at, j.updated_at, u.name AS user_name
       FROM ai_jobs j LEFT JOIN users u ON u.id = j.user_id WHERE j.board_id = $1 AND j.kind <> 'correct' ORDER BY j.created_at DESC LIMIT 20`, [req.params.boardId]);
    res.json({ jobs: rows });
  }));

  r.get('/ai/jobs/:jobId', wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM ai_jobs WHERE id = $1', [req.params.jobId]);
    if (!rows[0]) throw new HttpError(404, 'not_found');
    const { resolveRole } = await import('@mirro/shared');
    const j = rows[0];
    if (!(await resolveRole(pool, j.board_id, req.user.id))) throw new HttpError(404, 'not_found');
    if (j.kind === 'correct' && j.user_id !== req.user.id) throw new HttpError(404, 'not_found');
    res.json({ id: j.id, kind: j.kind, status: j.status, progress: j.progress, message: j.message, result: j.result, error: j.error });
  }));

  return r;
}

export async function saveVersion(pool, boardId, { label, kind, userId }) {
  const state = await sync('GET', `/internal/boards/${boardId}/state`, null, { raw: true });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const vid = id('v');
  const count = doc.getMap('objects').size;
  await pool.query('INSERT INTO board_versions (id, board_id, label, kind, data, object_count, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [vid, boardId, String(label).slice(0, 120), kind, Buffer.from(state), count, userId]);
  return { id: vid, label, kind, object_count: count };
}

/** Insert a comment, then notify @mentioned members and earlier participants of the thread. */
export async function addComment(pool, { boardId, objectId, parentId, author, body }) {
  const cid = id('c');
  if (parentId) {
    const p = await pool.query('SELECT object_id FROM comments WHERE id = $1 AND board_id = $2', [parentId, boardId]);
    if (!p.rows[0]) throw new HttpError(404, 'parent_not_found');
    objectId = p.rows[0].object_id;
  }
  await pool.query('INSERT INTO comments (id, board_id, object_id, parent_id, author_id, body) VALUES ($1,$2,$3,$4,$5,$6)',
    [cid, boardId, objectId, parentId, author.id, body]);

  const handles = [...new Set([...body.matchAll(/@([a-z0-9_]{1,30})/gi)].map((m) => m[1].toLowerCase()))];
  const notified = new Set([author.id]);
  const notes = [];
  // only people who can open the board now, so nobody hears from one they were removed from
  const canOpen = `(
    EXISTS (SELECT 1 FROM board_access bm WHERE bm.board_id = $1 AND bm.user_id = u.id) OR
    EXISTS (SELECT 1 FROM workspace_members wm JOIN boards b ON b.workspace_id = wm.workspace_id WHERE b.id = $1 AND wm.user_id = u.id))`;
  if (handles.length) {
    const { rows } = await pool.query(`SELECT u.id FROM users u WHERE lower(u.handle) = ANY($2) AND ${canOpen}`, [boardId, handles]);
    for (const u of rows) if (!notified.has(u.id)) { notified.add(u.id); notes.push([u.id, 'mention']); }
  }
  const root = parentId || null;
  if (root) {
    const { rows } = await pool.query(
      `SELECT u.id FROM users u WHERE u.id IN (SELECT author_id FROM comments WHERE id = $2 OR parent_id = $2) AND ${canOpen}`, [boardId, root]);
    for (const u of rows) if (!notified.has(u.id)) { notified.add(u.id); notes.push([u.id, 'reply']); }
  }
  for (const [uid, kind] of notes) {
    const text = kind === 'mention' ? `${author.name} mentioned you: ${body.slice(0, 140)}` : `${author.name} replied: ${body.slice(0, 140)}`;
    await pool.query('INSERT INTO notifications (id, user_id, board_id, comment_id, kind, body, actor_name) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [id('n'), uid, boardId, cid, kind, text, author.name]);
  }
  announce({ boardId, userIds: notes.map(([uid]) => uid) });
  const { rows } = await pool.query(
    `SELECT c.*, u.name AS author_name, u.handle AS author_handle FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.id = $1`, [cid]);
  return { ...rows[0], notified: notes.length };
}

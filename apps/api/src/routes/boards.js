import express from 'express';
import crypto from 'node:crypto';
import { ROLES, roleAtLeast, resolveRole } from '@mirro/shared';
import { wrap, HttpError, id, requireBoardRole, sync, disconnectUser } from '../lib.js';
import { createWorkspace } from './auth.js';

export async function createBoard(pool, { workspaceId, userId, title }) {
  const bid = id('b');
  await pool.query('INSERT INTO boards (id, workspace_id, title, created_by) VALUES ($1,$2,$3,$4)', [bid, workspaceId, title, userId]);
  await pool.query("INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,'owner')", [bid, userId]);
  return bid;
}

async function workspaceRole(pool, wid, uid) {
  const { rows } = await pool.query('SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', [wid, uid]);
  return rows[0]?.role || null;
}

/** Owners step down by handing over, so there is always someone in charge. */
function refuseToLowerSelf(req, userId, role) {
  if (userId === req.user.id && role !== 'owner') {
    throw new HttpError(400, 'owner_must_hand_over', "You are the owner, so you can't lower your own role. Hand ownership to someone else instead.");
  }
}

/** The person a handover names: anyone but the caller. */
function newOwner(req) {
  const uid = req.body?.user_id;
  if (typeof uid !== 'string' || !uid) throw new HttpError(400, 'invalid_user');
  if (uid === req.user.id) throw new HttpError(400, 'already_owner', 'Pick someone else to hand ownership to');
  return uid;
}

export default function boardRoutes(pool) {
  const r = express.Router();

  // ---- workspaces ----
  r.get('/workspaces', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT w.id, w.name, wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = $1 ORDER BY w.created_at`, [req.user.id]);
    res.json({ workspaces: rows });
  }));

  r.post('/workspaces', wrap(async (req, res) => {
    const name = String(req.body?.name || 'New workspace').slice(0, 80);
    const wid = await createWorkspace(pool, req.user.id, name);
    res.status(201).json({ id: wid, name, role: 'owner' });
  }));

  r.get('/workspaces/:wid/members', wrap(async (req, res) => {
    if (!(await workspaceRole(pool, req.params.wid, req.user.id))) throw new HttpError(404, 'not_found');
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email, u.handle, wm.role FROM workspace_members wm JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1 ORDER BY u.name`, [req.params.wid]);
    res.json({ members: rows });
  }));

  r.post('/workspaces/:wid/members', wrap(async (req, res) => {
    const myRole = await workspaceRole(pool, req.params.wid, req.user.id);
    if (myRole !== 'owner') throw new HttpError(403, 'forbidden', 'Only workspace owners can add members');
    const { email, role = 'editor' } = req.body || {};
    if (!ROLES.includes(role)) throw new HttpError(400, 'invalid_role');
    const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [(email || '').toLowerCase()]);
    if (!rows[0]) throw new HttpError(404, 'user_not_found', 'No user with that email. Ask them to sign up first, or send a share link.');
    refuseToLowerSelf(req, rows[0].id, role);
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,$3)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [req.params.wid, rows[0].id, role]);
    disconnectUser(rows[0].id);
    res.status(201).json({ ok: true });
  }));

  // the named member becomes owner and the caller an editor, both or neither
  r.post('/workspaces/:wid/handover', wrap(async (req, res) => {
    const { wid } = req.params;
    if ((await workspaceRole(pool, wid, req.user.id)) !== 'owner') throw new HttpError(403, 'forbidden', 'Only workspace owners can hand over ownership');
    const uid = newOwner(req);
    if (!(await workspaceRole(pool, wid, uid))) throw new HttpError(404, 'not_a_member', 'Add them to the workspace first');
    await pool.query(
      `UPDATE workspace_members SET role = CASE user_id WHEN $2 THEN 'owner' ELSE 'editor' END
       WHERE workspace_id = $1 AND user_id IN ($2, $3)`, [wid, uid, req.user.id]);
    disconnectUser(uid);
    disconnectUser(req.user.id);
    res.json({ ok: true, role: 'editor' });
  }));

  // Removal covers the workspace's boards too: roles given on single boards, or by creating one, go with it.
  r.delete('/workspaces/:wid/members/:userId', wrap(async (req, res) => {
    const { wid, userId } = req.params;
    if ((await workspaceRole(pool, wid, req.user.id)) !== 'owner') throw new HttpError(403, 'forbidden', 'Only workspace owners can remove members');
    if (userId === req.user.id) throw new HttpError(400, 'owner_must_hand_over', "You are the owner, so you can't remove yourself. Hand ownership to someone else first.");
    if (!(await workspaceRole(pool, wid, userId))) throw new HttpError(404, 'not_a_member', 'They are not in this workspace');
    await pool.query(
      `WITH board_roles AS (
         DELETE FROM board_members bm USING boards b WHERE b.id = bm.board_id AND b.workspace_id = $1 AND bm.user_id = $2)
       DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [wid, userId]);
    disconnectUser(userId);
    res.json({ ok: true });
  }));

  r.get('/workspaces/:wid/boards', wrap(async (req, res) => {
    if (!(await workspaceRole(pool, req.params.wid, req.user.id))) throw new HttpError(404, 'not_found');
    const { rows } = await pool.query(
      'SELECT id, title, created_at, updated_at FROM boards WHERE workspace_id = $1 AND deleted_at IS NULL ORDER BY updated_at DESC',
      [req.params.wid]);
    res.json({ boards: rows });
  }));

  // boards shared directly with me (outside my workspaces)
  r.get('/boards', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT b.id, b.title, b.workspace_id, bm.role, b.updated_at FROM boards b JOIN board_members bm ON bm.board_id = b.id
       WHERE bm.user_id = $1 AND b.deleted_at IS NULL ORDER BY b.updated_at DESC LIMIT 200`, [req.user.id]);
    res.json({ boards: rows });
  }));

  r.post('/boards', wrap(async (req, res) => {
    const { workspace_id: wid, title = 'Untitled board' } = req.body || {};
    const role = await workspaceRole(pool, wid, req.user.id);
    if (!role || !roleAtLeast(role, 'editor')) throw new HttpError(403, 'forbidden', 'You cannot create boards in this workspace');
    const bid = await createBoard(pool, { workspaceId: wid, userId: req.user.id, title: String(title).slice(0, 120) });
    res.status(201).json({ id: bid, title });
  }));

  r.get('/boards/:boardId', requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT id, title, workspace_id, created_at, updated_at FROM boards WHERE id = $1', [req.params.boardId]);
    res.json({ board: rows[0], role: req.role, me: req.user });
  }));

  r.patch('/boards/:boardId', requireBoardRole(pool, 'editor'), wrap(async (req, res) => {
    const title = String(req.body?.title || '').slice(0, 120);
    if (!title) throw new HttpError(400, 'invalid_title');
    await pool.query('UPDATE boards SET title = $2, updated_at = now() WHERE id = $1', [req.params.boardId, title]);
    res.json({ ok: true });
  }));

  r.delete('/boards/:boardId', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    await pool.query('UPDATE boards SET deleted_at = now() WHERE id = $1', [req.params.boardId]);
    res.json({ ok: true });
  }));

  // ---- board members ----
  r.get('/boards/:boardId/members', requireBoardRole(pool, 'viewer'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.handle, u.email, m.role, m.source FROM (
         SELECT user_id, role, 'board' AS source FROM board_members WHERE board_id = $1
         UNION ALL
         SELECT wm.user_id, wm.role, 'workspace' FROM workspace_members wm JOIN boards b ON b.workspace_id = wm.workspace_id WHERE b.id = $1
       ) m JOIN users u ON u.id = m.user_id ORDER BY u.name, u.id, m.source`, [req.params.boardId]);
    // collapse to strongest role per user (the workspace one if they are equal: a board can't lower it)
    const byUser = new Map();
    for (const row of rows) {
      const prev = byUser.get(row.id);
      if (!prev || roleAtLeast(row.role, prev.role)) byUser.set(row.id, row);
    }
    const members = [...byUser.values()].map((m) => ({ ...m, email: req.role === 'owner' ? m.email : undefined }));
    res.json({ members });
  }));

  r.post('/boards/:boardId/members', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const { email, user_id: uid, role = 'editor' } = req.body || {};
    if (!ROLES.includes(role)) throw new HttpError(400, 'invalid_role');
    const { rows } = await pool.query('SELECT id FROM users WHERE email = $1 OR id = $2', [(email || '').toLowerCase(), uid || '']);
    if (!rows[0]) throw new HttpError(404, 'user_not_found', 'No user with that email. Send them a share link instead.');
    refuseToLowerSelf(req, rows[0].id, role);
    await pool.query(
      `INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,$3)
       ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [req.params.boardId, rows[0].id, role]);
    // make open sockets reconnect with their new rights
    disconnectUser(rows[0].id);
    res.status(201).json({ ok: true });
  }));

  // as for workspaces. A caller who also owns the workspace still has the owner role afterwards, through it.
  r.post('/boards/:boardId/handover', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const { boardId } = req.params;
    const uid = newOwner(req);
    if (!(await resolveRole(pool, boardId, uid))) throw new HttpError(404, 'not_a_member', 'Invite them to the board first');
    await pool.query(
      `WITH new_owner AS (
         INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,'owner')
         ON CONFLICT (board_id, user_id) DO UPDATE SET role = 'owner')
       UPDATE board_members SET role = 'editor' WHERE board_id = $1 AND user_id = $3`, [boardId, uid, req.user.id]);
    disconnectUser(uid);
    disconnectUser(req.user.id);
    res.json({ ok: true, role: await resolveRole(pool, boardId, req.user.id) });
  }));

  r.delete('/boards/:boardId/members/:userId', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    if (req.params.userId === req.user.id) throw new HttpError(400, 'cannot_remove_self');
    await pool.query('DELETE FROM board_members WHERE board_id = $1 AND user_id = $2', [req.params.boardId, req.params.userId]);
    disconnectUser(req.params.userId);
    res.json({ ok: true });
  }));

  // ---- devices: who has this board, and what still has to be pushed to them ----
  r.get('/boards/:boardId/devices', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    res.json(await sync('GET', `/internal/boards/${req.params.boardId}/devices`));
  }));

  // ---- share links ----
  r.get('/boards/:boardId/share-links', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT token, role, created_at FROM share_links WHERE board_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC', [req.params.boardId]);
    res.json({ links: rows });
  }));

  r.post('/boards/:boardId/share-links', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const role = req.body?.role || 'viewer';
    if (!['editor', 'commenter', 'viewer'].includes(role)) throw new HttpError(400, 'invalid_role');
    const token = crypto.randomBytes(18).toString('base64url');
    await pool.query('INSERT INTO share_links (token, board_id, role, created_by) VALUES ($1,$2,$3,$4)', [token, req.params.boardId, role, req.user.id]);
    res.status(201).json({ token, role, path: `/#/s/${token}` });
  }));

  r.delete('/boards/:boardId/share-links/:token', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    await pool.query('UPDATE share_links SET revoked_at = now() WHERE token = $1 AND board_id = $2', [req.params.token, req.params.boardId]);
    res.json({ ok: true });
  }));

  r.post('/share/:token/join', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT s.board_id, s.role FROM share_links s JOIN boards b ON b.id = s.board_id
       WHERE s.token = $1 AND s.revoked_at IS NULL AND b.deleted_at IS NULL`, [req.params.token]);
    if (!rows[0]) throw new HttpError(404, 'invalid_link', 'This share link is invalid or was revoked');
    const { board_id: bid, role } = rows[0];
    // never downgrade an existing membership through a link
    await pool.query(
      `INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,$3)
       ON CONFLICT (board_id, user_id) DO UPDATE SET role = CASE
         WHEN array_position(ARRAY['viewer','commenter','editor','owner'], board_members.role)
              >= array_position(ARRAY['viewer','commenter','editor','owner'], EXCLUDED.role)
         THEN board_members.role ELSE EXCLUDED.role END`, [bid, req.user.id, role]);
    res.json({ board_id: bid });
  }));

  return r;
}

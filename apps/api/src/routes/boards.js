import express from 'express';
import crypto from 'node:crypto';
import { ROLES, resolveRole, roleAtLeast } from '@mirro/shared';
import { wrap, HttpError, id, requireBoardRole, sync, disconnectUser, LINK_STATE } from '../lib.js';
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

/** Drop what someone got by joining this board through its links. */
function forgetLinks(pool, boardId, userId) {
  return pool.query(
    'DELETE FROM share_link_members l USING share_links s WHERE s.token = l.token AND s.board_id = $1 AND l.user_id = $2', [boardId, userId]);
}

// Every share link expires. The owner picks a number of days or an exact time, and can change it later.
const DAY = 86400_000;
function linkEnd({ expires_in_days: days = 7, expires_at: at } = {}) {
  if (at !== undefined) {
    const left = (typeof at === 'string' ? Date.parse(at) : NaN) - Date.now();
    if (!(left > 0 && left <= 365 * DAY)) throw new HttpError(400, 'invalid_expiry', 'Pick an end time in the future, at most 365 days from now');
    return new Date(at);
  }
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new HttpError(400, 'invalid_expiry', 'expires_in_days must be a whole number from 1 to 365');
  }
  return new Date(Date.now() + days * DAY);
}

/** What a share link offers. Anyone who has the link may ask, but only a working one tells them the board's name. */
export const describeLink = (pool) => wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.title AS board_title, u.name AS shared_by, s.role, ${LINK_STATE}
     FROM share_links s JOIN boards b ON b.id = s.board_id LEFT JOIN users u ON u.id = s.created_by
     WHERE s.token = $1 AND b.deleted_at IS NULL`, [req.params.token]);
  if (!rows[0]) throw new HttpError(404, 'invalid_link', 'This share link is invalid');
  const { board_title: title, ...link } = rows[0];
  res.json(link.state === 'working' ? { ...link, board_title: title } : link);
});

/** If the caller has this role only until a share link ends: who made the link, and when that is. */
async function accessByLink(pool, boardId, userId, role) {
  const { rows } = await pool.query(
    `SELECT a.expires_at,
       (SELECT u.name FROM share_link_members l JOIN share_links s ON s.token = l.token JOIN users u ON u.id = s.created_by
        WHERE s.board_id = $1 AND l.user_id = $2 AND s.role = $3 AND s.revoked_at IS NULL
        ORDER BY s.expires_at DESC NULLS FIRST LIMIT 1) AS shared_by
     FROM board_access a WHERE a.board_id = $1 AND a.user_id = $2 AND a.role = $3 AND a.via_link
       AND NOT EXISTS (SELECT 1 FROM workspace_members wm JOIN boards b ON b.workspace_id = wm.workspace_id
                       WHERE b.id = $1 AND wm.user_id = $2 AND wm.role = $3)`, [boardId, userId, role]);
  return rows[0] || null;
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

  // Removal covers the workspace's boards too: roles given on single boards, by creating one or by a share link, go with it.
  r.delete('/workspaces/:wid/members/:userId', wrap(async (req, res) => {
    const { wid, userId } = req.params;
    if ((await workspaceRole(pool, wid, req.user.id)) !== 'owner') throw new HttpError(403, 'forbidden', 'Only workspace owners can remove members');
    if (userId === req.user.id) throw new HttpError(400, 'owner_must_hand_over', "You are the owner, so you can't remove yourself. Hand ownership to someone else first.");
    if (!(await workspaceRole(pool, wid, userId))) throw new HttpError(404, 'not_a_member', 'They are not in this workspace');
    await pool.query(
      `WITH board_roles AS (
         DELETE FROM board_members bm USING boards b WHERE b.id = bm.board_id AND b.workspace_id = $1 AND bm.user_id = $2),
       link_roles AS (
         DELETE FROM share_link_members l USING share_links s, boards b
         WHERE s.token = l.token AND b.id = s.board_id AND b.workspace_id = $1 AND l.user_id = $2)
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
      `SELECT b.id, b.title, b.workspace_id, bm.role, bm.expires_at, b.updated_at FROM boards b JOIN board_access bm ON bm.board_id = b.id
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
    const byLink = await accessByLink(pool, req.params.boardId, req.user.id, req.role);
    res.json({ board: rows[0], role: req.role, by_link: byLink, me: req.user });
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
      `SELECT u.id, u.name, u.handle, u.email, m.role, m.source, m.via_link, m.expires_at FROM (
         SELECT user_id, role, 'board' AS source, via_link, expires_at FROM board_access WHERE board_id = $1
         UNION ALL
         SELECT wm.user_id, wm.role, 'workspace', FALSE, NULL FROM workspace_members wm JOIN boards b ON b.workspace_id = wm.workspace_id WHERE b.id = $1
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
    // a role the owner gives replaces the one from a link, so it can be lower and outlives the link
    await forgetLinks(pool, req.params.boardId, rows[0].id);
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
    await forgetLinks(pool, boardId, uid);
    disconnectUser(uid);
    disconnectUser(req.user.id);
    res.json({ ok: true, role: await resolveRole(pool, boardId, req.user.id) });
  }));

  r.delete('/boards/:boardId/members/:userId', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    if (req.params.userId === req.user.id) throw new HttpError(400, 'cannot_remove_self');
    await pool.query('DELETE FROM board_members WHERE board_id = $1 AND user_id = $2', [req.params.boardId, req.params.userId]);
    await forgetLinks(pool, req.params.boardId, req.params.userId);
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
      `SELECT s.token, s.role, s.created_at, s.expires_at, count(u.id)::int AS joined,
         COALESCE(json_agg(json_build_object('id', u.id, 'name', u.name) ORDER BY l.joined_at) FILTER (WHERE u.id IS NOT NULL), '[]') AS people
       FROM share_links s LEFT JOIN share_link_members l ON l.token = s.token LEFT JOIN users u ON u.id = l.user_id
       WHERE s.board_id = $1 AND s.revoked_at IS NULL GROUP BY s.token ORDER BY s.created_at DESC`, [req.params.boardId]);
    res.json({ links: rows });
  }));

  r.post('/boards/:boardId/share-links', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const role = req.body?.role || 'viewer';
    if (!['editor', 'commenter', 'viewer'].includes(role)) throw new HttpError(400, 'invalid_role');
    const end = linkEnd(req.body);
    const token = crypto.randomBytes(18).toString('base64url');
    const { rows } = await pool.query(
      `INSERT INTO share_links (token, board_id, role, created_by, expires_at)
       VALUES ($1,$2,$3,$4,$5) RETURNING expires_at`,
      [token, req.params.boardId, role, req.user.id, end]);
    res.status(201).json({ token, role, expires_at: rows[0].expires_at, path: `/#/s/${token}` });
  }));

  // also brings back an expired link and the people who joined through it
  r.patch('/boards/:boardId/share-links/:token', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const end = linkEnd(req.body);
    const { rows } = await pool.query(
      `UPDATE share_links SET expires_at = $3
       WHERE token = $1 AND board_id = $2 AND revoked_at IS NULL RETURNING token, role, created_at, expires_at`,
      [req.params.token, req.params.boardId, end]);
    if (!rows[0]) throw new HttpError(404, 'invalid_link', 'This share link does not exist or was revoked');
    // open boards show when they close, so have them load the new time
    const { rows: joined } = await pool.query('SELECT user_id FROM share_link_members WHERE token = $1', [req.params.token]);
    for (const m of joined) disconnectUser(m.user_id);
    res.json(rows[0]);
  }));

  r.delete('/boards/:boardId/share-links/:token', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const { rows } = await pool.query(
      `WITH ended AS (UPDATE share_links SET revoked_at = now() WHERE token = $1 AND board_id = $2 AND revoked_at IS NULL RETURNING token)
       SELECT l.user_id FROM share_link_members l JOIN ended USING (token)`, [req.params.token, req.params.boardId]);
    // (when a link expires instead, the sync server notices by itself)
    for (const m of rows) disconnectUser(m.user_id);
    res.json({ ok: true });
  }));

  r.post('/share/:token/join', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT s.board_id, s.role, s.expires_at <= now() AS expired FROM share_links s JOIN boards b ON b.id = s.board_id
       WHERE s.token = $1 AND s.revoked_at IS NULL AND b.deleted_at IS NULL`, [req.params.token]);
    if (!rows[0]) throw new HttpError(404, 'invalid_link', 'This share link is invalid or was revoked');
    const { board_id: bid, role, expired } = rows[0];
    if (expired) {
      // an expired link gives no access, but still opens the board for people who have it
      if (await resolveRole(pool, bid, req.user.id)) return res.json({ board_id: bid });
      throw new HttpError(410, 'link_expired', 'This share link has expired. Ask the board owner for a new one.');
    }
    // nothing to add for someone whose own role is already as strong
    const { rows: own } = await pool.query(
      `SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2
       UNION ALL
       SELECT wm.role FROM workspace_members wm JOIN boards b ON b.workspace_id = wm.workspace_id WHERE b.id = $1 AND wm.user_id = $2`,
      [bid, req.user.id]);
    let joined = false; // for the first time, so the board can say what the link allows
    if (!own.some((m) => roleAtLeast(m.role, role))) {
      const added = await pool.query('INSERT INTO share_link_members (token, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.token, req.user.id]);
      joined = added.rowCount > 0;
    }
    res.json({ board_id: bid, joined });
  }));

  return r;
}

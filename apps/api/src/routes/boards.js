import express from 'express';
import crypto from 'node:crypto';
import { MAX_OWNERS, ROLES, canEdit, resolveRole, roleAtLeast, roleOnBoard } from '@mirro/shared';
import { wrap, HttpError, id, requireBoardRole, sync, disconnectUser, LINK_STATE } from '../lib.js';
import { createWorkspace } from './auth.js';

export async function createBoard(pool, { workspaceId, userId, title }) {
  const bid = id('b');
  await pool.query('INSERT INTO boards (id, workspace_id, title, created_by) VALUES ($1,$2,$3,$4)', [bid, workspaceId, title, userId]);
  await pool.query("INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,'owner')", [bid, userId]);
  return bid;
}

/** Run `change` in a transaction, one at a time per workspace or board, so that two changes to its owners can't cross. */
async function changeOwners(pool, table, id, change) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR NO KEY UPDATE`, [id]);
    const out = await change(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

/** Refuse a new owner beyond the limit. `leaving` is who stops being one. A group that is over it already can still shrink. */
function limitOwners(owners, added, leaving) {
  const after = new Set([...owners, added]);
  after.delete(leaving);
  if (after.size > MAX_OWNERS && after.size > owners.length) {
    throw new HttpError(409, 'too_many_owners', `There can be up to ${MAX_OWNERS} owners. Give one of them another role first.`);
  }
}

async function workspaceOwners(client, wid) {
  const { rows } = await client.query("SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND role = 'owner'", [wid]);
  return rows.map((r) => r.user_id);
}

/** The owners set on the board itself. Workspace owners own it too, but don't count here. */
async function boardOwners(client, boardId) {
  const { rows } = await client.query("SELECT user_id FROM board_members WHERE board_id = $1 AND role = 'owner'", [boardId]);
  return rows.map((r) => r.user_id);
}

async function isAdminOwner(pool, wid, uid) {
  return (await pool.query('SELECT 1 FROM workspaces WHERE id = $1 AND admin_id = $2', [wid, uid])).rowCount > 0;
}

/** Only admin owners themselves can end their ownership, by handing it over. */
async function protectAdminOwner(pool, wid, uid) {
  if (await isAdminOwner(pool, wid, uid)) throw new HttpError(403, 'admin_owner', 'They are the admin owner. Only they can hand that over.');
}

async function workspaceRole(pool, wid, uid) {
  const { rows } = await pool.query(
    `SELECT wm.role FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
     WHERE w.id = $1 AND wm.user_id = $2 AND w.deleted_at IS NULL`, [wid, uid]);
  return rows[0]?.role || null;
}

/** Someone's role in the workspace a board belongs to. */
async function boardWorkspaceRole(pool, boardId, uid) {
  const { rows } = await pool.query(
    'SELECT wm.role FROM workspace_members wm JOIN boards b ON b.workspace_id = wm.workspace_id WHERE b.id = $1 AND wm.user_id = $2', [boardId, uid]);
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
      `SELECT w.id, w.name, w.editors_can_create, wm.role, w.admin_id = wm.user_id AS is_admin FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = $1 AND w.deleted_at IS NULL ORDER BY w.created_at`, [req.user.id]);
    res.json({ workspaces: rows });
  }));

  r.post('/workspaces', wrap(async (req, res) => {
    const name = String(req.body?.name || 'New workspace').slice(0, 80);
    const wid = await createWorkspace(pool, req.user.id, name);
    res.status(201).json({ id: wid, name, role: 'owner' });
  }));

  // settings, for owners
  r.patch('/workspaces/:wid', wrap(async (req, res) => {
    const { wid } = req.params;
    if ((await workspaceRole(pool, wid, req.user.id)) !== 'owner') throw new HttpError(403, 'forbidden', 'Only workspace owners can change its settings');
    const { editors_can_create: editorsCanCreate } = req.body || {};
    if (typeof editorsCanCreate !== 'boolean') throw new HttpError(400, 'invalid_setting', 'editors_can_create must be true or false');
    await pool.query('UPDATE workspaces SET editors_can_create = $2 WHERE id = $1', [wid, editorsCanCreate]);
    res.json({ ok: true, editors_can_create: editorsCanCreate });
  }));

  // Takes every board in it along. Rows are only marked, with the same time on each, so a mistake can be undone in the database.
  r.delete('/workspaces/:wid', wrap(async (req, res) => {
    const { wid } = req.params;
    if (!(await workspaceRole(pool, wid, req.user.id))) throw new HttpError(404, 'not_found');
    if (!(await isAdminOwner(pool, wid, req.user.id))) throw new HttpError(403, 'forbidden', 'Only the admin owner can delete this workspace');
    const { rows } = await pool.query(
      `WITH gone AS (UPDATE workspaces SET deleted_at = now() WHERE id = $1),
         boards_gone AS (UPDATE boards SET deleted_at = now() WHERE workspace_id = $1 AND deleted_at IS NULL)
       SELECT user_id FROM workspace_members WHERE workspace_id = $1
       UNION
       SELECT a.user_id FROM board_access a JOIN boards b ON b.id = a.board_id WHERE b.workspace_id = $1`, [wid]);
    for (const m of rows) disconnectUser(m.user_id);
    res.json({ ok: true });
  }));

  r.get('/workspaces/:wid/members', wrap(async (req, res) => {
    if (!(await workspaceRole(pool, req.params.wid, req.user.id))) throw new HttpError(404, 'not_found');
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email, u.handle, wm.role, w.admin_id = u.id AS is_admin
       FROM workspace_members wm JOIN users u ON u.id = wm.user_id JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.workspace_id = $1 ORDER BY u.name`, [req.params.wid]);
    res.json({ members: rows });
  }));

  r.post('/workspaces/:wid/members', wrap(async (req, res) => {
    const { wid } = req.params;
    if ((await workspaceRole(pool, wid, req.user.id)) !== 'owner') throw new HttpError(403, 'forbidden', 'Only workspace owners can add members');
    const { email, role = 'editor' } = req.body || {};
    if (!ROLES.includes(role)) throw new HttpError(400, 'invalid_role');
    const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [(email || '').toLowerCase()]);
    if (!rows[0]) throw new HttpError(404, 'user_not_found', 'No user with that email. Ask them to sign up first, or send a share link.');
    const uid = rows[0].id;
    refuseToLowerSelf(req, uid, role);
    await changeOwners(pool, 'workspaces', wid, async (client) => {
      if (role === 'owner') limitOwners(await workspaceOwners(client, wid), uid);
      else await protectAdminOwner(client, wid, uid);
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,$3)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [wid, uid, role]);
    });
    disconnectUser(uid);
    res.status(201).json({ ok: true });
  }));

  // The named member becomes owner and the caller an editor, both or neither. From the admin owner, that role goes along.
  r.post('/workspaces/:wid/handover', wrap(async (req, res) => {
    const { wid } = req.params;
    let uid;
    await changeOwners(pool, 'workspaces', wid, async (client) => {
      if ((await workspaceRole(client, wid, req.user.id)) !== 'owner') throw new HttpError(403, 'forbidden', 'Only workspace owners can hand over ownership');
      uid = newOwner(req);
      if (!(await workspaceRole(client, wid, uid))) throw new HttpError(404, 'not_a_member', 'Add them to the workspace first');
      limitOwners(await workspaceOwners(client, wid), uid, req.user.id);
      await client.query('UPDATE workspaces SET admin_id = $2 WHERE id = $1 AND admin_id = $3', [wid, uid, req.user.id]);
      await client.query(
        `UPDATE workspace_members SET role = CASE user_id WHEN $2 THEN 'owner' ELSE 'editor' END
         WHERE workspace_id = $1 AND user_id IN ($2, $3)`, [wid, uid, req.user.id]);
    });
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
    await changeOwners(pool, 'workspaces', wid, async (client) => {
      await protectAdminOwner(client, wid, userId);
      await client.query(
        `WITH board_roles AS (
           DELETE FROM board_members bm USING boards b WHERE b.id = bm.board_id AND b.workspace_id = $1 AND bm.user_id = $2),
         link_roles AS (
           DELETE FROM share_link_members l USING share_links s, boards b
           WHERE s.token = l.token AND b.id = s.board_id AND b.workspace_id = $1 AND l.user_id = $2)
         DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [wid, userId]);
    });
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
    if (!canEdit(role)) throw new HttpError(403, 'forbidden', 'You cannot create boards in this workspace');
    if (role !== 'owner') {
      const { rows } = await pool.query('SELECT editors_can_create FROM workspaces WHERE id = $1', [wid]);
      if (!rows[0].editors_can_create) throw new HttpError(403, 'only_owners_create', 'Only owners can create boards in this workspace');
    }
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
      `SELECT u.id, u.name, u.handle, u.email, wm.role AS workspace_role, a.role AS board_role, a.via_link, a.expires_at
       FROM (SELECT * FROM board_access WHERE board_id = $1) a
       FULL JOIN (SELECT m.user_id, m.role FROM workspace_members m JOIN boards b ON b.workspace_id = m.workspace_id WHERE b.id = $1) wm USING (user_id)
       JOIN users u ON u.id = user_id ORDER BY u.name, u.id`, [req.params.boardId]);
    const members = rows.map(({ board_role: boardRole, via_link: viaLink, expires_at: expiresAt, email, ...m }) => {
      const role = roleOnBoard({ workspaceRole: m.workspace_role, boardRole, viaLink });
      // where the role comes from: the workspace, or this board (set by an owner, or through a link that adds to it)
      const fromBoard = m.workspace_role !== 'owner' && Boolean(boardRole) && !(viaLink && role === m.workspace_role);
      return {
        ...m, email: req.role === 'owner' ? email : undefined,
        role, source: fromBoard ? 'board' : 'workspace', via_link: fromBoard && viaLink, expires_at: fromBoard ? expiresAt : null,
      };
    });
    res.json({ members });
  }));

  r.post('/boards/:boardId/members', requireBoardRole(pool, 'owner'), wrap(async (req, res) => {
    const { email, user_id: uid, role = 'editor' } = req.body || {};
    if (!ROLES.includes(role)) throw new HttpError(400, 'invalid_role');
    const { rows } = await pool.query('SELECT id FROM users WHERE email = $1 OR id = $2', [(email || '').toLowerCase(), uid || '']);
    if (!rows[0]) throw new HttpError(404, 'user_not_found', 'No user with that email. Send them a share link instead.');
    refuseToLowerSelf(req, rows[0].id, role);
    if (role !== 'owner' && (await boardWorkspaceRole(pool, req.params.boardId, rows[0].id)) === 'owner') {
      throw new HttpError(400, 'workspace_owner', 'They own this workspace, so they are always an owner of its boards.');
    }
    await changeOwners(pool, 'boards', req.params.boardId, async (client) => {
      if (role === 'owner') limitOwners(await boardOwners(client, req.params.boardId), rows[0].id);
      await client.query(
        `INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,$3)
         ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [req.params.boardId, rows[0].id, role]);
    });
    // a role the owner gives replaces the one from a link, so it outlives the link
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
    await changeOwners(pool, 'boards', boardId, async (client) => {
      limitOwners(await boardOwners(client, boardId), uid, req.user.id);
      await client.query(
        `WITH new_owner AS (
           INSERT INTO board_members (board_id, user_id, role) VALUES ($1,$2,'owner')
           ON CONFLICT (board_id, user_id) DO UPDATE SET role = 'owner')
         UPDATE board_members SET role = 'editor' WHERE board_id = $1 AND user_id = $3`, [boardId, uid, req.user.id]);
    });
    await forgetLinks(pool, boardId, uid);
    disconnectUser(uid);
    disconnectUser(req.user.id);
    res.json({ ok: true, role: await resolveRole(pool, boardId, req.user.id) });
  }));

  // someone in the workspace falls back to their role there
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
         COALESCE(json_agg(json_build_object('id', u.id, 'name', u.name, 'keeps',
           -- whether they can still open the board without this link
           EXISTS (SELECT 1 FROM board_members bm WHERE bm.board_id = s.board_id AND bm.user_id = u.id)
           OR EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = b.workspace_id AND wm.user_id = u.id)
           OR EXISTS (SELECT 1 FROM share_link_members ol JOIN share_links o ON o.token = ol.token
                      WHERE ol.user_id = u.id AND o.board_id = s.board_id AND o.token <> s.token
                        AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > now()))
         ) ORDER BY l.joined_at) FILTER (WHERE u.id IS NOT NULL), '[]') AS people
       FROM share_links s JOIN boards b ON b.id = s.board_id
       LEFT JOIN share_link_members l ON l.token = s.token LEFT JOIN users u ON u.id = l.user_id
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
    // nothing to add for someone whose role an owner set on this board, or whose workspace role is already as strong
    const { rows: [set] } = await pool.query('SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2', [bid, req.user.id]);
    let joined = false; // for the first time, so the board can say what the link allows
    if (!set && !roleAtLeast(await boardWorkspaceRole(pool, bid, req.user.id), role)) {
      const added = await pool.query('INSERT INTO share_link_members (token, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.token, req.user.id]);
      joined = added.rowCount > 0;
    }
    // a role an owner set stays as it is, also when the link offers more
    const mine = await resolveRole(pool, bid, req.user.id);
    res.json({ board_id: bid, joined, ...(roleAtLeast(mine, role) ? {} : { limited_to: mine }) });
  }));

  return r;
}

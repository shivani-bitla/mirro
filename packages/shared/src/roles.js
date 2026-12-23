// Role model shared by every service. Higher rank = more power.
export const ROLES = ['viewer', 'commenter', 'editor', 'owner'];
export const ROLE_RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

export function roleAtLeast(role, needed) {
  return (ROLE_RANK[role] || 0) >= ROLE_RANK[needed];
}

export function maxRole(a, b) {
  return (ROLE_RANK[a] || 0) >= (ROLE_RANK[b] || 0) ? a : b;
}

export const canEdit = (role) => roleAtLeast(role, 'editor');
export const canComment = (role) => roleAtLeast(role, 'commenter');

// SQL used by api and sync to resolve a user's effective role on a board:
// the strongest of their board access (their own role, or a share link that still works)
// and their workspace membership.
export const RESOLVE_ROLE_SQL = `
  SELECT
    (SELECT role FROM board_access WHERE board_id = $1 AND user_id = $2) AS board_role,
    (SELECT wm.role FROM workspace_members wm JOIN boards b ON b.workspace_id = wm.workspace_id
       WHERE b.id = $1 AND wm.user_id = $2) AS workspace_role,
    (SELECT 1 FROM boards WHERE id = $1 AND deleted_at IS NULL) AS board_exists`;

export async function resolveRole(pool, boardId, userId) {
  const { rows } = await pool.query(RESOLVE_ROLE_SQL, [boardId, userId]);
  const r = rows[0];
  if (!r || !r.board_exists) return null;
  const role = maxRole(r.board_role, r.workspace_role);
  return ROLE_RANK[role] ? role : null;
}

/**
 * Pick the sync instance that "owns" a board for internal HTTP calls (consistent
 * hash), so REST reads always see REST/AI writes immediately. Browsers may still
 * connect to any instance; Redis fans updates out between them. Returns the list
 * in preference order, so callers can fail over.
 */
export function syncOrder(urls, boardId) {
  if (urls.length < 2) return urls;
  let h = 2166136261;
  for (const c of boardId) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const i = h % urls.length;
  return [...urls.slice(i), ...urls.slice(0, i)];
}

// Role model shared by every service. Higher rank = more power.
export const ROLES = ['viewer', 'commenter', 'editor', 'owner'];
export const ROLE_RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

/** How many owners a workspace can have, and how many can be set on one board. */
export const MAX_OWNERS = 3;

export function roleAtLeast(role, needed) {
  return (ROLE_RANK[role] || 0) >= ROLE_RANK[needed];
}

export function maxRole(a, b) {
  return (ROLE_RANK[a] || 0) >= (ROLE_RANK[b] || 0) ? a : b;
}

export const canEdit = (role) => roleAtLeast(role, 'editor');
export const canComment = (role) => roleAtLeast(role, 'commenter');

/**
 * The role someone has on a board. A role set on the board itself counts, whether it is
 * weaker or stronger than their workspace role. A share link (viaLink) can only add to the
 * workspace role. Workspace owners own every board in the workspace.
 */
export function roleOnBoard({ workspaceRole, boardRole, viaLink }) {
  if (workspaceRole === 'owner' || !boardRole) return workspaceRole || null;
  return viaLink ? maxRole(boardRole, workspaceRole) : boardRole;
}

// SQL used by api and sync to look up what roleOnBoard needs. No row: the board doesn't exist.
export const RESOLVE_ROLE_SQL = `
  SELECT a.role AS "boardRole", a.via_link AS "viaLink", wm.role AS "workspaceRole"
  FROM boards b
  LEFT JOIN board_access a ON a.board_id = b.id AND a.user_id = $2
  LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = $2
  WHERE b.id = $1 AND b.deleted_at IS NULL`;

export async function resolveRole(pool, boardId, userId) {
  const { rows } = await pool.query(RESOLVE_ROLE_SQL, [boardId, userId]);
  return rows[0] ? roleOnBoard(rows[0]) : null;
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

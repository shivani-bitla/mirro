-- Mirro schema. Idempotent: safe to run on every boot.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  handle TEXT UNIQUE NOT NULL,          -- used for @mentions
  password_hash TEXT,
  is_bot BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS editors_can_create BOOLEAN NOT NULL DEFAULT TRUE; -- boards; owners always can
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
-- The admin owner: the one owner who can delete the workspace. Always also an 'owner' in workspace_members.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS admin_id TEXT REFERENCES users(id);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (workspace_id, user_id)
);

-- Workspaces from before there was an admin owner: whoever created it, or if they handed it over, the owner with the oldest account.
UPDATE workspaces w SET admin_id = (
  SELECT m.user_id FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = w.id AND m.role = 'owner'
  ORDER BY m.user_id = w.created_by DESC, u.created_at, u.id LIMIT 1)
WHERE admin_id IS NULL;

CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS board_members (
  board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (board_id, user_id)
);

CREATE TABLE IF NOT EXISTS share_links (
  token TEXT PRIMARY KEY,
  board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('editor','commenter','viewer')),
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,               -- NULL only on links made before links expired
  revoked_at TIMESTAMPTZ
);
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS share_links_board_idx ON share_links (board_id);

-- Who joined through which link. The role stays on the link, so it ends when the link does.
CREATE TABLE IF NOT EXISTS share_link_members (
  token TEXT REFERENCES share_links(token) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (token, user_id)
);
CREATE INDEX IF NOT EXISTS share_link_members_user_idx ON share_link_members (user_id);

-- Everyone who can open a board right now without being in its workspace: with the role set
-- for them on the board, or else the strongest of the links they joined through that still
-- work. Read access from here, not from board_members.
CREATE OR REPLACE VIEW board_access AS
  SELECT DISTINCT ON (board_id, user_id) board_id, user_id, role, via_link, expires_at FROM (
    SELECT board_id, user_id, role, FALSE AS via_link, NULL::timestamptz AS expires_at FROM board_members
    UNION ALL
    SELECT s.board_id, l.user_id, s.role, TRUE, s.expires_at FROM share_link_members l JOIN share_links s ON s.token = l.token
    WHERE s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
  ) a
  ORDER BY board_id, user_id, via_link, array_position(ARRAY['viewer','commenter','editor','owner'], role) DESC, expires_at DESC NULLS FIRST;

-- CRDT persistence: one compacted snapshot per board plus an append-only log of
-- incremental Yjs updates written since. Loading = snapshot + every log row
-- (Yjs updates are idempotent and commutative, so order and overlap don't matter).
CREATE TABLE IF NOT EXISTS board_snapshots (
  board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
  data BYTEA NOT NULL,
  updates_merged BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS board_updates (
  id BIGSERIAL PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_updates_board_idx ON board_updates (board_id, id);

-- Version history: full document states, created automatically during compaction
-- (at most every few minutes), manually, and right before every restore.
CREATE TABLE IF NOT EXISTS board_versions (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  label TEXT,
  kind TEXT NOT NULL DEFAULT 'auto',
  data BYTEA NOT NULL,
  object_count INT NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS board_versions_board_idx ON board_versions (board_id, created_at DESC);

-- Every device that has opened a board and the last version it confirmed having
-- (an encoded Yjs snapshot). Comparing it with the live board gives what is left to push.
CREATE TABLE IF NOT EXISTS board_devices (
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,              -- random id kept in the browser
  conn_id TEXT NOT NULL,                -- the socket that wrote this row last
  version BYTEA,                        -- NULL until the first confirmation
  online BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (board_id, user_id, device_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  object_id TEXT,
  parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES users(id),
  body TEXT NOT NULL,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Where the pin sits. With an object: a share of its width and height (0 to 1), so it stays on the
-- same part when the object moves or is resized; on a line, x is the share of its length. Without
-- one: board coordinates. Both are null for comments made without pointing at a spot.
ALTER TABLE comments ADD COLUMN IF NOT EXISTS x DOUBLE PRECISION;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS y DOUBLE PRECISION;
CREATE INDEX IF NOT EXISTS comments_board_idx ON comments (board_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  actor_name TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_jobs (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id),
  kind TEXT NOT NULL,
  input JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued',   -- queued | running | done | failed
  progress INT NOT NULL DEFAULT 0,
  message TEXT,
  result JSONB,
  error TEXT,
  attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_jobs_status_idx ON ai_jobs (status, created_at);

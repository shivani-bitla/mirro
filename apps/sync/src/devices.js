// Keeps track of which devices have a board, and what still has to be pushed to each.
//
// A board's "version" is a Yjs snapshot: the state vector (how many edits we hold
// from each writer) plus the set of deletions. After sending edits to a device we
// send it a WebSocket ping. Browsers answer pings on their own, and one socket keeps
// messages in order, so the pong proves that everything sent before the ping arrived.
// That version is then saved for the device in Postgres, which all sync instances share.
//
// This only reports. What is really sent is decided by the normal Yjs handshake, so a
// stale row here can never lose an edit; at worst a device looks behind until it reconnects.
import crypto from 'node:crypto';
import * as Y from 'yjs';

export class DeviceTracker {
  constructor(pool, log = console) {
    this.pool = pool;
    this.log = log;
  }

  /** Identify a new socket. A client that sends no device id is only counted while it is connected. */
  identify(deviceId) {
    const connId = crypto.randomUUID();
    const known = /^[\w-]{1,64}$/.test(deviceId || '');
    return { connId, deviceId: known ? deviceId : `session-${connId}`, temporary: !known, saving: Promise.resolve() };
  }

  /** The device is connected. `version` is what it just confirmed having, if anything. */
  seen(boardId, conn, version = null) {
    return this.save(conn,
      `INSERT INTO board_devices (board_id, user_id, device_id, conn_id, version) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (board_id, user_id, device_id) DO UPDATE SET conn_id = EXCLUDED.conn_id, online = TRUE,
         last_seen_at = now(), version = COALESCE(EXCLUDED.version, board_devices.version)`,
      [boardId, conn.user.id, conn.device.deviceId, conn.device.connId, version && Buffer.from(Y.encodeSnapshot(version))]);
  }

  /** The socket closed. Matching conn_id means a page reload's old socket can't mark the new one offline. */
  left(boardId, conn) {
    const where = 'WHERE board_id = $1 AND user_id = $2 AND device_id = $3 AND conn_id = $4';
    return this.save(conn,
      conn.device.temporary ? `DELETE FROM board_devices ${where}` : `UPDATE board_devices SET online = FALSE, last_seen_at = now() ${where}`,
      [boardId, conn.user.id, conn.device.deviceId, conn.device.connId]);
  }

  /** One write at a time per socket, so a late confirmation can't overtake "left". */
  save(conn, sql, params) {
    conn.device.saving = conn.device.saving
      .then(() => this.pool.query(sql, params))
      .catch((e) => this.log.warn('[devices] save failed', e.message));
    return conn.device.saving;
  }

  /**
   * Every device that has this board, compared with the live document.
   * Leaves out people who no longer have access (nothing should be pushed to them)
   * and devices not seen for 30 days. "Online" also needs a recent heartbeat, in case
   * a sync instance died without saying goodbye.
   */
  async status(boardId, doc) {
    const { rows } = await this.pool.query(
      `SELECT d.device_id, d.user_id, u.name AS user_name, d.version, d.last_seen_at,
              d.online AND d.last_seen_at > now() - interval '75 seconds' AS online
       FROM board_devices d JOIN users u ON u.id = d.user_id JOIN boards b ON b.id = d.board_id
       WHERE d.board_id = $1 AND d.last_seen_at > now() - interval '30 days'
         AND (EXISTS (SELECT 1 FROM board_members m WHERE m.board_id = b.id AND m.user_id = d.user_id)
           OR EXISTS (SELECT 1 FROM workspace_members w WHERE w.workspace_id = b.workspace_id AND w.user_id = d.user_id))
       ORDER BY online DESC, d.last_seen_at DESC`, [boardId]);
    const current = Y.snapshot(doc);
    const devices = rows.map(({ version, ...row }) => ({ ...row, ...pendingFor(doc, current, version) }));
    const count = (test) => devices.filter(test).length;
    return {
      devices_total: devices.length,
      devices_online: count((d) => d.online),
      up_to_date: count((d) => !d.needs_push),
      need_push: count((d) => d.needs_push),
      devices,
    };
  }
}

/** What a device that last confirmed `version` (encoded, or null for "nothing yet") is missing. */
export function pendingFor(doc, current, version) {
  const has = version ? Y.decodeSnapshot(new Uint8Array(version)) : Y.emptySnapshot;
  // compare whole snapshots: deleting an object does not move the state vector
  if (Y.equalSnapshots(current, has)) return { needs_push: false, bytes_to_push: 0 };
  return { needs_push: true, bytes_to_push: Y.encodeStateAsUpdate(doc, Y.encodeStateVector(has.sv)).length };
}

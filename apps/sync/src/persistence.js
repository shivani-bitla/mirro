// Snapshot + incremental-update storage for Yjs documents in Postgres.
import * as Y from 'yjs';
import { newId } from '@mirro/shared';

export const COMPACT_EVERY = Number(process.env.COMPACT_EVERY || 300); // log rows before compaction
export const AUTO_VERSION_MS = Number(process.env.AUTO_VERSION_MS || 5 * 60 * 1000);

export class Persistence {
  constructor(pool, log = console) {
    this.pool = pool;
    this.log = log;
    this.pending = new Map(); // boardId -> Uint8Array[] waiting to be written
    this.timer = null;
    this.flushing = null;
  }

  /**
   * Returns the merged state (snapshot + all log rows) and how many rows are in the log.
   * Both are read in one statement: with two, a compaction that commits in between would
   * give the old snapshot and an empty log, and the board would open without its latest edits.
   */
  async load(boardId) {
    const { rows } = await this.pool.query(
      `SELECT 0 AS id, data FROM board_snapshots WHERE board_id = $1
       UNION ALL SELECT id, data FROM board_updates WHERE board_id = $1 ORDER BY id`, [boardId]);
    const parts = rows.map((r) => new Uint8Array(r.data));
    return { update: parts.length ? Y.mergeUpdates(parts) : null, logRows: rows.filter((r) => Number(r.id) > 0).length };
  }

  /**
   * Queue an update; writes are batched every 40ms, and a batch becomes one log row per
   * board. Returns whether this update starts a new row.
   */
  append(boardId, update) {
    const newRow = !this.pending.has(boardId);
    if (newRow) this.pending.set(boardId, []);
    this.pending.get(boardId).push(update);
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 40);
    return newRow;
  }

  async flush() {
    this.timer = null;
    if (this.flushing) await this.flushing;
    const batch = this.pending;
    this.pending = new Map();
    if (!batch.size) return;
    this.flushing = (async () => {
      for (const [boardId, updates] of batch) {
        // merge the batch into a single row: fewer rows, same content
        const merged = updates.length === 1 ? updates[0] : Y.mergeUpdates(updates);
        try {
          await this.pool.query('INSERT INTO board_updates (board_id, data) VALUES ($1, $2)', [boardId, Buffer.from(merged)]);
        } catch (e) {
          this.log.error('[persist] write failed, re-queueing', boardId, e.message);
          if (!this.pending.has(boardId)) this.pending.set(boardId, []);
          this.pending.get(boardId).unshift(merged);
          if (!this.timer) this.timer = setTimeout(() => this.flush(), 1000);
        }
      }
    })();
    await this.flushing;
    this.flushing = null;
  }

  /**
   * Fold the update log into the snapshot. Only the rows actually read are deleted,
   * so a row committed concurrently (even with a lower id) is never lost; it just
   * waits for the next compaction. An advisory lock keeps two sync instances from
   * compacting the same board at once.
   */
  async compact(boardId) {
    await this.flush();
    let client;
    try {
      client = await this.pool.connect();
      await client.query('BEGIN');
      const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok', [boardId]);
      if (!lock.rows[0].ok) { await client.query('ROLLBACK'); return null; }
      const snap = await client.query('SELECT data, updates_merged FROM board_snapshots WHERE board_id = $1 FOR UPDATE', [boardId]);
      const ups = await client.query('SELECT id, data FROM board_updates WHERE board_id = $1 ORDER BY id', [boardId]);
      if (!ups.rows.length) { await client.query('ROLLBACK'); return null; }
      const parts = [];
      if (snap.rows[0]) parts.push(new Uint8Array(snap.rows[0].data));
      for (const r of ups.rows) parts.push(new Uint8Array(r.data));
      // Load into a doc and re-encode: this drops garbage-collected history,
      // unlike mergeUpdates which only concatenates structs.
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.mergeUpdates(parts));
      const state = Y.encodeStateAsUpdate(doc);
      const merged = Number(snap.rows[0]?.updates_merged || 0) + ups.rows.length;
      await client.query(
        `INSERT INTO board_snapshots (board_id, data, updates_merged, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (board_id) DO UPDATE SET data = EXCLUDED.data, updates_merged = EXCLUDED.updates_merged, updated_at = now()`,
        [boardId, Buffer.from(state), merged]);
      await client.query('DELETE FROM board_updates WHERE id = ANY($1::bigint[])', [ups.rows.map((r) => r.id)]);
      // automatic version, at most every AUTO_VERSION_MS
      const last = await client.query(
        "SELECT created_at FROM board_versions WHERE board_id = $1 AND kind = 'auto' ORDER BY created_at DESC LIMIT 1", [boardId]);
      if (!last.rows[0] || Date.now() - new Date(last.rows[0].created_at).getTime() > AUTO_VERSION_MS) {
        const count = doc.getMap('objects').size;
        await client.query(
          "INSERT INTO board_versions (id, board_id, label, kind, data, object_count) VALUES ($1, $2, 'Autosave', 'auto', $3, $4)",
          [newId('v'), boardId, Buffer.from(state), count]);
      }
      await client.query('UPDATE boards SET updated_at = now() WHERE id = $1', [boardId]);
      await client.query('COMMIT');
      doc.destroy();
      return { rows: ups.rows.length, bytes: state.length };
    } catch (e) {
      await client?.query('ROLLBACK').catch(() => {});
      this.log.error('[compact] failed', boardId, e.message);
      return null;
    } finally {
      client?.release();
    }
  }
}

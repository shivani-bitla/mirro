// Tracked server-side edits ("actions").
//
// AI results and version restores are produced on the server, not in anyone's
// browser, so they can't sit in a browser's local undo stack when they are applied.
// Instead each one is applied as ONE Yjs transaction and recorded in
// doc.getMap('actions') together with its inverse (objects created, objects
// deleted with their full contents, and the before/after value of every field it
// changed). Because the record lives in the shared document, every client sees it
// and any editor can undo it; the undo is itself an ordinary CRDT edit.
//
// Reverting is conflict-aware: a field is only put back if it still holds the
// value the action wrote. If a person has changed it since, their edit wins.
import * as Y from 'yjs';
import { getObjectsMap, createObject, objectToJSON, newId, setYText } from './objects.js';

export function getActionsMap(doc) {
  return doc.getMap('actions');
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function readField(ymap, k) {
  const v = ymap.get(k);
  return v instanceof Y.Text ? v.toString() : v;
}

function writeRaw(ymap, k, v) {
  if (k === 'text') {
    let t = ymap.get('text');
    if (!(t instanceof Y.Text)) {
      t = new Y.Text();
      ymap.set('text', t);
    }
    setYText(t, String(v ?? ''));
  } else if (v === undefined || v === null) ymap.delete(k);
  else ymap.set(k, v);
}

/**
 * Apply a change set as one transaction and log it.
 * change = {
 *   create: [{ ref?, ...fields }]   // `ref` lets later entries point at this object
 *   update: [{ id, patch }]
 *   delete: [id]
 * }
 * Connector `from`/`to` (and `parent`) may name a `ref` from `create`.
 * Returns { actionId, created: {ref -> id}, createdIds }.
 */
export function applyTrackedChange(doc, change, meta = {}, { origin = 'server-action' } = {}) {
  const actionId = meta.id || newId('act');
  const objects = getObjectsMap(doc);
  const refs = {};
  const record = {
    id: actionId,
    kind: meta.kind || 'edit',
    label: meta.label || meta.kind || 'Edit',
    by: meta.by || null,
    byName: meta.byName || null,
    at: Date.now(),
    created: [],
    deleted: [],
    updated: [],
    reverted: false,
  };
  doc.transact(() => {
    for (const c of change.create || []) {
      const id = c.id || newId();
      if (c.ref) refs[c.ref] = id;
    }
    const resolve = (v) => (typeof v === 'string' && refs[v] ? refs[v] : v);
    for (const c of change.create || []) {
      const { ref, id: _id, ...fields } = c;
      const id = ref ? refs[ref] : _id || newId();
      for (const k of ['from', 'to', 'parent']) if (fields[k]) fields[k] = resolve(fields[k]);
      fields.aiAction = actionId;
      createObject(doc, fields, { id, origin });
      record.created.push(id);
    }
    for (const u of change.update || []) {
      const ymap = objects.get(u.id);
      if (!ymap) continue;
      const fields = {};
      for (const [k, v0] of Object.entries(u.patch || {})) {
        if (k === 'id') continue;
        const v = ['from', 'to', 'parent'].includes(k) ? resolve(v0) : v0;
        const before = readField(ymap, k);
        if (same(before, v)) continue;
        fields[k] = { before: before ?? null, after: v ?? null };
        writeRaw(ymap, k, v);
      }
      if (Object.keys(fields).length) record.updated.push({ id: u.id, fields });
    }
    for (const id of change.delete || []) {
      const ymap = objects.get(id);
      if (!ymap) continue;
      record.deleted.push({ id, data: objectToJSON(ymap) });
      objects.delete(id);
    }
    getActionsMap(doc).set(actionId, record);
  }, origin);
  return { actionId, created: refs, createdIds: record.created };
}

/** Undo a logged action as a normal CRDT edit. Returns a report of what was restored/skipped. */
export function revertAction(doc, actionId, { origin = 'server-action', by = null } = {}) {
  const actions = getActionsMap(doc);
  const rec = actions.get(actionId);
  if (!rec) return { ok: false, error: 'not_found' };
  if (rec.reverted) return { ok: false, error: 'already_reverted' };
  const objects = getObjectsMap(doc);
  const report = { ok: true, removed: 0, restored: 0, fieldsRestored: 0, fieldsKept: 0 };
  doc.transact(() => {
    for (const id of rec.created) {
      if (objects.has(id)) {
        objects.delete(id);
        report.removed++;
      }
    }
    for (const d of rec.deleted) {
      if (!objects.has(d.id)) {
        createObject(doc, d.data, { id: d.id, origin, sanitize: false });
        report.restored++;
      }
    }
    for (const u of rec.updated) {
      const ymap = objects.get(u.id);
      if (!ymap) continue;
      for (const [k, { before, after }] of Object.entries(u.fields)) {
        if (same(readField(ymap, k), after)) {
          writeRaw(ymap, k, before);
          report.fieldsRestored++;
        } else {
          report.fieldsKept++; // someone edited it after the action: keep their change
        }
      }
    }
    actions.set(actionId, { ...rec, reverted: true, revertedBy: by, revertedAt: Date.now() });
  }, origin);
  return report;
}

/** Re-apply a reverted action (redo). Implemented by replaying its record forward. */
export function reapplyAction(doc, actionId, { origin = 'server-action' } = {}) {
  const actions = getActionsMap(doc);
  const rec = actions.get(actionId);
  if (!rec || !rec.reverted) return { ok: false };
  const objects = getObjectsMap(doc);
  doc.transact(() => {
    for (const d of rec.deleted) if (objects.has(d.id)) objects.delete(d.id);
    for (const u of rec.updated) {
      const ymap = objects.get(u.id);
      if (!ymap) continue;
      for (const [k, { before, after }] of Object.entries(u.fields)) {
        if (same(readField(ymap, k), before)) writeRaw(ymap, k, after);
      }
    }
    actions.set(actionId, { ...rec, reverted: false });
  }, origin);
  return { ok: true, note: 'created objects are not recreated on redo' };
}

/**
 * Compute the change set that turns the live doc into `targetDoc` (a historical
 * version). Restoring is therefore a forward edit: nothing is rewound, every
 * client merges it like any other change, and it is logged so it can be undone.
 */
export function diffToTarget(liveDoc, targetDoc) {
  const live = getObjectsMap(liveDoc);
  const target = getObjectsMap(targetDoc);
  const change = { create: [], update: [], delete: [] };
  live.forEach((_m, id) => {
    if (!target.has(id)) change.delete.push(id);
  });
  target.forEach((tm, id) => {
    const t = objectToJSON(tm);
    const lm = live.get(id);
    if (!lm) {
      change.create.push({ id, ...t });
      return;
    }
    const l = objectToJSON(lm);
    const patch = {};
    for (const k of new Set([...Object.keys(t), ...Object.keys(l)])) {
      if (k === 'aiAction') continue;
      if (!same(l[k], t[k])) patch[k] = t[k] === undefined ? null : t[k];
    }
    if (Object.keys(patch).length) change.update.push({ id, patch });
  });
  return change;
}

export function listActions(doc) {
  const out = [];
  getActionsMap(doc).forEach((v) => out.push(v));
  return out.sort((a, b) => b.at - a.at);
}

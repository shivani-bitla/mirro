// The board document model.
//
//   doc.getMap('objects')  : objectId -> Y.Map of fields
//                            (each field is its own CRDT register, `text` is a Y.Text)
//   doc.getMap('actions')  : actionId -> plain JSON record of a server-side edit
//                            (AI results, version restores) with its inverse, so it can be undone
//
// Keeping one Y.Map per object (instead of one JSON blob) is what lets two people
// edit different fields of the same object at once without either edit being lost:
// conflicts are resolved per field, and text merges character by character.
import * as Y from 'yjs';
import { NOTE, ZONE, SHAPE_STROKE, LINE_STROKE } from './palette.js';

export const OBJECT_TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'];

export const DEFAULTS = {
  sticky: { w: 200, h: 200, fill: NOTE.yellow },
  rect: { w: 220, h: 120, fill: '#ffffff', stroke: SHAPE_STROKE },
  ellipse: { w: 180, h: 120, fill: '#ffffff', stroke: SHAPE_STROKE },
  text: { w: 260, h: 60, fill: 'transparent' },
  connector: { w: 0, h: 0, stroke: LINE_STROKE },
  frame: { w: 800, h: 600, fill: ZONE.white },
};

const RESERVED = new Set(['id']);
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;

let counter = 0;
export function newId(prefix = 'o') {
  counter = (counter + 1) % 1e6;
  const rnd = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rnd}`;
}

export function getObjectsMap(doc) {
  return doc.getMap('objects');
}

function isPlainValue(v) {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v) ||
    (Array.isArray(v) && v.every((x) => ['string', 'number'].includes(typeof x)));
}

/** Validate and normalise a field patch coming from an untrusted client. */
export function sanitizeFields(fields, { creating = false } = {}) {
  const out = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    if (RESERVED.has(k) || !KEY_RE.test(k)) continue;
    if (!isPlainValue(v)) continue;
    if (['x', 'y', 'w', 'h', 'z', 'fontSize', 'rotation'].includes(k)) {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      out[k] = n;
    } else if (k === 'text') {
      out.text = String(v ?? '').slice(0, 20000);
    } else if (k === 'type') {
      if (OBJECT_TYPES.includes(v)) out.type = v;
    } else {
      out[k] = typeof v === 'string' ? v.slice(0, 2000) : v;
    }
  }
  if (creating) {
    if (!out.type) out.type = 'sticky';
    const d = DEFAULTS[out.type];
    for (const [k, v] of Object.entries(d)) if (out[k] === undefined) out[k] = v;
    if (out.x === undefined) out.x = 0;
    if (out.y === undefined) out.y = 0;
    if (out.text === undefined) out.text = '';
  }
  return out;
}

/** Replace the contents of a Y.Text with `next` using a minimal single-range diff,
 *  so concurrent typing elsewhere in the same text survives. */
export function setYText(ytext, next) {
  const prev = ytext.toString();
  if (prev === next) return;
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev[start] === next[start]) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--;
    endNext--;
  }
  if (endPrev > start) ytext.delete(start, endPrev - start);
  if (endNext > start) ytext.insert(start, next.slice(start, endNext));
}

export function objectToJSON(ymap) {
  const o = {};
  ymap.forEach((v, k) => {
    o[k] = v instanceof Y.Text ? v.toString() : v;
  });
  return o;
}

export function listObjects(doc) {
  const out = [];
  getObjectsMap(doc).forEach((ymap, id) => {
    const o = objectToJSON(ymap);
    o.id = id;
    out.push(o);
  });
  return out;
}

export function getObject(doc, id) {
  const m = getObjectsMap(doc).get(id);
  if (!m) return null;
  const o = objectToJSON(m);
  o.id = id;
  return o;
}

function writeField(ymap, k, v) {
  if (k === 'text') {
    let t = ymap.get('text');
    if (!(t instanceof Y.Text)) {
      t = new Y.Text();
      ymap.set('text', t);
    }
    setYText(t, String(v ?? ''));
  } else if (v === undefined) {
    ymap.delete(k);
  } else if (ymap.get(k) !== v) {
    ymap.set(k, v);
  }
}

let topZ = 0;
/** On top of everything older. Always above the last one, so that things made in the same
 *  millisecond (a paste, a template, two spoken notes) keep their order. */
function nextZ() {
  topZ = Math.max(Date.now() + Math.random(), topZ + 0.001);
  return topZ;
}

/** Insert an object. Must be called inside or outside a transaction; it opens its own. */
export function createObject(doc, fields, { id = newId(), origin = null, sanitize = true } = {}) {
  const f = sanitize ? sanitizeFields(fields, { creating: true }) : { ...fields };
  doc.transact(() => {
    const ymap = new Y.Map();
    getObjectsMap(doc).set(id, ymap);
    if (f.z === undefined) f.z = nextZ();
    for (const [k, v] of Object.entries(f)) writeField(ymap, k, v);
  }, origin);
  return id;
}

export function updateObject(doc, id, patch, { origin = null, sanitize = true } = {}) {
  const ymap = getObjectsMap(doc).get(id);
  if (!ymap) return false;
  const p = sanitize ? sanitizeFields(patch) : patch;
  doc.transact(() => {
    for (const [k, v] of Object.entries(p)) writeField(ymap, k, v);
  }, origin);
  return true;
}

/** Delete objects and any connector attached to them. Returns the ids removed. */
export function deleteObjects(doc, ids, { origin = null } = {}) {
  const objects = getObjectsMap(doc);
  const removed = [];
  const set = new Set(ids);
  doc.transact(() => {
    objects.forEach((m, oid) => {
      if (m.get('type') === 'connector' && (set.has(m.get('from')) || set.has(m.get('to')))) set.add(oid);
    });
    for (const oid of set) {
      if (objects.has(oid)) {
        objects.delete(oid);
        removed.push(oid);
      }
    }
  }, origin);
  return removed;
}

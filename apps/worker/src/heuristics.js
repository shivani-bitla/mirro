// Deterministic fallbacks used when no ANTHROPIC_API_KEY is configured (and in tests),
// so every AI feature still works end to end.
const STOP = new Set(('a an the and or but of to in on for with at by from is are was were be been it this that these those we our you your i me my ' +
  'they them their he she his her not no yes do does did have has had will would should could can may might just very really more most less ' +
  'so too than then there here what when where who why how all any some each into about over under again also as if its it\'s im dont lets get got ' +
  'make made need needs use using used one two new like want').split(/\s+/));

const tokens = (s) => (s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
const stem = (w) => w.replace(/(ing|ed|es|s)$/, '');

export function clusterNotes(notes) {
  const k = Math.max(2, Math.min(6, Math.round(Math.sqrt(notes.length / 1.5))));
  const docs = notes.map((n) => [...new Set(tokens(n.text).map(stem))]);
  const df = new Map();
  docs.forEach((d) => d.forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
  // candidate theme words: appear in >1 note, but not in nearly all of them
  const cands = [...df.entries()].filter(([, c]) => c > 1 && c < notes.length * 0.8).sort((a, b) => b[1] - a[1]);
  const themes = [];
  const assigned = new Set();
  for (const [w] of cands) {
    if (themes.length >= k) break;
    const members = notes.map((n, i) => (docs[i].includes(w) && !assigned.has(n.id) ? n.id : null)).filter(Boolean);
    if (members.length < 2) continue;
    members.forEach((m) => assigned.add(m));
    themes.push({ label: w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1), noteIds: members });
  }
  const rest = notes.filter((n) => !assigned.has(n.id)).map((n) => n.id);
  if (rest.length) themes.push({ label: themes.length ? 'Other' : 'Ideas', noteIds: rest });
  return themes;
}

const TEMPLATES = {
  'url shortener': {
    nodes: [['client', 'Client / Browser', 'client'], ['lb', 'Load Balancer', 'gateway'], ['api', 'Shortener API', 'service'],
      ['idgen', 'ID Generator (base62)', 'service'], ['cache', 'Redis Cache', 'cache'], ['db', 'URL Store (KV / SQL)', 'database'],
      ['queue', 'Click Events Queue', 'queue'], ['analytics', 'Analytics Service', 'service']],
    edges: [['client', 'lb', 'HTTPS'], ['lb', 'api', ''], ['api', 'idgen', 'new code'], ['api', 'cache', 'lookup'], ['api', 'db', 'read/write'],
      ['api', 'queue', 'click'], ['queue', 'analytics', '']],
  },
  chat: {
    nodes: [['client', 'Mobile / Web Client', 'client'], ['gw', 'WebSocket Gateway', 'gateway'], ['chat', 'Chat Service', 'service'],
      ['presence', 'Presence Service', 'service'], ['bus', 'Message Bus', 'queue'], ['db', 'Message Store', 'database'], ['push', 'Push Notifications', 'external']],
    edges: [['client', 'gw', 'ws'], ['gw', 'chat', ''], ['gw', 'presence', ''], ['chat', 'bus', 'publish'], ['bus', 'db', 'persist'], ['bus', 'push', 'offline users']],
  },
};

export function diagramFromText(prompt) {
  const p = prompt.toLowerCase();
  // explicit "A -> B -> C" chains
  if (/->|→/.test(prompt)) {
    const ids = new Map();
    const nodes = [], edges = [];
    const node = (label) => {
      const key = label.trim().toLowerCase();
      if (!ids.has(key)) { ids.set(key, `n${ids.size}`); nodes.push({ id: ids.get(key), label: label.trim(), kind: guessKind(label) }); }
      return ids.get(key);
    };
    for (const line of prompt.split(/[\n;]/)) {
      const parts = line.split(/->|→/).map((s) => s.trim()).filter(Boolean);
      for (let i = 0; i + 1 < parts.length; i++) edges.push({ from: node(parts[i]), to: node(parts[i + 1]), label: '' });
    }
    return { title: 'Diagram', nodes, edges };
  }
  for (const [key, t] of Object.entries(TEMPLATES)) {
    if (key.split(' ').every((w) => p.includes(w))) return expand(t, titleFrom(prompt));
  }
  const subject = titleFrom(prompt);
  return expand({
    nodes: [['client', 'Client', 'client'], ['gw', 'API Gateway', 'gateway'], ['svc', `${subject} Service`, 'service'],
      ['cache', 'Cache', 'cache'], ['db', 'Primary Database', 'database'], ['queue', 'Job Queue', 'queue'], ['worker', 'Background Worker', 'service']],
    edges: [['client', 'gw', 'HTTPS'], ['gw', 'svc', ''], ['svc', 'cache', 'read'], ['svc', 'db', 'read/write'], ['svc', 'queue', 'enqueue'], ['queue', 'worker', '']],
  }, subject);
}

function titleFrom(prompt) {
  const m = prompt.match(/(?:architecture|diagram|design)\s+(?:of|for)\s+(?:an?\s+|the\s+)?(.+)/i);
  const s = (m ? m[1] : prompt).replace(/[.?!]+$/, '').trim();
  return s.charAt(0).toUpperCase() + s.slice(1, 60);
}

function guessKind(label) {
  const l = label.toLowerCase();
  if (/db|database|postgres|mysql|store|table/.test(l)) return 'database';
  if (/cache|redis|memcache/.test(l)) return 'cache';
  if (/queue|kafka|bus|stream|sqs/.test(l)) return 'queue';
  if (/client|browser|user|mobile|app$/.test(l)) return 'client';
  if (/gateway|balancer|proxy|cdn/.test(l)) return 'gateway';
  if (/s3|bucket|blob|storage/.test(l)) return 'storage';
  return 'service';
}

const expand = (t, title) => ({
  title: `Architecture: ${title}`,
  nodes: t.nodes.map(([id, label, kind]) => ({ id, label, kind })),
  edges: t.edges.map(([from, to, label]) => ({ from, to, label })),
});

const ACTION_RE = /^(todo|action|fix|add|create|write|update|follow up|schedule|investigate|review|set up|setup|plan|remove|document|automate|improve)\b|\b(should|need to|we must|let's|action item)\b/i;

export function summarize(objects) {
  const notes = objects.filter((o) => ['sticky', 'text', 'rect', 'ellipse'].includes(o.type) && (o.text || '').trim());
  const frames = objects.filter((o) => o.type === 'frame' && o.text);
  const themes = notes.length >= 4 ? clusterNotes(notes).map((t) => t.label).slice(0, 6) : [];
  const actionItems = notes.filter((n) => ACTION_RE.test(n.text.trim())).slice(0, 9).map((n) => ({ text: n.text.trim().slice(0, 120) }));
  const counts = objects.reduce((m, o) => ((m[o.type] = (m[o.type] || 0) + 1), m), {});
  const parts = Object.entries(counts).map(([t, c]) => `${c} ${t === 'sticky' ? (c > 1 ? 'sticky notes' : 'sticky note') : t + (c > 1 ? 's' : '')}`);
  const summary = `The board has ${parts.join(', ') || 'no objects'}.` +
    (frames.length ? ` Sections: ${frames.map((f) => f.text).slice(0, 8).join(', ')}.` : '') +
    (notes.length ? ` Most discussed: ${themes.slice(0, 4).join(', ') || 'various topics'}.` : '');
  return { summary, themes, actionItems };
}

export function critique(objects) {
  const shapes = objects.filter((o) => ['rect', 'ellipse'].includes(o.type));
  const conns = objects.filter((o) => o.type === 'connector');
  const out = [];
  const linked = new Set(conns.flatMap((c) => [c.from, c.to]));
  const dbs = shapes.filter((s) => /db|database|store|sql/i.test(s.text || ''));
  if (dbs.length === 1) out.push({ objectId: dbs[0].id, comment: 'Single database is a single point of failure. Consider replicas and a failover plan.' });
  for (const s of shapes) if (!linked.has(s.id)) out.push({ objectId: s.id, comment: 'This component is not connected to anything. Is it used?' });
  if (!shapes.some((s) => /cache|redis/i.test(s.text || '')) && shapes.length) out.push({ objectId: shapes[0].id, comment: 'No cache in the design: hot reads will all hit the primary store.' });
  if (!shapes.some((s) => /queue|kafka|bus/i.test(s.text || '')) && shapes.length > 2) out.push({ objectId: shapes[0].id, comment: 'Everything is synchronous. Consider a queue for slow or bursty work.' });
  return out.slice(0, 8);
}

import React, { useEffect, useState, useCallback } from 'react';
import { Bookmark, Clock, RotateCcw } from 'lucide-react';
import { api } from '../api.js';
import { Time, plural } from './kit.jsx';
import { askConfirm, askText } from './overlays.jsx';

const KIND_ICON = { manual: Bookmark, 'pre-restore': RotateCcw };

export default function HistoryPanel({ boardId, role }) {
  const [versions, setVersions] = useState([]);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const canEdit = role === 'editor' || role === 'owner';
  const load = useCallback(() => api(`/boards/${boardId}/versions`).then((r) => setVersions(r.versions)), [boardId]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    const label = await askText({ title: 'Save this version', label: 'Version name', value: `Version ${new Date().toLocaleString()}`, action: 'Save version' });
    if (!label) return;
    await api(`/boards/${boardId}/versions`, { method: 'POST', body: { label } });
    load();
  };
  const restore = async (v) => {
    if (!(await askConfirm({ title: `Restore “${v.label}”?`, body: 'The board changes for everyone on it. The current state is saved first as “Before restore”, so you can go back.', action: 'Restore' }))) return;
    setBusy(v.id);
    try {
      const r = await api(`/boards/${boardId}/versions/${v.id}/restore`, { method: 'POST' });
      setMsg(`Restored: ${r.changes.create} re-added, ${r.changes.update} changed, ${r.changes.delete} removed.`);
      load();
    } catch (e) { setMsg(e.message); }
    setBusy(null);
  };

  return (
    <div className="panel">
      <p className="muted">Mirro saves a version every few minutes while people edit. Save your own before a big change.</p>
      {canEdit && <button onClick={save}><Bookmark size={16} />Save this version</button>}
      {msg && <div className="note">{msg}</div>}
      {versions.length > 0 && (
        <ol className="timeline">
          {versions.map((v) => {
            const Icon = KIND_ICON[v.kind] || Clock;
            return (
              <li key={v.id}>
                <span className="timeline-icon"><Icon size={15} /></span>
                <div className="who"><b>{v.label}</b><span className="muted small"><Time at={v.created_at} /> · {plural(v.object_count, 'object')}{v.created_by_name ? ` · ${v.created_by_name}` : ''}</span></div>
                {canEdit && <button disabled={busy === v.id} onClick={() => restore(v)}>{busy === v.id ? 'Restoring…' : 'Restore'}</button>}
              </li>
            );
          })}
        </ol>
      )}
      {!versions.length && <div className="panel-empty"><b>No versions yet</b><span className="muted">Keep editing and the first one appears by itself.</span></div>}
    </div>
  );
}

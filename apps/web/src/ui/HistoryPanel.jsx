import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../api.js';

export default function HistoryPanel({ boardId, role }) {
  const [versions, setVersions] = useState([]);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const canEdit = role === 'editor' || role === 'owner';
  const load = useCallback(() => api(`/boards/${boardId}/versions`).then((r) => setVersions(r.versions)), [boardId]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    const label = prompt('Name this version', `Version ${new Date().toLocaleString()}`);
    if (!label) return;
    await api(`/boards/${boardId}/versions`, { method: 'POST', body: { label } });
    load();
  };
  const restore = async (v) => {
    if (!confirm(`Restore "${v.label}"? Everyone will see the board change. You can undo it from the AI panel or by restoring "Before restore".`)) return;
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
      <div className="row">
        <span className="muted small">Autosaves every few minutes of activity, plus named versions.</span>
        <div className="spacer" />
        {canEdit && <button onClick={save}>Save version</button>}
      </div>
      {msg && <div className="note small">{msg}</div>}
      {versions.map((v) => (
        <div key={v.id} className="version">
          <div><b>{v.label}</b> <span className="muted small">{v.kind}</span></div>
          <div className="muted small">{new Date(v.created_at).toLocaleString()} · {v.object_count} objects{v.created_by_name ? ` · ${v.created_by_name}` : ''}</div>
          {canEdit && <button className="small" disabled={busy === v.id} onClick={() => restore(v)}>{busy === v.id ? 'Restoring…' : 'Restore'}</button>}
        </div>
      ))}
      {!versions.length && <div className="muted small">No versions yet. Save one, or keep editing and an autosave appears.</div>}
    </div>
  );
}

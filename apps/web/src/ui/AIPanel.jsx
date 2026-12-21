import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../api.js';

export default function AIPanel({ boardId, role, store, ctlRef, selection }) {
  const [jobs, setJobs] = useState([]);
  const [prompt, setPrompt] = useState('Draw the architecture of a URL shortener');
  const [err, setErr] = useState(null);
  const [, setTick] = useState(0);
  const canEdit = role === 'editor' || role === 'owner';
  const actions = store.listActions().slice(0, 15);

  const load = useCallback(() => api(`/boards/${boardId}/ai/jobs`).then((r) => setJobs(r.jobs)).catch(() => {}), [boardId]);
  useEffect(() => {
    load();
    const running = jobs.some((j) => j.status === 'queued' || j.status === 'running');
    const t = setInterval(load, running ? 700 : 4000);
    return () => clearInterval(t);
  }, [load, jobs]);
  useEffect(() => store.on((t) => t === 'actions' && setTick((x) => x + 1)), [store]);

  const run = async (kind, body = {}) => {
    setErr(null);
    try {
      const c = ctlRef.current?.viewCenter() || { x: 0, y: 0 };
      await api(`/boards/${boardId}/ai/${kind}`, { method: 'POST', body: { x: Math.round(c.x - 400), y: Math.round(c.y - 250), ...body } });
      load();
    } catch (e) { setErr(e.message); }
  };

  const stickies = selection.map((id) => store.get(id)).filter((o) => o?.type === 'sticky');
  const allStickies = store.list().filter((o) => o.type === 'sticky').length;

  return (
    <div className="panel">
      <p className="muted small">The facilitator runs in the background. Its results land on the board as a normal edit that everyone sees, and anyone with edit rights can undo them (you can also press Ctrl+Z).</p>
      <section className="ai-card">
        <b>Cluster sticky notes into themes</b>
        <div className="muted small">{stickies.length ? `${stickies.length} selected sticky notes` : `No selection: all ${allStickies} sticky notes`}</div>
        <button className="primary" disabled={!canEdit} onClick={() => run('cluster', { object_ids: stickies.map((s) => s.id), x: undefined, y: undefined })}>Cluster</button>
      </section>
      <section className="ai-card">
        <b>Text to diagram</b>
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} />
        <button className="primary" disabled={!canEdit || !prompt.trim()} onClick={() => run('diagram', { prompt })}>Draw diagram</button>
      </section>
      <section className="ai-card">
        <b>Summarise the board</b>
        <div className="muted small">Writes a summary and action items next to your board.</div>
        <button className="primary" disabled={!canEdit} onClick={() => run('summary', { x: undefined, y: undefined })}>Summarise</button>
      </section>
      <section className="ai-card">
        <b>Critique my system design</b>
        <div className="muted small">Leaves review comments on your components.</div>
        <button disabled={role === 'viewer'} onClick={() => run('critique')}>Critique</button>
      </section>
      {err && <div className="error small">{err}</div>}
      {!canEdit && <div className="muted small">You need editor access to run the facilitator.</div>}

      <h4>Jobs</h4>
      {jobs.slice(0, 8).map((j) => (
        <div key={j.id} className="job">
          <div className="row small"><b>{j.kind}</b><span className="muted">{j.user_name}</span><div className="spacer" /><span className={`jstatus ${j.status}`}>{j.status}</span></div>
          {(j.status === 'running' || j.status === 'queued') && <div className="progress"><div style={{ width: `${j.progress}%` }} /></div>}
          <div className="muted small">{j.status === 'failed' ? j.error : j.message}{j.result?.engine ? ` · ${j.result.engine}` : ''}</div>
          {j.kind === 'summary' && j.result?.summary && <div className="small summary">{j.result.summary}</div>}
          {j.result?.frameId && <button className="link small" onClick={() => ctlRef.current?.focusObject(j.result.frameId)}>Show on board</button>}
        </div>
      ))}

      <h4>AI edits and restores on this board</h4>
      {!actions.length && <div className="muted small">None yet.</div>}
      {actions.map((a) => (
        <div key={a.id} className={`job ${a.reverted ? 'reverted' : ''}`}>
          <div className="small"><b>{a.label}</b></div>
          <div className="muted small">{a.byName || 'someone'} · {new Date(a.at).toLocaleTimeString()} · {a.created.length} added, {a.updated.length} changed{a.deleted.length ? `, ${a.deleted.length} removed` : ''}</div>
          {a.reverted ? <div className="muted small">Undone</div> : canEdit && (
            <button className="small" onClick={() => {
              const r = store.revertServerAction(a.id);
              if (r?.fieldsKept) alert(`Undone. ${r.fieldsKept} field(s) that people edited afterwards were kept.`);
            }}>Undo for everyone</button>
          )}
        </div>
      ))}
    </div>
  );
}

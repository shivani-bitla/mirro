import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Group, ListChecks, SearchCheck, Undo2, Workflow } from 'lucide-react';
import { api } from '../api.js';
import { Time, plural } from './kit.jsx';
import { MicButton } from './Mic.jsx';
import { toast } from './overlays.jsx';
import { endVoice } from './voice.js';

const KIND = { cluster: 'Grouped notes', diagram: 'Drew a diagram', summary: 'Summarised the board', critique: 'Reviewed the design' };
const EXAMPLE = 'Draw the architecture of a URL shortener';
const JOB_STATUS = { queued: 'Waiting', running: 'Working', done: 'Done', failed: 'Failed' };

export default function AIPanel({ boardId, role, store, ctlRef, selection }) {
  const [jobs, setJobs] = useState([]);
  const [prompt, setPrompt] = useState(EXAMPLE);
  const promptBox = useRef(null);
  const [err, setErr] = useState(null);
  const [, setTick] = useState(0);
  const canEdit = role === 'editor' || role === 'owner';
  const actions = store.listActions().slice(0, 15);

  const load = useCallback(() => api(`/boards/${boardId}/ai/jobs`).then((r) => setJobs(r.jobs)).catch(() => {}), [boardId]);
  const running = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  useEffect(() => { load(); }, [load]);
  // must not depend on `jobs`: every answer is a new list, so it would ask again at once, nonstop
  useEffect(() => {
    const t = setInterval(load, running ? 700 : 4000);
    return () => clearInterval(t);
  }, [load, running]);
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
      <p className="muted">Results land on the board for everyone, and anyone who can edit can undo them.</p>
      {!canEdit && <p className="note">You need edit access to run the facilitator.</p>}
      <div className="ai-actions">
        <section>
          <Group size={20} strokeWidth={1.8} />
          <div className="who"><b>Group by theme</b><span className="muted small">{stickies.length ? `${plural(stickies.length, 'selected note')}` : allStickies ? `All ${plural(allStickies, 'sticky note')}, or select some first.` : 'Add some sticky notes first.'}</span></div>
          <button disabled={!canEdit || !allStickies} onClick={() => run('cluster', { object_ids: stickies.map((s) => s.id), x: undefined, y: undefined })}>Group</button>
        </section>
        <section>
          <ListChecks size={20} strokeWidth={1.8} />
          <div className="who"><b>Summarise</b><span className="muted small">Adds a summary and action items.</span></div>
          <button disabled={!canEdit} onClick={() => run('summary', { x: undefined, y: undefined })}>Summarise</button>
        </section>
        <section>
          <SearchCheck size={20} strokeWidth={1.8} />
          <div className="who"><b>Review the design</b><span className="muted small">Comments on each component.</span></div>
          <button disabled={role === 'viewer'} onClick={() => run('critique')}>Review</button>
        </section>
        <section className="ai-draw">
          <Workflow size={20} strokeWidth={1.8} />
          <label className="who" htmlFor="ai-prompt"><b>Draw a diagram from text</b></label>
          <div className="mic-box">
            <textarea ref={promptBox} id="ai-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} />
            <MicButton box={promptBox} replace={prompt === EXAMPLE} />
          </div>
          <button className="primary" disabled={!canEdit || !prompt.trim()} onClick={() => { endVoice(promptBox.current); run('diagram', { prompt }); }}>Draw diagram</button>
        </section>
      </div>
      {err && <div className="error">{err}</div>}

      {jobs.length > 0 && <h3>Recent runs</h3>}
      {jobs.slice(0, 8).map((j) => (
        <div key={j.id} className="entry">
          <div className="entry-head"><b>{KIND[j.kind] || j.kind}</b><span className={`jstatus ${j.status}`}>{JOB_STATUS[j.status] || j.status}</span></div>
          {(j.status === 'running' || j.status === 'queued') && <div className="progress"><div style={{ width: `${j.progress}%` }} /></div>}
          <div className="muted small">{j.user_name} · <Time at={j.created_at} />{j.result?.engine ? ` · ${j.result.engine === 'heuristic' ? 'built-in rules' : j.result.engine}` : ''}</div>
          {j.status !== 'done' && <div className="small">{j.status === 'failed' ? j.error : j.message}</div>}
          {j.kind === 'summary' && j.result?.summary && <p className="summary">{j.result.summary}</p>}
          {j.result?.frameId && <button className="link" onClick={() => ctlRef.current?.focusObject(j.result.frameId)}>Show on board</button>}
        </div>
      ))}

      {actions.length > 0 && <h3>AI edits and restores</h3>}
      {actions.map((a) => (
        <div key={a.id} className={`entry ${a.reverted ? 'reverted' : ''}`}>
          <div className="entry-head"><b>{a.label}</b>
            {a.reverted ? <span className="muted small">Undone</span> : canEdit && (
              <button className="link" title="Undo for everyone on the board" onClick={() => {
                const r = store.revertServerAction(a.id);
                if (r?.fieldsKept) toast(`Undone. Kept ${plural(r.fieldsKept, 'change')} that people made afterwards.`);
              }}><Undo2 size={14} />Undo</button>
            )}
          </div>
          <div className="muted small">{a.byName || 'Someone'} · <Time at={a.at} /> · {a.created.length} added, {a.updated.length} changed{a.deleted.length ? `, ${a.deleted.length} removed` : ''}</div>
        </div>
      ))}
    </div>
  );
}

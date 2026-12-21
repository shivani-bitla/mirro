import React, { useEffect, useRef, useState, useCallback } from 'react';
import { api, auth } from '../api.js';
import { BoardStore } from '../board/store.js';
import { CanvasController, STICKY_COLORS } from '../board/controller.js';
import { exportPNG, exportSVG, exportPDF } from '../board/export.js';
import { TEMPLATES } from '../board/templates.js';
import Notifications from './Notifications.jsx';
import CommentsPanel from './CommentsPanel.jsx';
import AIPanel from './AIPanel.jsx';
import HistoryPanel from './HistoryPanel.jsx';
import ShareDialog from './ShareDialog.jsx';
import { useVoiceStickies } from './voice.js';

const TOOLS = [
  ['select', '↖', 'Select (V)'], ['hand', '✋', 'Pan (H or hold Space)'], ['sticky', '🗒', 'Sticky note (S)'],
  ['rect', '▭', 'Rectangle (R)'], ['ellipse', '◯', 'Ellipse (O)'], ['text', 'T', 'Text (T)'],
  ['connector', '↗', 'Connector (C): drag from one shape to another'], ['frame', '⬚', 'Frame (F)'],
];

export default function Board({ boardId, user, onLogout }) {
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);
  const [store, setStore] = useState(null);
  const ctlRef = useRef(null);
  const canvasRef = useRef(null);
  const hostRef = useRef(null);
  const [ui, setUi] = useState({ selection: [], tool: 'select', zoom: 1 });
  const [status, setStatus] = useState('connecting');
  const [peers, setPeers] = useState([]);
  const [panel, setPanel] = useState('comments');
  const [menu, setMenu] = useState(null);
  const [share, setShare] = useState(false);
  const [, setTick] = useState(0);
  const [hud, setHud] = useState(null);

  useEffect(() => {
    api(`/boards/${boardId}`).then(setMeta).catch((e) => setError(e.message));
  }, [boardId]);

  useEffect(() => {
    if (!meta) return;
    const s = new BoardStore({ boardId, token: auth.token, user, role: meta.role });
    setStore(s);
    const off = s.on((type) => {
      if (type === 'status') setStatus(s.synced && s.status === 'connected' ? 'live' : s.status);
      if (type === 'undo' || type === 'actions' || type === 'objects') setTick((t) => t + 1);
      if (type === 'permissions-changed') api(`/boards/${boardId}`).then(setMeta).catch((e) => setError(e.message));
    });
    const onAw = () => setPeers(s.peers());
    s.awareness.on('change', onAw);
    return () => { off(); s.awareness.off('change', onAw); s.destroy(); setStore(null); };
  }, [meta?.role, boardId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!store) return;
    const ctl = new CanvasController({ canvas: canvasRef.current, host: hostRef.current, store, onChange: setUi });
    ctlRef.current = ctl;
    window.mirro = { store, ctl }; // handy for debugging and automated tests
    const focus = location.hash.match(/focus=([^&]+)/);
    if (focus) store.on((t) => t === 'load' && setTimeout(() => ctl.focusObject(focus[1]), 50));
    const t = setInterval(() => setHud({ ...ctl.stats, count: store.cache.size }), 1000);
    return () => { clearInterval(t); ctl.destroy(); ctlRef.current = null; };
  }, [store]);

  const voice = useVoiceStickies(store, ctlRef);

  const ctl = ctlRef.current;
  const ro = !store || store.readOnly;
  const sel = ui.selection.map((id) => store?.get(id)).filter(Boolean);

  const addTemplate = (key) => {
    setMenu(null);
    const c = ctl.viewCenter();
    const ids = store.insert(TEMPLATES[key].build(Math.round(c.x - 700), Math.round(c.y - 300)));
    ctl.select(ids);
    ctl.zoomToFit(ids.map((id) => store.get(id)).filter(Boolean));
  };

  const doExport = async (fmt) => {
    setMenu(null);
    const objs = sel.length ? sel : store.list();
    const get = (id) => store.get(id);
    const name = (meta.board.title || 'board').replace(/[^\w-]+/g, '_');
    if (fmt === 'png') await exportPNG(objs, get, name);
    if (fmt === 'svg') exportSVG(objs, get, name);
    if (fmt === 'pdf') await exportPDF(objs, get, name);
  };

  const stress = () => {
    setMenu(null);
    if (!confirm('Add 2,000 sticky notes and shapes to this board? (performance demo)')) return;
    const c = ctl.viewCenter();
    const items = [];
    for (let i = 0; i < 2000; i++) {
      const col = i % 50, row = Math.floor(i / 50);
      const type = i % 10 === 0 ? 'rect' : i % 10 === 5 ? 'ellipse' : 'sticky';
      items.push({ type, x: Math.round(c.x + col * 230), y: Math.round(c.y + row * 230), w: 200, h: type === 'sticky' ? 200 : 120, text: `Note ${i + 1}`, fill: type === 'sticky' ? STICKY_COLORS[i % STICKY_COLORS.length] : '#ffffff' });
    }
    store.insert(items);
    ctl.zoomToFit();
  };

  const rename = async () => {
    if (ro) return;
    const title = prompt('Rename board', meta.board.title);
    if (!title) return;
    await api(`/boards/${boardId}`, { method: 'PATCH', body: { title } });
    setMeta({ ...meta, board: { ...meta.board, title } });
  };

  const setColor = (fill) => {
    ctl.lastStickyColor = fill;
    store.updateMany(sel.filter((o) => o.type !== 'connector').map((o) => [o.id, { fill }]));
  };

  const bringFront = (front) => {
    const zs = store.list().map((o) => o.z || 0);
    const z = front ? Math.max(...zs) + 1 : Math.min(...zs) - 1;
    store.updateMany(sel.map((o, i) => [o.id, { z: z + (front ? i : -i) }]));
  };

  const onFocusObject = useCallback((id) => ctlRef.current?.focusObject(id), []);
  const onCounts = useCallback((m) => ctlRef.current?.setCommentCounts(m), []);

  if (error) return <div className="center"><div className="error">{error}</div><a href="#/">Back to boards</a></div>;
  if (!meta) return <div className="center muted">Opening board…</div>;

  return (
    <div className="board">
      <header className="topbar">
        <a className="logo" href="#/">Mirro</a>
        <button className="title-btn" onClick={rename} title={ro ? '' : 'Rename'}>{meta.board.title}</button>
        <span className={`status ${status}`} title="Connection">{status === 'live' ? '● Live' : status === 'offline' ? '● Offline: edits saved locally' : '● Connecting…'}</span>
        <span className="role-pill">{meta.role}</span>
        <div className="spacer" />
        <div className="avatars">
          {peers.slice(0, 8).map((p) => (
            <span key={p.clientId} className="avatar" style={{ background: p.user.color }} title={p.user.name}
              onClick={() => p.cursor && ctl && (ctl.cam.x = p.cursor.x - ctl.w / 2 / ctl.cam.zoom, ctl.cam.y = p.cursor.y - ctl.h / 2 / ctl.cam.zoom, ctl.camChanged())}>
              {p.user.name.slice(0, 1).toUpperCase()}
            </span>
          ))}
          {peers.length > 8 && <span className="avatar more">+{peers.length - 8}</span>}
        </div>
        <div className="menu-wrap">
          <button onClick={() => setMenu(menu === 'insert' ? null : 'insert')}>Templates</button>
          {menu === 'insert' && (
            <div className="popover">
              {Object.entries(TEMPLATES).map(([k, t]) => <button key={k} disabled={ro} onClick={() => addTemplate(k)}>{t.name}</button>)}
              <hr />
              <button disabled={ro} onClick={stress}>Perf demo: add 2,000 objects</button>
            </div>
          )}
        </div>
        <div className="menu-wrap">
          <button onClick={() => setMenu(menu === 'export' ? null : 'export')}>Export</button>
          {menu === 'export' && (
            <div className="popover">
              <div className="muted small">{sel.length ? `${sel.length} selected objects` : 'Whole board'}</div>
              <button onClick={() => doExport('png')}>PNG image</button>
              <button onClick={() => doExport('svg')}>SVG vector</button>
              <button onClick={() => doExport('pdf')}>PDF document</button>
            </div>
          )}
        </div>
        {meta.role === 'owner' && <button className="primary" onClick={() => setShare(true)}>Share</button>}
        <Notifications />
        <a className="muted small" href="#/account" title="Account and linked sign-ins">{user.name}</a>
        <button onClick={onLogout} title={user.email}>Sign out</button>
      </header>

      <div className="board-body">
        <div className="toolbar">
          {TOOLS.map(([t, icon, label]) => (
            <button key={t} className={`tool ${ui.tool === t ? 'active' : ''}`} title={label}
              disabled={ro && !['select', 'hand'].includes(t)} onClick={() => ctl?.setTool(t)}>{icon}</button>
          ))}
          <div className="sep" />
          <button className="tool" title="Undo (Ctrl+Z)" disabled={ro || !store?.canUndo()} onClick={() => store.undo()}>↶</button>
          <button className="tool" title="Redo (Ctrl+Shift+Z)" disabled={ro || !store?.canRedo()} onClick={() => store.redo()}>↷</button>
          <div className="sep" />
          <button className={`tool ${voice.listening ? 'active rec' : ''}`} title={voice.supported ? 'Voice to sticky notes' : 'Voice input is not supported in this browser'}
            disabled={ro || !voice.supported} onClick={voice.toggle}>🎤</button>
        </div>

        <div className="canvas-host" ref={hostRef}>
          <canvas ref={canvasRef} tabIndex={0} />
          {voice.listening && <div className="voice-banner">Listening… each sentence becomes a sticky note. {voice.interim && <i>“{voice.interim}”</i>}</div>}
          {sel.length > 0 && !ro && (
            <div className="selbar">
              {STICKY_COLORS.map((c) => <button key={c} className="swatch" style={{ background: c }} onClick={() => setColor(c)} />)}
              <button className="swatch" style={{ background: '#fff' }} onClick={() => setColor('#ffffff')} />
              <button onClick={() => bringFront(true)} title="Bring to front">⤒</button>
              <button onClick={() => bringFront(false)} title="Send to back">⤓</button>
              <button onClick={() => { store.remove(ui.selection); ctl.select([]); }} title="Delete">🗑</button>
              <span className="muted small">{sel.length} selected</span>
            </div>
          )}
          <div className="zoombar">
            <button onClick={() => ctl.setZoom(ctl.cam.zoom / 1.25)}>−</button>
            <span>{Math.round(ui.zoom * 100)}%</span>
            <button onClick={() => ctl.setZoom(ctl.cam.zoom * 1.25)}>+</button>
            <button onClick={() => ctl.zoomToFit()} title="Fit (Shift+1)">Fit</button>
            {hud && <span className="muted small hud">{hud.count} objects · {hud.drawn} drawn · {hud.frameMs.toFixed(1)} ms/frame</span>}
          </div>
          {store && store.cache.size === 0 && !ro && <div className="empty-hint">Double-click to add a sticky note, or pick a template.</div>}
        </div>

        <aside className="sidepanel">
          <div className="tabs">
            {[['comments', 'Comments'], ['ai', 'AI facilitator'], ['history', 'History']].map(([k, l]) => (
              <button key={k} className={panel === k ? 'active' : ''} onClick={() => setPanel(k)}>{l}</button>
            ))}
          </div>
          {store && panel === 'comments' && <CommentsPanel boardId={boardId} role={meta.role} me={user} selection={ui.selection} store={store} onFocus={onFocusObject} onCounts={onCounts} />}
          {store && panel === 'ai' && <AIPanel boardId={boardId} role={meta.role} store={store} ctlRef={ctlRef} selection={ui.selection} />}
          {store && panel === 'history' && <HistoryPanel boardId={boardId} role={meta.role} />}
        </aside>
      </div>
      {share && <ShareDialog boardId={boardId} onClose={() => setShare(false)} />}
    </div>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import {
  BringToFront, ChevronDown, Circle, Download, Frame, Hand, History, LayoutTemplate, Maximize, MessageCirclePlus, MessageSquare, Mic, Minus,
  MousePointer2, MoveUpRight, Plus, Redo2, SendToBack, Share2, Square, StickyNote, Trash2, Type, Undo2, WandSparkles, X,
} from 'lucide-react';
import { api, auth } from '../api.js';
import { BoardStore } from '../board/store.js';
import { reloadWhenStale } from '../version.js';
import { CanvasController, STICKY_COLORS } from '../board/controller.js';
import { exportPNG, exportSVG, exportPDF } from '../board/export.js';
import { TEMPLATES } from '../board/templates.js';
import Notifications from './Notifications.jsx';
import BoardComments from './BoardComments.jsx';
import CommentsPanel from './CommentsPanel.jsx';
import AIPanel from './AIPanel.jsx';
import HistoryPanel from './HistoryPanel.jsx';
import ShareDialog from './ShareDialog.jsx';
import { LinkAccess, LinkEnded } from './ShareLink.jsx';
import AccountMenu from './AccountMenu.jsx';
import TextBar from './TextBar.jsx';
import { Avatar, Menu, plural, roleLabel } from './kit.jsx';
import { Mark } from './icons.jsx';
import { askConfirm, askText } from './overlays.jsx';
import { EditorMic, VoiceBar, useBoardVoice } from './Mic.jsx';
import { useComments } from './useComments.js';
import { VOICE_KEY, endVoice, voiceSupported } from './voice.js';
import { pinPoint } from '../board/pins.js';

const TOOLS = [
  ['select', MousePointer2, 'Select', 'V'], ['hand', Hand, 'Pan', 'H'], null,
  ['sticky', StickyNote, 'Sticky note', 'S'], ['text', Type, 'Text', 'T'], ['rect', Square, 'Rectangle', 'R'],
  ['ellipse', Circle, 'Ellipse', 'O'], ['connector', MoveUpRight, 'Connector: drag from shape to shape', 'C'], ['frame', Frame, 'Frame', 'F'], null,
  ['comment', MessageCirclePlus, 'Comment', 'M'],
];
const PANELS = [['comments', 'Comments', MessageSquare], ['ai', 'AI facilitator', WandSparkles], ['history', 'History', History]];
const STATUS = { live: 'Live', offline: 'Offline, edits are saved here', connecting: 'Connecting…' };
const COLOR_NAMES = ['Yellow', 'Orange', 'Pink', 'Purple', 'Blue', 'Cyan', 'Green', 'Grey'];
const SMALL_SCREEN = '(max-width: 900px)';
const noFocus = (e) => e.preventDefault(); // clicking a tool keeps the keyboard on the canvas

export default function Board({ boardId, user, onLogout }) {
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);
  const [store, setStore] = useState(null);
  const ctlRef = useRef(null);
  const canvasRef = useRef(null);
  const hostRef = useRef(null);
  const [ui, setUi] = useState({ selection: [], tool: 'select', zoom: 1, editor: null, micSpot: null });
  const [status, setStatus] = useState('connecting');
  const [peers, setPeers] = useState([]);
  const [panel, setPanel] = useState(() => (matchMedia(SMALL_SCREEN).matches ? null : 'comments'));
  const [share, setShare] = useState(false);
  const [, setTick] = useState(0);
  const [hud, setHud] = useState(null);
  const comments = useComments(boardId, store, user);
  const [comment, setComment] = useState(null); // the open comment box, see BoardComments
  const [drafts] = useState(() => new Map());
  const [justJoined] = useState(() => location.hash.endsWith('?joined')); // through a share link

  // declared before the store's effect, so that the last spoken words are saved before the store closes
  useEffect(() => () => endVoice('board'), [meta?.role, boardId]);

  useEffect(() => {
    api(`/boards/${boardId}`).then(setMeta).catch(setError);
    if (justJoined) history.replaceState(null, '', `#/b/${boardId}`);
  }, [boardId, justJoined]);

  useEffect(() => {
    if (!meta || error) return; // once the board can't be opened, stop connecting to it
    const s = new BoardStore({ boardId, token: auth.token, user, role: meta.role });
    setStore(s);
    const off = s.on((type) => {
      if (type === 'status') setStatus(s.synced && s.status === 'connected' ? 'live' : s.status);
      if (type === 'undo' || type === 'actions' || type === 'objects') setTick((t) => t + 1);
      if (type === 'permissions-changed') api(`/boards/${boardId}`).then(setMeta).catch(setError);
    });
    const onAw = () => setPeers(s.peers());
    s.awareness.on('change', onAw);
    const stopWatching = reloadWhenStale(() => s.synced && s.status === 'connected');
    return () => { stopWatching(); off(); s.awareness.off('change', onAw); s.destroy(); setStore(null); };
  }, [meta?.role, boardId, error]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Open the comment box at a place, for a new comment. */
  const startComment = (at) => {
    ctlRef.current.select([]);
    setComment(at);
  };
  /** Go to a conversation on the board. False if it has no spot there. */
  const showThread = (thread) => {
    const at = pinPoint(thread, (id) => store.get(id));
    if (!at) return false;
    if (matchMedia(SMALL_SCREEN).matches) setPanel(null); // it covers the board
    ctlRef.current.select([]);
    ctlRef.current.showPoint(at);
    setComment({ id: thread.id });
    return true;
  };
  // a click next to the box closes it, unless something is written in it; Escape always does
  const leaveComment = (escape) => comment && (escape || !drafts.has(comment.id || 'new')) && setComment(null);
  const act = useRef(null);
  act.current = { startComment, showThread, leaveComment, find: comments.find };

  useEffect(() => {
    if (!store) return;
    const ctl = new CanvasController({
      canvas: canvasRef.current, host: hostRef.current, store, onChange: setUi,
      onComment: (at) => act.current.startComment(at), onAway: (escape) => act.current.leaveComment(escape),
    });
    ctlRef.current = ctl;
    setTick((t) => t + 1); // draw what needs the controller
    window.mirro = { store, ctl }; // handy for debugging and automated tests
    // links from notifications: ?comment=<id>&focus=<object id>
    const followLink = async () => {
      if (!location.hash.startsWith(`#/b/${boardId}?`)) return; // no parameters, or on the way to another board
      const params = new URLSearchParams(location.hash.split('?')[1]);
      const id = params.get('focus');
      if (!id && !params.get('comment')) return;
      if (id && !store.get(id) && !store.synced) return; // not loaded yet: runs again after the sync
      // drop the parameters, so that clicking the same notification again changes the address
      history.replaceState(null, '', `#/b/${boardId}`);
      const thread = params.get('comment') && await act.current.find(params.get('comment'));
      if (ctlRef.current !== ctl || (thread && act.current.showThread(thread))) return;
      if (id && store.get(id)) ctl.focusObject(id);
      else ctl.select([]);
      setPanel('comments');
    };
    const offLink = store.on((t) => (t === 'load' || t === 'status') && followLink());
    window.addEventListener('hashchange', followLink);
    followLink();
    const t = setInterval(() => setHud({ ...ctl.stats, count: store.cache.size }), 1000);
    return () => { clearInterval(t); offLink(); window.removeEventListener('hashchange', followLink); ctl.destroy(); ctlRef.current = null; };
  }, [store]);

  const voice = useBoardVoice(store, ctlRef, ui);

  const ctl = ctlRef.current;
  const ro = !store || store.readOnly;
  const sel = ui.selection.map((id) => store?.get(id)).filter(Boolean);
  const fillable = sel.filter((o) => o.type !== 'connector' && o.type !== 'text');
  const styled = ctl?.textSelection() || [];

  const addTemplate = (key) => {
    const c = ctl.viewCenter();
    const ids = store.insert(TEMPLATES[key].build(Math.round(c.x - 700), Math.round(c.y - 300)));
    ctl.select(ids);
    ctl.zoomToFit(ids.map((id) => store.get(id)).filter(Boolean));
  };

  const doExport = async (fmt) => {
    const objs = sel.length ? sel : store.list();
    const get = (id) => store.get(id);
    const name = (meta.board.title || 'board').replace(/[^\w-]+/g, '_');
    if (fmt === 'png') await exportPNG(objs, get, name);
    if (fmt === 'svg') exportSVG(objs, get, name);
    if (fmt === 'pdf') await exportPDF(objs, get, name);
  };

  const stress = async () => {
    if (!(await askConfirm({ title: 'Add 2,000 objects?', body: 'This fills the board with notes and shapes to show how it performs. You can undo it.', action: 'Add objects' }))) return;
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
    const title = await askText({ title: 'Rename board', label: 'Board name', value: meta.board.title, action: 'Rename' });
    if (!title) return;
    await api(`/boards/${boardId}`, { method: 'PATCH', body: { title } });
    setMeta({ ...meta, board: { ...meta.board, title } });
  };

  const addComment = () => {
    if (matchMedia(SMALL_SCREEN).matches) setPanel(null); // it covers the board
    ctl.setTool('comment');
    ctl.canvas.focus(); // Enter comments in the middle of the screen, Escape cancels
  };

  const setColor = (fill) => {
    ctl.lastStickyColor = fill;
    store.updateMany(fillable.map((o) => [o.id, { fill }]));
  };

  const bringFront = (front) => {
    const zs = store.list().map((o) => o.z || 0);
    const z = front ? Math.max(...zs) + 1 : Math.min(...zs) - 1;
    store.updateMany(sel.map((o, i) => [o.id, { z: z + (front ? i : -i) }]));
  };

  if (error?.link) return <LinkEnded link={error.link} user={user} joined />;
  if (error) return <div className="center"><h1>This board can't be opened</h1><p className="muted">{error.message}{error.status === 404 && `. You're signed in as ${user.name}; if it belongs to another account, sign in with that one.`}</p><a className="button" href="#/">Back to all boards</a></div>;
  if (!meta) return <div className="center muted">Opening board…</div>;

  const goToPeer = (p) => {
    if (!p.cursor || !ctl) return;
    ctl.cam.x = p.cursor.x - ctl.w / 2 / ctl.cam.zoom;
    ctl.cam.y = p.cursor.y - ctl.h / 2 / ctl.cam.zoom;
    ctl.camChanged();
  };
  const fill = fillable.length && fillable.every((o) => o.fill === fillable[0].fill) ? fillable[0].fill : null;
  const isEmpty = !voice.adding && store && store.synced && store.cache.size === 0 && !ro;

  return (
    <div className="board">
      <header className="topbar">
        <a className="home-link" href="#/" aria-label="All boards" title="All boards"><Mark size={26} /></a>
        <button className="title-btn" onClick={rename} title={ro ? undefined : 'Rename'}>{meta.board.title}</button>
        <span className={`status ${status}`}>{STATUS[status] || STATUS.connecting}</span>
        {meta.by_link
          ? <LinkAccess role={meta.role} access={meta.by_link} user={user} startOpen={justJoined} />
          : ro && store && <span className="pill">{roleLabel(meta.role)}</span>}
        <div className="spacer" />
        {peers.length > 0 && (
          <div className="avatars" aria-label={`${plural(peers.length, 'other person').replace('persons', 'people')} on this board`}>
            {peers.slice(0, 6).map((p) => (
              <button key={p.clientId} className="avatar-btn" title={`Go to ${p.user.name}`} onClick={() => goToPeer(p)}><Avatar name={p.user.name} color={p.user.color} size={30} title={undefined} /></button>
            ))}
            {peers.length > 6 && <span className="avatar more">+{peers.length - 6}</span>}
          </div>
        )}
        {!ro && (
          <Menu trigger={(p) => <button {...p} aria-label="Templates"><LayoutTemplate size={16} /><span className="wide-only">Templates</span><ChevronDown size={14} /></button>}>
            {(close) => (
              <>
                {Object.entries(TEMPLATES).map(([k, t]) => <button key={k} className="item" onClick={() => { close(); addTemplate(k); }}>{t.name}</button>)}
                <hr />
                <button className="item" onClick={() => { close(); stress(); }}>Performance demo: 2,000 objects</button>
              </>
            )}
          </Menu>
        )}
        <Menu trigger={(p) => <button {...p} aria-label="Export"><Download size={16} /><span className="wide-only">Export</span><ChevronDown size={14} /></button>}>
          {(close) => (
            <>
              <div className="menu-label">{sel.length ? `${sel.length} selected` : 'Whole board'}</div>
              {[['png', 'PNG image'], ['svg', 'SVG drawing'], ['pdf', 'PDF document']].map(([f, l]) => <button key={f} className="item" onClick={() => { close(); doExport(f); }}>{l}</button>)}
            </>
          )}
        </Menu>
        {meta.role === 'owner' && <button className="primary" onClick={() => setShare(true)}><Share2 size={16} />Share</button>}
        <Notifications />
        <AccountMenu user={user} onLogout={onLogout} />
      </header>

      <div className="board-body">
        <div className="canvas-host" ref={hostRef}>
          <canvas ref={canvasRef} tabIndex={0} aria-label="Board canvas" />

          <div className="toolbar floating" role="toolbar" aria-label="Tools" aria-orientation="vertical" onMouseDown={noFocus}>
            {TOOLS.map((tool, i) => {
              if (!tool) return <div className="sep" key={i} />;
              const [t, Icon, label, key] = tool;
              return (
                <button key={t} className="tool" aria-pressed={ui.tool === t} aria-label={label} data-tip={label} data-key={key}
                  disabled={t === 'comment' ? !store?.canComment : ro && !['select', 'hand'].includes(t)} onClick={() => ctl?.setTool(t)}><Icon size={19} strokeWidth={1.8} /></button>
              );
            })}
            <button className={`tool ${voice.on ? 'rec' : ''}`} aria-pressed={voice.on} aria-label={voice.label} data-tip={voice.label} data-key={VOICE_KEY}
              disabled={ro || !voiceSupported} onClick={voice.press}><Mic size={19} strokeWidth={1.8} /></button>
            <div className="sep" />
            <button className="tool" aria-label="Undo" data-tip="Undo" data-key="Ctrl Z" disabled={ro || !store?.canUndo()} onClick={() => store.undo()}><Undo2 size={19} strokeWidth={1.8} /></button>
            <button className="tool" aria-label="Redo" data-tip="Redo" data-key="Ctrl Shift Z" disabled={ro || !store?.canRedo()} onClick={() => store.redo()}><Redo2 size={19} strokeWidth={1.8} /></button>
          </div>

          {voice.adding && <VoiceBar kind={voice.kind} make={voice.make} />}
          {ui.editor && voiceSupported && !styled.length && <EditorMic editor={ui.editor} spot={ui.micSpot} />}

          {ui.tool === 'comment' && (
            <div className="comment-hint" onMouseDown={noFocus}>Click where your comment goes<button onClick={() => ctl.setTool('select')}>Cancel</button></div>
          )}

          {(sel.length === 1 ? store.canComment : sel.length > 0 && !ro) && (
            <div className="selbar floating" role="toolbar" aria-label="Selection" onMouseDown={noFocus}>
              {!ro && fillable.length > 0 && [...STICKY_COLORS, '#ffffff'].map((c, i) => (
                <button key={c} className="swatch" style={{ background: c }} aria-label={COLOR_NAMES[i] || 'White'} title={COLOR_NAMES[i] || 'White'} aria-pressed={fill === c} onClick={() => setColor(c)} />
              ))}
              {!ro && fillable.length > 0 && <div className="sep" />}
              {!ro && <>
                <button className="tool" onClick={() => bringFront(true)} aria-label="Bring to front" title="Bring to front"><BringToFront size={18} strokeWidth={1.8} /></button>
                <button className="tool" onClick={() => bringFront(false)} aria-label="Send to back" title="Send to back"><SendToBack size={18} strokeWidth={1.8} /></button>
                <button className="tool" onClick={() => { store.remove(ui.selection); ctl.select([]); }} aria-label="Delete" title="Delete (Del)"><Trash2 size={18} strokeWidth={1.8} /></button>
              </>}
              {sel.length > 1 ? <span className="muted small count-label">{sel.length} selected</span> : (
                <>
                  {!ro && <div className="sep" />}
                  <button className="tool comment-btn" aria-label="Comment" title="Comment" onClick={() => startComment({ object_id: sel[0].id })}><MessageCirclePlus size={18} strokeWidth={1.8} /><span className="wide-only">Comment</span></button>
                </>
              )}
            </div>
          )}

          {styled.length > 0 && <TextBar ctl={ctl} objects={styled}>
              {voiceSupported && sel.length === 1 && (
                <button className={`tool ${voice.on ? 'rec' : ''}`} aria-label="Voice typing" aria-pressed={voice.on} title={`${voice.label} (${VOICE_KEY})`} onClick={voice.press}><Mic size={17} strokeWidth={2} /></button>
              )}
            </TextBar>}

          <div className="zoombar floating" onMouseDown={noFocus}>
            <button className="tool" aria-label="Zoom out" title="Zoom out" onClick={() => ctl.setZoom(ctl.cam.zoom / 1.25)}><Minus size={16} /></button>
            <button className="zoom-level" title="Reset to 100%" onClick={() => ctl.setZoom(1)}>{Math.round(ui.zoom * 100)}%</button>
            <button className="tool" aria-label="Zoom in" title="Zoom in" onClick={() => ctl.setZoom(ctl.cam.zoom * 1.25)}><Plus size={16} /></button>
            <button className="tool" aria-label="Fit board to screen" title="Fit board to screen (Shift 1)" onClick={() => ctl.zoomToFit()}><Maximize size={16} /></button>
            {hud && <span className="muted small hud" title={`${hud.drawn} on screen, drawn in ${hud.frameMs.toFixed(1)} ms per frame`}>{plural(hud.count, 'object')} · {hud.frameMs.toFixed(1)} ms</span>}
          </div>

          {ctl && store && <BoardComments ctl={ctl} store={store} me={user} comments={comments} open={comment} setOpen={setComment} drafts={drafts} />}

          {isEmpty && ui.tool !== 'comment' && !comment && (
            <>
              <div className="empty-hint"><b>Double-click anywhere to add a sticky note</b><span>or press S, then click where you want it</span></div>
              <div className="starters" onMouseDown={noFocus}>
                <span className="muted">Start from a template</span>
                {Object.entries(TEMPLATES).map(([k, t]) => <button key={k} onClick={() => addTemplate(k)}>{t.name}</button>)}
              </div>
            </>
          )}

          {!panel && (
            <div className="panel-rail floating">
              {PANELS.map(([k, l, Icon]) => <button key={k} className="tool" aria-label={l} data-tip={l} onClick={() => setPanel(k)}><Icon size={19} strokeWidth={1.8} /></button>)}
            </div>
          )}
        </div>

        <aside className="sidepanel" hidden={!panel}>
          <div className="tabs" role="tablist">
            {PANELS.map(([k, l]) => <button key={k} role="tab" aria-selected={panel === k} onClick={() => setPanel(k)}>{l}</button>)}
            <div className="spacer" />
            <button className="icon-btn" aria-label="Close panel" title="Close panel" onClick={() => setPanel(null)}><X size={18} /></button>
          </div>
          {store && panel === 'comments' && <CommentsPanel store={store} me={user} comments={comments} openId={comment?.id} onOpen={showThread} onAdd={addComment} drafts={drafts} />}
          {store && panel === 'ai' && <AIPanel boardId={boardId} role={meta.role} store={store} ctlRef={ctlRef} selection={ui.selection} />}
          {store && panel === 'history' && <HistoryPanel boardId={boardId} role={meta.role} />}
        </aside>
      </div>
      {share && <ShareDialog boardId={boardId} me={user} onClose={() => setShare(false)} />}
    </div>
  );
}

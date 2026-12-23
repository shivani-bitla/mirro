// A small live picture of a board for the boards page. It loads the objects only
// once the card scrolls into view and draws them with the same renderer as the canvas.
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { drawScene, fontReady } from '../board/render.js';
import { boundsOf } from '../board/geometry.js';

const cache = new Map(); // `${id}@${updated_at}` -> objects

export default function BoardThumb({ board }) {
  const ref = useRef(null);
  const [state, setState] = useState('loading');

  useEffect(() => {
    let alive = true;
    const canvas = ref.current;
    const key = `${board.id}@${board.updated_at}`;
    const load = async () => {
      try {
        if (!cache.has(key)) cache.set(key, (await api(`/boards/${board.id}/objects`)).objects);
        const objects = cache.get(key);
        await fontReady(objects);
        if (!alive) return;
        if (!objects.length) return setState('empty');
        draw(canvas, objects);
        setState('ready');
      } catch { if (alive) setState('empty'); }
    };
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); load(); }
    }, { rootMargin: '200px' });
    io.observe(canvas);
    return () => { alive = false; io.disconnect(); };
  }, [board.id, board.updated_at]);

  return (
    <div className="thumb" data-state={state}>
      <canvas ref={ref} aria-hidden="true" />
      {state === 'empty' && <span className="muted small">Empty board</span>}
    </div>
  );
}

function draw(canvas, objects) {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const get = (id) => byId.get(id);
  const b = boundsOf(objects, get);
  if (!b) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight, pad = 16;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const zoom = Math.min(0.6, (w - pad * 2) / Math.max(1, b.w), (h - pad * 2) / Math.max(1, b.h));
  const view = { x: b.x + b.w / 2 - w / 2 / zoom, y: b.y + b.h / 2 - h / 2 / zoom, w: w / zoom, h: h / zoom };
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, -view.x * zoom * dpr, -view.y * zoom * dpr);
  const back = (o) => (o.type === 'frame' ? 0 : 1); // frames go behind their contents, as on the canvas
  const sorted = [...objects].sort((p, q) => back(p) - back(q) || (p.z || 0) - (q.z || 0));
  drawScene(ctx, sorted, { view, zoom, get });
}

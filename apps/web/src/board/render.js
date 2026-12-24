// Canvas 2D renderer. Draws only what intersects the viewport, caches wrapped
// text per object, and drops detail when zoomed far out, which keeps panning
// smooth on 2,000+ object boards.
import { ACCENT, INK, LINE_STROKE, NOTE, SHAPE_STROKE, ZONE } from '@mirro/shared';
import { connectorPoints, intersects, rectOf } from './geometry.js';
import { DEFAULT_SIZE, TEXT_PAD, textStyle } from './textStyle.js';

// The font ships with the app, so text wraps at the same words on every computer.
const FONT_NAME = '"Geist Variable"';
const FONT = `${FONT_NAME}, system-ui, "Segoe UI", Roboto, sans-serif`;
const textCache = new Map(); // key -> { lines, size }
const measureCtx = document.createElement('canvas').getContext('2d');
const LINE = 1.25; // line height, as a share of the font size

/** Resolves once the basic Latin font files these objects need are ready to draw with (or have failed to load). */
export const fontReady = (objects) => Promise.all([`16px ${FONT_NAME}`, objects.some((o) => o.italic) && `italic 16px ${FONT_NAME}`]
  .filter(Boolean).map((f) => document.fonts.load(f))).catch(() => {});

/** Calls back whenever a font file finishes loading, after dropping text measured without it. */
export function onFontsLoaded(cb) {
  const h = () => { textCache.clear(); cb(); };
  document.fonts.addEventListener('loadingdone', h);
  return () => document.fonts.removeEventListener('loadingdone', h);
}

const fontOf = ({ bold, italic }, size) => `${italic ? 'italic ' : ''}${bold ? 700 : 400} ${size}px ${FONT}`;

function wrap(text, maxW, font) {
  measureCtx.font = font;
  const lines = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (measureCtx.measureText(test).width > maxW && line.trim()) {
        lines.push(line.trimEnd());
        line = w.trimStart();
        // hard-break very long words
        while (measureCtx.measureText(line).width > maxW && line.length > 1) {
          let i = line.length - 1;
          while (i > 1 && measureCtx.measureText(line.slice(0, i)).width > maxW) i--;
          lines.push(line.slice(0, i));
          line = line.slice(i);
        }
      } else line = test;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** The text as it is drawn. Capitals are only a style: the object keeps the text as it was typed. */
const shownText = (o, { caps }) => (caps ? (o.text || '').toUpperCase() : o.text || '');

function longestWord(text, font) {
  measureCtx.font = font;
  return Math.max(...text.split(/\s+/).map((word) => measureCtx.measureText(word).width));
}

/** Wrap text into the box, shrinking the font for notes and shapes until it fits. */
export function layoutText(o) {
  const style = textStyle(o);
  const text = shownText(o, style);
  const key = `${o.type}|${o.w}|${o.h}|${fontOf(style, style.size)}|${text}`;
  let hit = textCache.get(o.id);
  if (hit && hit.key === key) return hit;
  const pad = TEXT_PAD[o.type];
  const maxW = Math.max(10, o.w - pad * 2);
  let { size } = style;
  let lines = wrap(text, maxW, fontOf(style, size));
  if (o.type !== 'text') {
    // text made larger than usual also shrinks rather than cut a word in two
    const cutsWord = () => size > DEFAULT_SIZE[o.type] && longestWord(text, fontOf(style, size)) > maxW;
    while (size > 9 && (lines.length * size * LINE > o.h - pad * 2 || cutsWord())) {
      size -= 1;
      lines = wrap(text, maxW, fontOf(style, size));
    }
  }
  hit = { key, lines, size };
  textCache.set(o.id, hit);
  return hit;
}

/** The box a text object needs at its current style: every line inside it, and no word cut in two unless it is very long. */
export function textBox(o) {
  const style = textStyle(o);
  const font = fontOf(style, style.size);
  const text = shownText(o, style);
  const pad = TEXT_PAD.text * 2;
  const w = Math.max(o.w, Math.min(1200, Math.ceil(longestWord(text, font)) + pad));
  return { w, h: Math.ceil(wrap(text, w - pad, font).length * style.size * LINE + pad) };
}

/** How tall a text object has to be to show all of its text. */
export const textHeight = (o) => {
  const { lines, size } = layoutText(o);
  return Math.ceil(lines.length * size * LINE + TEXT_PAD.text * 2);
};

export const frameTitle = (o) => Math.max(16, Math.min(28, o.w / 20)); // px

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
}

/** Where a line of text starts, ends or is centred, depending on its alignment. */
export function textX(o, align) {
  const pad = TEXT_PAD[o.type];
  return align === 'left' ? o.x + pad : align === 'right' ? o.x + o.w - pad : o.x + o.w / 2;
}

function drawText(ctx, o) {
  if (!o.text) return;
  const { lines, size } = layoutText(o);
  const style = textStyle(o);
  ctx.fillStyle = style.color;
  ctx.font = fontOf(style, size);
  ctx.textBaseline = 'top';
  ctx.textAlign = style.align;
  const lh = size * LINE;
  // half of the spare line height goes above the letters, as in the editor, so big text doesn't jump when you stop typing
  let y = (o.type === 'text' ? o.y + TEXT_PAD.text : o.y + (o.h - lines.length * lh) / 2) + (lh - size) / 2;
  const x = textX(o, style.align);
  ctx.save();
  ctx.beginPath();
  ctx.rect(o.x, o.y, o.w, o.h);
  if (o.type !== 'text') ctx.clip();
  for (const l of lines) {
    ctx.fillText(l, x, y);
    if (style.underline) {
      const w = ctx.measureText(l).width;
      ctx.fillRect(style.align === 'left' ? x : style.align === 'right' ? x - w : x - w / 2, y + size * 0.9, w, Math.max(1, size / 16));
    }
    y += lh;
  }
  ctx.restore();
}

function greek(ctx, o) {
  // far zoomed out: draw text as grey bars instead of glyphs
  if (!o.text) return;
  ctx.fillStyle = 'rgba(21,23,28,0.2)';
  const n = Math.min(4, Math.ceil(o.text.length / 20));
  for (let i = 0; i < n; i++) ctx.fillRect(o.x + o.w * 0.15, o.y + o.h * (0.3 + i * 0.12), o.w * (i === n - 1 ? 0.4 : 0.7), o.h * 0.05);
}

export function drawObject(ctx, o, { zoom, get, editingId }) {
  const detail = zoom > 0.22;
  switch (o.type) {
    case 'frame': {
      ctx.fillStyle = o.fill || ZONE.white;
      roundRect(ctx, o.x, o.y, o.w, o.h, 12);
      ctx.fill();
      ctx.strokeStyle = 'rgba(21,23,28,0.14)';
      ctx.lineWidth = 1 / zoom;
      ctx.stroke();
      if (o.text && editingId !== o.id) {
        ctx.fillStyle = INK;
        const size = frameTitle(o);
        ctx.font = `600 ${size}px ${FONT}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(o.text.split('\n')[0].slice(0, 80), o.x + 20, o.y + 18, o.w - 40);
      }
      break;
    }
    case 'sticky': {
      if (detail) {
        // three faint layers read as a soft shadow and cost far less than shadowBlur
        ctx.fillStyle = 'rgba(21,23,28,0.045)';
        for (const d of [1, 3, 6]) {
          roundRect(ctx, o.x + d / 2 - 1, o.y + d, o.w - d + 2, o.h, 4);
          ctx.fill();
        }
        ctx.fillStyle = o.fill || NOTE.yellow;
        roundRect(ctx, o.x, o.y, o.w, o.h, 3);
        ctx.fill();
      } else {
        ctx.fillStyle = o.fill || NOTE.yellow;
        ctx.fillRect(o.x, o.y, o.w, o.h);
      }
      if (editingId !== o.id) detail ? drawText(ctx, o) : greek(ctx, o);
      break;
    }
    case 'rect':
    case 'ellipse': {
      ctx.fillStyle = o.fill || '#fff';
      ctx.strokeStyle = o.stroke || SHAPE_STROKE;
      ctx.lineWidth = Math.max(1.5, 1 / zoom);
      if (o.type === 'rect') roundRect(ctx, o.x, o.y, o.w, o.h, 10);
      else {
        ctx.beginPath();
        ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, Math.abs(o.w / 2), Math.abs(o.h / 2), 0, 0, Math.PI * 2);
      }
      if (o.fill !== 'transparent') ctx.fill();
      ctx.stroke();
      if (editingId !== o.id) detail ? drawText(ctx, o) : greek(ctx, o);
      break;
    }
    case 'text': {
      if (editingId !== o.id) detail ? drawText(ctx, o) : greek(ctx, o);
      break;
    }
    case 'connector': {
      const p = connectorPoints(o, get);
      if (!p) break;
      ctx.strokeStyle = o.stroke || LINE_STROKE;
      ctx.fillStyle = o.stroke || LINE_STROKE;
      ctx.lineWidth = Math.max(2, 1.2 / zoom);
      ctx.beginPath();
      ctx.moveTo(p.a.x, p.a.y);
      ctx.lineTo(p.b.x, p.b.y);
      ctx.stroke();
      const ang = Math.atan2(p.b.y - p.a.y, p.b.x - p.a.x);
      const s = Math.max(12, 8 / zoom);
      ctx.beginPath();
      ctx.moveTo(p.b.x, p.b.y);
      ctx.lineTo(p.b.x - s * Math.cos(ang - 0.4), p.b.y - s * Math.sin(ang - 0.4));
      ctx.lineTo(p.b.x - s * Math.cos(ang + 0.4), p.b.y - s * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fill();
      if (o.text && detail) {
        const mx = (p.a.x + p.b.x) / 2, my = (p.a.y + p.b.y) / 2;
        ctx.font = `500 14px ${FONT}`;
        const tw = ctx.measureText(o.text).width;
        ctx.fillStyle = '#fff';
        roundRect(ctx, mx - tw / 2 - 8, my - 12, tw + 16, 24, 6);
        ctx.fill();
        ctx.fillStyle = SHAPE_STROKE;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(o.text, mx, my);
      }
      break;
    }
    default:
      ctx.strokeStyle = '#999';
      ctx.strokeRect(o.x, o.y, o.w || 50, o.h || 50);
  }
}

export function connectorBounds(o, get) {
  const p = connectorPoints(o, get);
  if (!p) return null;
  return { x: Math.min(p.a.x, p.b.x), y: Math.min(p.a.y, p.b.y), w: Math.abs(p.a.x - p.b.x) + 1, h: Math.abs(p.a.y - p.b.y) + 1 };
}

/** Draw every visible object. Returns how many were drawn (for the perf HUD). */
export function drawScene(ctx, objects, { view, zoom, get, editingId }) {
  let drawn = 0;
  for (const o of objects) {
    const r = o.type === 'connector' ? connectorBounds(o, get) : rectOf(o);
    if (!r || !intersects(r, view)) continue;
    drawObject(ctx, o, { zoom, get, editingId });
    drawn++;
  }
  return drawn;
}

/** Open comment counts, on the right edge of their object just below the corner's resize handle. */
export function drawCommentCounts(ctx, counts, { view, zoom, get }) {
  const s = 22 / Math.max(zoom, 0.4);
  for (const [id, n] of counts) {
    const o = get(id);
    if (!o || o.type === 'connector' || !intersects(rectOf(o), view)) continue;
    const cx = o.x + o.w, cy = o.y + s * 1.05;
    ctx.fillStyle = ACCENT;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = s * 0.1;
    ctx.beginPath();
    ctx.arc(cx, cy, s / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `600 ${s * 0.55}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(n), cx, cy + 1);
  }
}

export function drawGrid(ctx, view, zoom) {
  if (zoom < 0.3) return;
  const step = zoom > 1.5 ? 25 : 50;
  ctx.fillStyle = 'rgba(21,23,28,0.16)';
  const r = 1.4 / zoom;
  const x0 = Math.floor(view.x / step) * step, y0 = Math.floor(view.y / step) * step;
  for (let x = x0; x < view.x + view.w; x += step) {
    for (let y = y0; y < view.y + view.h; y += step) ctx.fillRect(x - r / 2, y - r / 2, r, r);
  }
}

export { FONT };

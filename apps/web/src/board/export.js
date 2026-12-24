// PNG / SVG / PDF export of the whole board (or the current selection).
import { INK, LINE_STROKE, NOTE, SHAPE_STROKE, ZONE } from '@mirro/shared';
import { drawScene, FONT, frameTitle, layoutText } from './render.js';
import { boundsOf, connectorPoints } from './geometry.js';

function sceneBounds(objs, get) {
  const b = boundsOf(objs, get) || { x: 0, y: 0, w: 100, h: 100 };
  const pad = 40;
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

export function renderToCanvas(objs, get, { maxPixels = 4096 } = {}) {
  const b = sceneBounds(objs, get);
  const scale = Math.min(2, maxPixels / Math.max(b.w, b.h));
  const c = document.createElement('canvas');
  c.width = Math.ceil(b.w * scale);
  c.height = Math.ceil(b.h * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(scale, 0, 0, scale, -b.x * scale, -b.y * scale);
  drawScene(ctx, objs, { view: b, zoom: Math.max(scale, 0.5), get });
  return c;
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function exportPNG(objs, get, name) {
  const c = renderToCanvas(objs, get);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  download(blob, `${name}.png`);
}

export async function exportPDF(objs, get, name) {
  const { jsPDF } = await import('jspdf');
  const c = renderToCanvas(objs, get, { maxPixels: 3000 });
  const landscape = c.width >= c.height;
  const pdf = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight();
  const s = Math.min((pw - 40) / c.width, (ph - 40) / c.height);
  pdf.addImage(c.toDataURL('image/png'), 'PNG', (pw - c.width * s) / 2, (ph - c.height * s) / 2, c.width * s, c.height * s, undefined, 'FAST'); // lossless; without it, a board is 24 MB
  pdf.save(`${name}.pdf`);
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toSVG(objs, get) {
  const b = sceneBounds(objs, get);
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" width="${b.w}" height="${b.h}" font-family="${esc(FONT)}">`,
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${LINE_STROKE}"/></marker></defs>`,
    `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#fff"/>`];
  // same wrapping and font size as on the canvas
  const text = (o, { anchor = 'middle', pad = 12, top = false } = {}) => {
    if (!o.text) return '';
    const { lines, size } = layoutText(o, pad);
    const lh = size * 1.25;
    const x = anchor === 'middle' ? o.x + o.w / 2 : o.x + pad;
    const y0 = top ? o.y + pad + size : o.y + o.h / 2 - ((lines.length - 1) * lh) / 2 + size * 0.35;
    return `<text x="${x}" y="${y0}" font-size="${size}" text-anchor="${anchor}" fill="${esc(o.color || INK)}">${lines.map((l, i) => `<tspan x="${x}" dy="${i ? lh : 0}">${esc(l)}</tspan>`).join('')}</text>`;
  };
  for (const o of objs) {
    if (o.type === 'frame') out.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="12" fill="${esc(o.fill || ZONE.white)}" stroke="#dcdcd8"/>`, o.text ? `<text x="${o.x + 20}" y="${o.y + 18 + frameTitle(o)}" font-size="${frameTitle(o)}" font-weight="600" fill="${INK}">${esc(o.text.split('\n')[0].slice(0, 80))}</text>` : '');
    else if (o.type === 'sticky') out.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="3" fill="${esc(o.fill || NOTE.yellow)}"/>`, text(o, { pad: 14 }));
    else if (o.type === 'rect') out.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="10" fill="${esc(o.fill || '#fff')}" stroke="${esc(o.stroke || SHAPE_STROKE)}" stroke-width="2"/>`, text(o, { pad: 10 }));
    else if (o.type === 'ellipse') out.push(`<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="${esc(o.fill || '#fff')}" stroke="${esc(o.stroke || SHAPE_STROKE)}" stroke-width="2"/>`, text(o, { pad: 18 }));
    else if (o.type === 'text') out.push(text(o, { anchor: 'start', pad: 4, top: true }));
    else if (o.type === 'connector') {
      const p = connectorPoints(o, get);
      if (!p) continue;
      out.push(`<line x1="${p.a.x}" y1="${p.a.y}" x2="${p.b.x}" y2="${p.b.y}" stroke="${esc(o.stroke || LINE_STROKE)}" stroke-width="2" marker-end="url(#arrow)"/>`);
      if (o.text) out.push(`<text x="${(p.a.x + p.b.x) / 2}" y="${(p.a.y + p.b.y) / 2 - 6}" font-size="14" text-anchor="middle" fill="${SHAPE_STROKE}">${esc(o.text)}</text>`);
    }
  }
  out.push('</svg>');
  return out.join('\n');
}

export function exportSVG(objs, get, name) {
  download(new Blob([toSVG(objs, get)], { type: 'image/svg+xml' }), `${name}.svg`);
}

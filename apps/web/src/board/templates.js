import { NOTE, ZONE, ACCENT } from '@mirro/shared';

// Board templates. Each returns objects positioned around (x, y); `ref`
// values let connectors point at objects in the same template.
export const TEMPLATES = {
  retro: {
    name: 'Retrospective',
    build: (x, y) => {
      const cols = [['What went well', ZONE.green, NOTE.green], ['What to improve', ZONE.orange, NOTE.orange], ['Action items', ZONE.blue, NOTE.blue]];
      const items = [{ type: 'text', x, y: y - 90, w: 900, h: 60, text: 'Sprint retrospective', fontSize: 36 }];
      cols.forEach(([title, bg, sticky], i) => {
        const fx = x + i * 540;
        items.push({ type: 'frame', x: fx, y, w: 500, h: 760, text: title, fill: bg, z: -1e12 + i });
        items.push({ type: 'sticky', x: fx + 30, y: y + 80, w: 200, h: 200, fill: sticky, text: i === 2 ? 'Owner: what we will do' : 'Add your note' });
      });
      return items;
    },
  },
  journey: {
    name: 'User journey',
    build: (x, y) => {
      const stages = ['Discover', 'Sign up', 'Onboard', 'Use', 'Share'];
      const rows = [['Actions', NOTE.blue], ['Thoughts', NOTE.yellow], ['Emotions', NOTE.pink], ['Opportunities', NOTE.green]];
      const items = [{ type: 'text', x, y: y - 90, w: 900, h: 60, text: 'User journey map', fontSize: 36 }];
      items.push({ type: 'frame', x, y, w: 200 + stages.length * 260, h: 100 + rows.length * 230, text: 'Persona: ', fill: ZONE.white, z: -1e12 });
      stages.forEach((s, i) => {
        items.push({ type: 'rect', ref: `s${i}`, x: x + 200 + i * 260, y: y + 60, w: 220, h: 60, text: s, fill: ACCENT, color: '#ffffff', stroke: ACCENT });
        if (i) items.push({ type: 'connector', from: `s${i - 1}`, to: `s${i}` });
      });
      rows.forEach(([label, fill], r) => {
        items.push({ type: 'text', x: x + 20, y: y + 160 + r * 230, w: 160, h: 40, text: label, fontSize: 20 });
        stages.forEach((_s, i) => items.push({ type: 'sticky', x: x + 210 + i * 260, y: y + 140 + r * 230, w: 200, h: 200, fill, text: '' }));
      });
      return items;
    },
  },
  design: {
    name: 'System design',
    build: (x, y) => [
      { type: 'frame', x, y, w: 1400, h: 700, text: 'System design: <name>', fill: ZONE.white, z: -1e12 },
      { type: 'text', x: x + 30, y: y + 70, w: 400, h: 160, text: 'Requirements\n- functional:\n- non-functional:\n- scale (QPS, data):', fontSize: 18 },
      { type: 'rect', ref: 'c', x: x + 80, y: y + 320, w: 180, h: 80, text: 'Client', fill: ZONE.blue },
      { type: 'rect', ref: 'a', x: x + 420, y: y + 320, w: 180, h: 80, text: 'API service' },
      { type: 'ellipse', ref: 'd', x: x + 760, y: y + 320, w: 180, h: 100, text: 'Database', fill: ZONE.green },
      { type: 'connector', from: 'c', to: 'a', text: 'HTTPS' },
      { type: 'connector', from: 'a', to: 'd' },
    ],
  },
};

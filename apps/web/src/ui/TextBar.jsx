// The bar with text styles that floats next to the selected text. The controller
// moves it with the canvas (placeTextBar); this file is only what is in it.
import React, { useEffect, useRef } from 'react';
import { Bold, ChevronDown, Italic, TextAlignCenter, TextAlignEnd, TextAlignStart, Underline } from 'lucide-react';
import { TEXT } from '@mirro/shared';
import { layoutText } from '../board/render.js';
import { ALIGNS, NAMED_STYLES, styleName, TEXT_SIZES, textStyle } from '../board/textStyle.js';
import { Menu } from './kit.jsx';

const TOGGLES = [['bold', 'Bold', Bold, 'B'], ['italic', 'Italic', Italic, 'I'], ['underline', 'Underline', Underline, 'U']];
const ALIGN_ICONS = { left: TextAlignStart, center: TextAlignCenter, right: TextAlignEnd };
const ALIGN_LABELS = { left: 'Align left', center: 'Align centre', right: 'Align right' };
const capitalise = (s) => s[0].toUpperCase() + s.slice(1);

/** `objects` are the selected objects with text. Anything passed as children goes last, after a divider. */
export default function TextBar({ ctl, objects, children }) {
  const ref = useRef(null);
  useEffect(() => {
    ctl.setTextBar(ref.current);
    return () => ctl.setTextBar(null);
  }, [ctl]);

  const styles = objects.map((o) => ({ ...textStyle(o), name: styleName(o) }));
  /** The value all of the selected text has, or null if it differs. */
  const shared = (key) => (styles.every((s) => s[key] === styles[0][key]) ? styles[0][key] : null);
  const name = shared('name'), size = shared('size'), align = shared('align'), color = shared('color');
  const AlignIcon = ALIGN_ICONS[align || 'left'];
  const shown = objects.length === 1 && objects[0].text ? layoutText(objects[0]).size : size;

  return (
    <div className="textbar floating" role="toolbar" aria-label="Text styles" ref={ref} onMouseDown={(e) => e.preventDefault()}>
      <Menu className="left styles" trigger={(p) => (
        <button {...p} className="tool style-btn" aria-label={`Text style, ${name ?? 'none'}`} title="Text style"><span>{name ?? 'Style'}</span><ChevronDown size={13} /></button>
      )}>
        {(close) => Object.entries(NAMED_STYLES).map(([n, s]) => (
          <button key={n} className="item" aria-label={n} aria-pressed={n === name} onClick={() => { close(); ctl.styleText(s); }}>
            <span style={{ fontSize: 11 + s.fontSize * 0.18, fontWeight: s.bold ? 700 : 400, color: s.color, textTransform: s.caps ? 'uppercase' : 'none' }}>{n}</span>
            <span className="muted">{s.fontSize}</span>
          </button>
        ))}
      </Menu>
      <Menu className="left" trigger={(p) => (
        <button {...p} className="tool size-btn" aria-label={`Text size, ${size ?? 'mixed'}`} title="Text size">{size ?? '–'}<ChevronDown size={13} /></button>
      )}>
        {(close) => (
          <>
            {shown < size && <div className="menu-label">Shown at {shown} to fit</div>}
            <div className="sizes">
              {TEXT_SIZES.map((n) => <button key={n} className="tool" aria-pressed={n === size} onClick={() => { close(); ctl.styleText({ fontSize: n }); }}>{n}</button>)}
            </div>
          </>
        )}
      </Menu>
      {TOGGLES.map(([key, label, Icon, k]) => (
        <button key={key} className="tool" aria-label={label} title={`${label} (Ctrl ${k})`} aria-pressed={shared(key) === true} onClick={() => ctl.toggleTextStyle(key)}><Icon size={17} strokeWidth={2} /></button>
      ))}
      <Menu trigger={(p) => <button {...p} className="tool" aria-label={`Alignment, ${align ?? 'mixed'}`} title="Alignment"><AlignIcon size={17} strokeWidth={2} /></button>}>
        {(close) => (
          <div className="row">
            {ALIGNS.map((a) => {
              const Icon = ALIGN_ICONS[a];
              return <button key={a} className="tool" aria-label={ALIGN_LABELS[a]} title={ALIGN_LABELS[a]} aria-pressed={a === align} onClick={() => { close(); ctl.styleText({ align: a }); }}><Icon size={17} strokeWidth={2} /></button>;
            })}
          </div>
        )}
      </Menu>
      <Menu trigger={(p) => <button {...p} className="tool" aria-label="Text colour" title="Text colour"><span className="letter" style={{ '--c': color || 'transparent' }}>A</span></button>}>
        {(close) => (
          <div className="colours">
            {Object.entries(TEXT).map(([name, c]) => <button key={name} className="swatch" style={{ background: c }} aria-label={capitalise(name)} title={capitalise(name)} aria-pressed={c === color} onClick={() => { close(); ctl.styleText({ color: c }); }} />)}
          </div>
        )}
      </Menu>
      {children && <><div className="sep" />{children}</>}
    </div>
  );
}

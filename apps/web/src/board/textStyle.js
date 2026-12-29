// How the text of an object looks. Each style is a field of its own on the object
// (`fontSize`, `bold`, `italic`, `underline`, `caps`, `align`, `color`), so two people can change
// different styles, or type, at the same time and keep both edits. A style covers all of
// the object's text: `text` stays a plain string for the REST API and the AI.
import { INK, TEXT } from '@mirro/shared';

const look = (fontSize, more) => ({ fontSize, bold: false, italic: false, underline: false, caps: false, color: INK, ...more });

/** The text styles of a blank Apple Pages document (30, 20, 18, 16, 14, 16, 11 and 10 pt), at twice the
 *  size: Pages' 11 pt body is made for paper, and doubled it is the size notes already have. */
export const NAMED_STYLES = {
  Title: look(60, { bold: true }),
  Subtitle: look(40),
  Heading: look(36, { bold: true }),
  'Heading 2': look(32, { bold: true }),
  'Heading 3': look(28),
  'Heading Red': look(32, { bold: true, color: TEXT.red }),
  Body: look(22),
  Caption: look(20, { bold: true, caps: true }),
};

export const TEXT_SIZES = [12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 60, 72, 96, 120];
export const ALIGNS = ['left', 'center', 'right'];
/** For text without a size of its own, such as in shapes from the AI, a template or the REST API. */
export const DEFAULT_SIZE = { sticky: 22, text: 20, rect: 16, ellipse: 16 };

/** Space between the edge of an object and its text. */
export const TEXT_PAD = { sticky: 14, text: 4, rect: 10, ellipse: 18 };

export const hasTextStyle = (o) => o.type in DEFAULT_SIZE;

/** The styles to draw with. Fields can come from the REST API, so anything unusable counts as not set. */
export function textStyle(o) {
  return {
    size: o.fontSize > 0 ? o.fontSize : DEFAULT_SIZE[o.type],
    bold: o.bold === true,
    italic: o.italic === true,
    underline: o.underline === true,
    caps: o.caps === true,
    align: ALIGNS.includes(o.align) ? o.align : o.type === 'text' ? 'left' : 'center',
    color: o.color || INK,
  };
}

/** What people add by hand starts as Body. Only the size is stored, and only where it isn't the default. */
export const startAsBody = (type) => (hasTextStyle({ type }) && DEFAULT_SIZE[type] !== NAMED_STYLES.Body.fontSize
  ? { fontSize: NAMED_STYLES.Body.fontSize } : {});

/** The named style an object's text has, or null. Italic, underline and colour can be changed without losing the name. */
export function styleName(o) {
  const s = textStyle(o);
  const fits = Object.entries(NAMED_STYLES).filter(([, n]) => n.fontSize === s.size && n.bold === s.bold && n.caps === s.caps);
  return (fits.find(([, n]) => n.color === s.color) || fits[0])?.[0] ?? null;
}

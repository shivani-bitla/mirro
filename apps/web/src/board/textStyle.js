// How the text of an object looks. Each style is a field of its own on the object
// (`fontSize`, `bold`, `italic`, `underline`, `align`, `color`), so two people can change
// different styles, or type, at the same time and keep both edits. A style covers all of
// the object's text: `text` stays a plain string for the REST API and the AI.
import { INK } from '@mirro/shared';

export const TEXT_SIZES = [12, 14, 16, 18, 20, 22, 24, 28, 36, 48, 64, 96];
export const ALIGNS = ['left', 'center', 'right'];
const DEFAULT_SIZE = { sticky: 22, text: 20, rect: 16, ellipse: 16 };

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
    align: ALIGNS.includes(o.align) ? o.align : o.type === 'text' ? 'left' : 'center',
    color: o.color || INK,
  };
}

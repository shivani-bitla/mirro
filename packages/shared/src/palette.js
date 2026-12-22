// Board colours, shared by the canvas, the templates and the AI layouts so that
// a note drawn by a person and one drawn by the facilitator look the same.
// The reasons behind each colour are in DESIGN.md.

/** Sticky notes: light enough for dark text (at least 11:1), far enough apart to tell groups by colour. */
export const NOTE = {
  yellow: '#ffe27a',
  orange: '#ffc68f',
  pink: '#ffb8c8',
  purple: '#d8c6f8',
  blue: '#aed0ff',
  cyan: '#a6e4e6',
  green: '#b9e5b5',
  grey: '#e2e3e6',
};

/** Frames and diagram shapes: the same hues, paler, so notes stand out on top of them. */
export const ZONE = {
  white: '#ffffff',
  blue: '#e8f1ff',
  pink: '#ffedf1',
  green: '#eaf6e8',
  orange: '#fff1e2',
  purple: '#f2ecfd',
  cyan: '#e4f6f7',
  yellow: '#fff8dc',
  grey: '#efefec',
};

export const INK = '#15171c'; // text on the canvas
export const SHAPE_STROKE = '#363b47';
export const LINE_STROKE = '#5b616e';
export const ACCENT = '#2447f0'; // selection, focus and the one main action on a screen

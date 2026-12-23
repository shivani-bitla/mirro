// Turning what the browser heard into text for the board. No browser APIs here, so it can be unit tested.

const capital = (s) => s.replace(/^./u, (c) => c.toUpperCase());

/**
 * Fit spoken words between the text before and after the caret: one space on each side,
 * and a capital letter where a sentence starts. Saying only "new line" starts a new line.
 */
export function fitWords(words, before = '', after = '', multiline = true) {
  const said = words.trim();
  if (!said) return '';
  if (multiline && /^new line[.]?$/i.test(said)) return '\n';
  const starts = !before.trim() || /[.!?]\s*$|\n\s*$/.test(before);
  return (before && !/\s$/.test(before) ? ' ' : '') + (starts ? capital(said) : said) + (after && !/^[\s.,!?;:)]/.test(after) ? ' ' : '');
}

/** One piece of text per sentence, or per "new note" / "next note". */
export const splitNotes = (words) => words
  .split(/(?<=[.!?])\s+|(?:^|\s+)(?:new|next) note(?:[.,]?\s+|[.,]?$)/i)
  .map((s) => capital(s.trim())).filter(Boolean);

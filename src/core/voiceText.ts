/**
 * Text helpers for voice input: tidy what the speech model heard, and put it
 * into a text box at the cursor.
 */

// Hesitation sounds only. Words like "like" or "so" carry meaning too often to drop.
const FILLER = String.raw`(?:u+h+m*|u+m+|e+r+m+|e+h+|h+m+|m+h*m+|a+h+)`;
const FILLER_RE = new RegExp(String.raw`(^|[\s,.;:!?—-])${FILLER}(?=$|[\s,.;:!?—-])[,.]?`, 'gi');

/** Removes filler sounds ("um", "uh", "erm") and fixes the spacing and capitals they leave. */
export function removeFillers(text: string): string {
  let out = text;
  // repeat: "um, uh, hello" has adjacent fillers that share a separator
  for (let i = 0; i < 4; i++) {
    const next = out.replace(FILLER_RE, '$1');
    if (next === out) break;
    out = next;
  }
  out = out
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])(?=[.!?])/g, '')
    .replace(/(^|[.!?]\s+)[,;:]\s*/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // "Um, search for…" → "Search for…": capitalise a sentence the filler started
  out = out.replace(/(^|[.!?]\s+)([a-z])/g, (_m, pre: string, c: string) => pre + c.toUpperCase());
  return out;
}

/** What the model heard so far, ready to show: committed + tentative, tidied. */
export function dictationText(committed: string, tentative = ''): string {
  const raw = [committed, tentative].filter((s) => s.trim()).join(committed.endsWith(' ') || tentative.startsWith(' ') ? '' : ' ');
  return removeFillers(raw);
}

/**
 * Puts dictated text between what was before and after the cursor, adding a
 * space where words would otherwise run together. Returns the new value and
 * where the cursor goes (right after the dictated text).
 */
export function spliceDictation(before: string, after: string, text: string): { value: string; caret: number } {
  if (!text) return { value: before + after, caret: before.length };
  let t = text;
  if (before && !/\s$/.test(before)) t = ' ' + t;
  // continuing a sentence mid-way: keep the model's capital only after a sentence end
  if (before.trim() && !/[.!?]\s*$/.test(before) && /^\s?[A-Z][a-z]/.test(t) && !/^\s?I\b/.test(t)) t = t.replace(/[A-Z]/, (c) => c.toLowerCase());
  if (after && /^[^\s.,;:!?)\]}]/.test(after)) t += ' ';
  return { value: before + t + after, caret: before.length + t.length };
}

/** Track only the span we own. Empty results and discard restore the selection.
 * If someone edits inside the preview, stop replacing it rather than guessing
 * which part is still ours or inserting a second copy at the caret. */
export function dictationDraft(value: string, start: number, end: number) {
  let before = value.slice(0, start);
  let after = value.slice(end);
  let selected = value.slice(start, end);
  let inserted = '';
  let frozen = false;
  return (current: string, text: string, caret: number) => {
    if (frozen) return null;
    if (current !== value) {
      if (!inserted) {
        // The user typed before the first preview. Their new text takes priority.
        before = current.slice(0, caret);
        after = current.slice(caret);
        selected = '';
      } else {
        const left = current.startsWith(before + inserted);
        const right = current.endsWith(inserted + after);
        if (left === right) {
          frozen = true; // missing or ambiguous
          return null;
        }
        if (left) after = current.slice(before.length + inserted.length);
        else before = current.slice(0, current.length - inserted.length - after.length);
      }
    }
    const result = text ? spliceDictation(before, after, text) : { value: before + selected + after, caret: before.length };
    value = result.value;
    inserted = text ? value.slice(before.length, value.length - after.length) : '';
    return result;
  };
}

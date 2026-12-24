/** Page "pieces": where real elements and words sit with a mod off and on. The
 * page is not altered; the same elements are measured before and after. */
import type { Page } from 'playwright';
export type Box = [x: number, y: number, w: number, h: number];
export type Measured = { blocks: (Box | null)[]; words: Record<string, Box[]>; scroll: number };

/** Remember the elements once (in the page), so off/on states share indexes. */
export async function pick(page: Page, selector: string) {
  return page.evaluate(sel => {
    const els = [...document.querySelectorAll(sel)];
    // Keep only outermost matches.
    (globalThis as any).__pieces = els.filter(e => !els.some(o => o !== e && o.contains(e)));
    return (globalThis as any).__pieces.length;
  }, selector);
}

export async function measure(page: Page, wordsIn?: string): Promise<Measured> {
  return page.evaluate(wordsIn => {
    const box = (r: DOMRect): Box | null => r.width && r.height ? [r.x, r.y, r.width, r.height] : null;
    const words: Record<string, Box[]> = {};
    if (wordsIn) {
      let n = 0;
      for (const root of document.querySelectorAll(wordsIn)) {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          if (node.parentElement!.closest('style,script')) continue;
          for (const m of node.textContent!.matchAll(/\S+/g)) {
            const id = n++;
            const range = document.createRange();
            range.setStart(node, m.index!);
            range.setEnd(node, m.index! + m[0].length);
            const rects = [...range.getClientRects()].filter(r => r.width && r.bottom > -400 && r.top < innerHeight + 700);
            if (rects.length) words[id] = rects.map(r => [r.x, r.y, r.width, r.height]);
          }
        }
      }
    }
    return { blocks: (globalThis as any).__pieces.map((e: Element) => box(e.getBoundingClientRect())), words, scroll: scrollY };
  }, wordsIn);
}

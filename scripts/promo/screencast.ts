/** Screencasts come at one pixel per CSS pixel. For sharp frames, open the browser
 * at twice the size and zoom the tab to 200%: same layout, twice the pixels. */
export async function zoomTab(sw: Worker, host: string, zoom = 2) {
  await sw.evaluate(async ([h, z]) => {
    const c = (globalThis as any).chrome;
    const tab = (await c.tabs.query({})).find((t: any) => t.url?.includes(h));
    await c.tabs.setZoom(tab.id, z);
  }, [host, zoom] as const);
}

/** Record what the page shows, in motion: JPEG frames with their times. */
import fs from 'node:fs';
import path from 'node:path';
import type { Page, Worker } from 'playwright';
import { takes } from './browser';

export async function screencast(page: Page, name: string) {
  const dir = path.join(takes, 'cast-' + name);
  fs.mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; ms: number }[] = [];
  const marks: Record<string, number> = {};
  const begin = Date.now();
  cdp.on('Page.screencastFrame', ({ data, sessionId, metadata }) => {
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const file = String(frames.length).padStart(4, '0') + '.jpg';
    frames.push({ file, ms: Math.round((metadata.timestamp ?? Date.now() / 1000) * 1000 - begin) });
    fs.writeFile(path.join(dir, file), Buffer.from(data, 'base64'), () => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92 });
  return {
    mark: (label: string) => { marks[label] = Date.now() - begin; },
    stop: async (extra: object = {}) => {
      await cdp.send('Page.stopScreencast');
      const secs = (frames.at(-1)!.ms - frames[0].ms) / 1000;
      fs.writeFileSync(path.join(takes, 'cast-' + name + '.json'), JSON.stringify({ frames, marks, ...extra }));
      console.log(name, frames.length, 'frames,', (frames.length / secs).toFixed(1), 'fps', marks);
    },
  };
}

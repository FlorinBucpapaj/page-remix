/** Rasterize the same Rewire artwork used by the sidebar. Run with npm run icons. */
import fs from 'node:fs';
import { chromium } from 'playwright';

const svg = fs.readFileSync('public/page-remix.svg', 'utf8');
const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL ?? 'msedge' });
try {
  const page = await browser.newPage();
  for (const size of [16, 32, 48, 128]) {
    const png = await page.evaluate(async ({ svg, size }) => {
      const image = new Image();
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace(/(width|height)="128"/g, '$1="' + size + '"'));
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d')!.drawImage(image, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    }, { svg, size });
    fs.writeFileSync('public/icon/' + size + '.png', Buffer.from(png, 'base64'));
  }
} finally {
  await browser.close();
}

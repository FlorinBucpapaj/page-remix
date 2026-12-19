/** Image helpers for chat attachments and screenshots (side panel only). */

export interface ImageData {
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  /** base64, no data: prefix */
  data: string;
}

export const toDataUrl = (im: ImageData) => `data:${im.mime};base64,${im.data}`;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/**
 * Scales an image so its longest side is at most `maxSide` and re-encodes it
 * as JPEG when that helps. Small PNG/JPEG/WebP/GIF files pass through as is.
 */
export async function prepareImage(blob: Blob, { maxSide = 1568, quality = 0.85, keepUnder = 1_500_000 } = {}): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const passthrough = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(blob.type);
  if (scale === 1 && passthrough && blob.size <= keepUnder) {
    bitmap.close();
    return { mime: blob.type as ImageData['mime'], data: await blobToBase64(blob) };
  }
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; // transparent PNGs would turn black as JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const out = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { mime: 'image/jpeg', data: await blobToBase64(out) };
}

export async function dataUrlToBlob(url: string): Promise<Blob> {
  return (await fetch(url)).blob();
}

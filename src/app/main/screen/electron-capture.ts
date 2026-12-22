import { createHash } from 'node:crypto';
import { desktopCapturer, screen } from 'electron';
import type { Monitor } from './coords.js';
import { fitSize } from './coords.js';
import type { CapturedFrame } from './screen-service.js';
import type { Rect } from './window-guard.js';

const JPEG_QUALITY = 70;

/** The monitors in PHYSICAL pixels of the desktop (Electron reports them in device-independent ones). */
export function readMonitors(): Monitor[] {
  return screen.getAllDisplays().map((d) => {
    const p = screen.dipToScreenRect(null, d.bounds);
    return { id: d.id, x: p.x, y: p.y, w: p.width, h: p.height, scale: d.scaleFactor };
  });
}

/**
 * The picture of a region of the desktop: made in memory, cut, scaled, encoded as JPEG and handed back as text. Nothing is written to a
 * disk and nothing is logged. The hash is taken from the encoded picture, so an unchanged screen gives the same hash.
 */
export async function captureRegion(region: Rect, maxSide: number): Promise<CapturedFrame> {
  const monitors = readMonitors();
  const at = monitors.find((m) => region.x >= m.x && region.x < m.x + m.w && region.y >= m.y && region.y < m.y + m.h) ?? monitors[0];
  if (!at) throw new Error('Мониторы не найдены.');
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: at.w, height: at.h } });
  const source = sources.find((s) => s.display_id === String(at.id)) ?? sources[0];
  if (!source) throw new Error('Экран недоступен для снимка.');
  const x = Math.max(0, region.x - at.x);
  const y = Math.max(0, region.y - at.y);
  const w = Math.max(1, Math.min(region.w, at.w - x));
  const h = Math.max(1, Math.min(region.h, at.h - y));
  const sized = source.thumbnail.getSize();
  const k = sized.width / at.w;
  const cropped = source.thumbnail.crop({ x: Math.round(x * k), y: Math.round(y * k), width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
  const out = fitSize(w, h, maxSide);
  const image = cropped.resize({ width: out.w, height: out.h, quality: 'good' });
  const jpeg = image.toJPEG(JPEG_QUALITY);
  return {
    jpegBase64: jpeg.toString('base64'),
    hash: createHash('sha256').update(jpeg).digest('hex'),
    frame: { originX: at.x + x, originY: at.y + y, physW: w, physH: h, imgW: out.w, imgH: out.h },
  };
}

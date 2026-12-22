/** Everything here is in PHYSICAL pixels of the whole desktop (the helper is DPI-aware per monitor). The origin of a second monitor may be negative. */
export interface Monitor {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 1, 1.25, 1.5 ... (for the text on the tab; the maths does not need it). */
  scale: number;
}

/** Where a picture came from: the rectangle on the desktop (physical) and the size of the picture handed out. */
export interface CaptureFrame {
  originX: number;
  originY: number;
  physW: number;
  physH: number;
  imgW: number;
  imgH: number;
}

export interface Point {
  x: number;
  y: number;
}

/** A point of a picture to a point of the desktop. */
export function imageToScreen(p: Point, f: CaptureFrame): Point {
  return { x: f.originX + Math.round((p.x * f.physW) / f.imgW), y: f.originY + Math.round((p.y * f.physH) / f.imgH) };
}

export function monitorAt(monitors: readonly Monitor[], p: Point): Monitor | undefined {
  return monitors.find((m) => p.x >= m.x && p.x < m.x + m.w && p.y >= m.y && p.y < m.y + m.h);
}

/** The size of a picture: the longest side is cut to `maxSide`, nothing is enlarged. */
export function fitSize(w: number, h: number, maxSide: number): { w: number; h: number } {
  const longest = Math.max(w, h);
  if (longest <= maxSide) return { w, h };
  const k = maxSide / longest;
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

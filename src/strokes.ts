// Shared stroke model. Mirrors the target app's wire format (normalized 0..1 coords).
// Brush sizes are integer z = round(size*1000), i.e. thousandths of the canvas width.
export const UI_Z = [12, 22, 36, 56] as const; // the app's four buttons
export const FREE_Z = [56, 36, 22, 12, 7, 4, 3] as const; // descending; server accepts 0 < size <= 0.2

export interface Stroke {
  kind: "stroke" | "fill";
  color: string; // "#RRGGBB" upper
  size: number; // z/1000; 0 only for fills
  pts: number[]; // x0,y0,x1,y1… normalized 0..1, rounded to 4 decimals
}

export const GRID_W = 360;
export const GRID_H = 450;
export const MAX_TOTAL = 390; // server cap 400 minus safety
export const MIN_SPACING_PX = 4; // in 360-grid; >= app's 3 CSS px drop threshold for canvases >= 270 px wide
export const MAX_POINTS = 2500;

// The app's pen width in raster px (it draws every stroke into a GRID_W x GRID_H canvas).
export const rasterWidth = (size: number): number => Math.max(1.25, size * GRID_W);
export const zOf = (size: number): number => Math.round(size * 1000);
export const nearestUiZ = (z: number): number =>
  UI_Z.reduce((a, b) => (Math.abs(b - z) < Math.abs(a - z) ? b : a));

export function norm(px: number, size: number): number {
  const v = Math.round(((px + 0.5) / size) * 10000) / 10000;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function hex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return ("#" + h(r) + h(g) + h(b)).toUpperCase();
}

export function parseHex(s: string): [number, number, number] {
  const m = /^#([0-9a-fA-F]{6})$/.exec(s);
  if (!m) throw new Error(`bad color: ${s}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

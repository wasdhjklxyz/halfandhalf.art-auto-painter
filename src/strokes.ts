// Shared stroke model. Mirrors the target app's wire format (normalized 0..1 coords).
export const SIZES = { fine: 0.012, thin: 0.022, medium: 0.036, thick: 0.056 } as const;
export type Size = 0 | 0.012 | 0.022 | 0.036 | 0.056; // 0 only for fills
export const VALID_SIZES: readonly number[] = [0, 0.012, 0.022, 0.036, 0.056];

export interface Stroke {
  kind: "stroke" | "fill";
  color: string; // "#RRGGBB" upper
  size: Size;
  pts: number[]; // x0,y0,x1,y1… normalized 0..1, rounded to 4 decimals
}

export const GRID_W = 360;
export const GRID_H = 450;
export const MAX_TOTAL = 390; // server cap 400 minus safety
export const MIN_SPACING_PX = 4; // in 360-grid; >= app's 3 CSS px drop threshold for canvases >= 270 px wide
export const MAX_POINTS = 2500;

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

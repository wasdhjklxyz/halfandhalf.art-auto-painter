// Outlines for flat art: the thin dark ink itself, skeletonised to one centreline per line
// (Canny finds both edges of an ink line and draws it twice), plus small dark dots (pupils, buttons).
import { dilate, erode } from "./knockout";
import { maskToPolylines } from "./lines";
import { GRID_H, GRID_W } from "./strokes";

const W = GRID_W;
const H = GRID_H;
const INK = 150; // luminance below this is ink (antialiased thin lines are mid-grey at this resolution)
const DARK = 90; // dots must be this dark
const SOLID_R = 2; // ink at least 2*R+1 px wide is a filled shape (belt, shoes), not an outline
const DOT_MAX = 45; // px area of a thin-ink component still drawn as a single dab

export interface InkDot {
  x: number;
  y: number;
  width: number; // px
}

export interface Ink {
  lines: number[][];
  dots: InkDot[];
}

export function extractInk(rgba: Uint8ClampedArray): Ink {
  const n = W * H;
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) ink[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2] < INK ? 1 : 0;
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2] < DARK ? 1 : 0;
  const solid = dilate(erode(dark, W, H, SOLID_R), W, H, SOLID_R);
  const thin = ink.map((v, i) => (v && !solid[i] ? 1 : 0));
  const thinDark = dark.map((v, i) => (v && !solid[i] ? 1 : 0));

  const dots: InkDot[] = [];
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (!thinDark[s] || seen[s]) continue;
    const px = [s];
    seen[s] = 1;
    for (let qh = 0; qh < px.length && px.length <= DOT_MAX; qh++) {
      const i = px[qh];
      const x = i % W;
      const y = (i / W) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx;
          if (thinDark[j] && !seen[j]) { seen[j] = 1; px.push(j); }
        }
      }
    }
    if (px.length > DOT_MAX || px.length < 4) continue;
    let cx = 0, cy = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
    for (const i of px) {
      const x = i % W, y = (i / W) | 0;
      cx += x; cy += y;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    // a compact blob is a dot; a short streak is left to the line tracer
    const wd = x1 - x0 + 1, ht = y1 - y0 + 1;
    if (Math.max(wd, ht) <= 7 && Math.max(wd, ht) <= 1.5 * Math.min(wd, ht) + 1 && px.length >= 0.55 * wd * ht) {
      dots.push({ x: cx / px.length + 0.5, y: cy / px.length + 0.5, width: Math.max(wd, ht) + 2 });
      for (const i of px) for (const k of [-1, 0, 1, -W, W]) thin[i + k] = 0;
    }
  }
  return { lines: maskToPolylines(thin, 8), dots };
}

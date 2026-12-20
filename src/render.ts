// Simulator of the app's rasterizer: every stroke is drawn into a fixed GRID_W x GRID_H canvas
// with round caps/joins and quadratic-midpoint smoothing (see wp/Ap in the app bundle).
import { GRID_H, GRID_W, rasterWidth, parseHex, type Stroke } from "./strokes";

const W = GRID_W;
const H = GRID_H;
export const PAPER: [number, number, number] = [255, 254, 251];

export function newCanvas(fill: [number, number, number]): Float32Array {
  const c = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    c[i * 3] = fill[0];
    c[i * 3 + 1] = fill[1];
    c[i * 3 + 2] = fill[2];
  }
  return c;
}

const SEGS = 6;

// Flatten the app's path into a polyline (raster px).
function flatten(pts: number[]): number[] {
  const n = pts.length / 2;
  const P = (i: number): [number, number] => [pts[i * 2] * W, pts[i * 2 + 1] * H];
  if (n <= 2) {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(...P(i));
    return out;
  }
  const out: number[] = [...P(0)];
  let [sx, sy] = P(0);
  for (let i = 1; i < n - 1; i++) {
    const [cx, cy] = P(i);
    const [nx, ny] = P(i + 1);
    const ex = (cx + nx) / 2;
    const ey = (cy + ny) / 2;
    for (let k = 1; k <= SEGS; k++) {
      const t = k / SEGS;
      const u = 1 - t;
      out.push(u * u * sx + 2 * u * t * cx + t * t * ex, u * u * sy + 2 * u * t * cy + t * t * ey);
    }
    sx = ex;
    sy = ey;
  }
  out.push(...P(n - 1));
  return out;
}

// Paints one stroke; returns dirty bbox [x0,y0,x1,y1) in pixels (x1/y1 exclusive).
export function paintStroke(c: Float32Array, s: Stroke): [number, number, number, number] {
  if (s.kind === "fill") {
    const [r, g, b] = parseHex(s.color);
    for (let i = 0; i < W * H; i++) {
      c[i * 3] = r;
      c[i * 3 + 1] = g;
      c[i * 3 + 2] = b;
    }
    return [0, 0, W, H];
  }
  const lw = rasterWidth(s.size);
  const poly = flatten(s.pts);
  const np = poly.length / 2;
  const rad = np === 1 ? Math.max(0.8, lw / 2) : lw / 2;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < np; i++) {
    minX = Math.min(minX, poly[i * 2]);
    maxX = Math.max(maxX, poly[i * 2]);
    minY = Math.min(minY, poly[i * 2 + 1]);
    maxY = Math.max(maxY, poly[i * 2 + 1]);
  }
  const reach = rad + 1.5;
  const bx0 = Math.max(0, Math.floor(minX - reach));
  const by0 = Math.max(0, Math.floor(minY - reach));
  const bx1 = Math.min(W, Math.ceil(maxX + reach));
  const by1 = Math.min(H, Math.ceil(maxY + reach));
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  if (bw <= 0 || bh <= 0) return [0, 0, 0, 0];
  const cov = new Float32Array(bw * bh);
  const segs = np === 1 ? 1 : np - 1;
  for (let k = 0; k < segs; k++) {
    const ax = poly[k * 2];
    const ay = poly[k * 2 + 1];
    const bxp = np === 1 ? ax : poly[k * 2 + 2];
    const byp = np === 1 ? ay : poly[k * 2 + 3];
    const dx = bxp - ax;
    const dy = byp - ay;
    const l2 = dx * dx + dy * dy;
    const sx0 = Math.max(bx0, Math.floor(Math.min(ax, bxp) - reach));
    const sx1 = Math.min(bx1, Math.ceil(Math.max(ax, bxp) + reach));
    const sy0 = Math.max(by0, Math.floor(Math.min(ay, byp) - reach));
    const sy1 = Math.min(by1, Math.ceil(Math.max(ay, byp) + reach));
    for (let y = sy0; y < sy1; y++) {
      const py = y + 0.5;
      for (let x = sx0; x < sx1; x++) {
        const px = x + 0.5;
        let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        const v = rad + 0.5 - d;
        if (v <= 0) continue;
        const o = (y - by0) * bw + (x - bx0);
        const cv = v > 1 ? 1 : v;
        if (cv > cov[o]) cov[o] = cv;
      }
    }
  }
  const [r, g, b] = parseHex(s.color);
  for (let y = by0; y < by1; y++) {
    for (let x = bx0; x < bx1; x++) {
      const a = cov[(y - by0) * bw + (x - bx0)];
      if (a === 0) continue;
      const o = (y * W + x) * 3;
      c[o] = c[o] * (1 - a) + r * a;
      c[o + 1] = c[o + 1] * (1 - a) + g * a;
      c[o + 2] = c[o + 2] * (1 - a) + b * a;
    }
  }
  return [bx0, by0, bx1, by1];
}

export function renderStrokes(strokes: Stroke[]): Float32Array {
  const c = newCanvas(PAPER);
  for (const s of strokes) paintStroke(c, s);
  return c;
}

export function psnr(c: Float32Array, rgba: Uint8ClampedArray): number {
  let se = 0;
  for (let i = 0; i < W * H; i++) {
    for (let k = 0; k < 3; k++) {
      const d = c[i * 3 + k] - rgba[i * 4 + k];
      se += d * d;
    }
  }
  const mse = se / (W * H * 3);
  return mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
}

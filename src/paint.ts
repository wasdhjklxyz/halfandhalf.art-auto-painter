// Coarse-to-fine, error-driven stroke painter (Hertzmann-style). Each stroke carries its own colour
// sampled from a blurred copy of the photo and follows isophotes; the app's rasterizer is simulated
// (render.ts) so strokes are only placed where the canvas is still wrong.
import { gaussBlur } from "./lines";
import { newCanvas, paintStroke, PAPER } from "./render";
import { GRID_H, GRID_W, MIN_SPACING_PX, hex, norm, rasterWidth, type Stroke } from "./strokes";

const W = GRID_W;
const H = GRID_H;
const WEIGHTS = [4, 4, 4, 3, 2, 2, 2];
const TAU = 8; // min mean per-pixel RGB error (per cell) to bother
const TAU_FINE = 3; // second sweep: spend leftover budget on smaller residual error
const GMIN = 0.05; // min gradient (levels/px) to follow an isophote; smooth ramps are ~0.4
const COLOR_STOP = 48; // stop a stroke when the blurred target drifts this far from its colour

export interface PaintOpts {
  budget: number;
  ladder: readonly number[]; // brush z values, descending
  bg: [number, number, number] | null;
  flat?: boolean; // sweep strokes across gradient-free regions instead of stopping
  base?: readonly Stroke[]; // already-placed strokes the canvas starts from (not returned)
}

export function paintPicture(rgba: Uint8ClampedArray, o: PaintOpts): Stroke[] {
  const out: Stroke[] = [];
  if (o.budget <= 0 || o.ladder.length === 0) return out;
  const T: Float32Array[] = [0, 1, 2].map((k) => {
    const p = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) p[i] = rgba[i * 4 + k];
    return p;
  });
  const C = newCanvas(o.bg ?? PAPER);
  for (const s of o.base ?? []) paintStroke(C, s);
  const L = o.ladder.length;
  const wsum = o.ladder.reduce((a, _, i) => a + WEIGHTS[Math.min(i, WEIGHTS.length - 1)], 0);
  for (const tau of [TAU, TAU_FINE]) {
    const budget = o.budget - out.length;
    if (budget <= 0) break;
    let carry = 0;
    for (let li = 0; li < L; li++) {
      const z = o.ladder[li];
      const size = z / 1000;
      const d = rasterWidth(size);
      let quota = Math.floor((budget * WEIGHTS[Math.min(li, WEIGHTS.length - 1)]) / wsum) + carry;
      quota = Math.min(quota, o.budget - out.length);
      let placed = 0;

      const sigma = Math.max(0.5, (o.flat ? 0.08 : 0.25) * d);
      const R = T.map((p) => gaussBlur(p, sigma, Math.ceil(3 * sigma)));
      const lum = new Float32Array(W * H);
      for (let i = 0; i < W * H; i++) lum[i] = 0.299 * R[0][i] + 0.587 * R[1][i] + 0.114 * R[2][i];
      const gx = new Float32Array(W * H);
      const gy = new Float32Array(W * H);
      // Sobel / 8 with replicated borders (seeds often sit on the border).
      const L_ = (x: number, y: number) => lum[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          gx[i] = (-L_(x - 1, y - 1) + L_(x + 1, y - 1) - 2 * L_(x - 1, y) + 2 * L_(x + 1, y) - L_(x - 1, y + 1) + L_(x + 1, y + 1)) / 8;
          gy[i] = (-L_(x - 1, y - 1) - 2 * L_(x, y - 1) - L_(x + 1, y - 1) + L_(x - 1, y + 1) + 2 * L_(x, y + 1) + L_(x + 1, y + 1)) / 8;
        }
      }

      const D = new Float32Array(W * H);
      const errAt = (i: number) =>
        Math.hypot(C[i * 3] - R[0][i], C[i * 3 + 1] - R[1][i], C[i * 3 + 2] - R[2][i]);
      const g = Math.max(4, Math.round(d));
      const cw = Math.ceil(W / g);
      const ch = Math.ceil(H / g);
      const score = new Float64Array(cw * ch);
      const area = new Float64Array(cw * ch);
      const rescoreCell = (cx: number, cy: number) => {
        let s = 0;
        const x1 = Math.min(W, (cx + 1) * g);
        const y1 = Math.min(H, (cy + 1) * g);
        for (let y = cy * g; y < y1; y++) for (let x = cx * g; x < x1; x++) s += D[y * W + x];
        score[cy * cw + cx] = s;
      };
      for (let i = 0; i < W * H; i++) D[i] = errAt(i);
      for (let cy = 0; cy < ch; cy++) {
        for (let cx = 0; cx < cw; cx++) {
          area[cy * cw + cx] = (Math.min(W, (cx + 1) * g) - cx * g) * (Math.min(H, (cy + 1) * g) - cy * g);
          rescoreCell(cx, cy);
        }
      }

      const step = Math.max(MIN_SPACING_PX, 0.5 * d);
      const maxLen = Math.min(320, Math.max(48, 14 * d));
      // positions are in pixel-index units (index i is centred at i+0.5, matching norm())
      const makeStroke = (sx: number, sy: number): Stroke => {
        const at = (x: number, y: number) => Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x)));
        const si = at(sx, sy);
        const col: [number, number, number] = [Math.round(R[0][si]), Math.round(R[1][si]), Math.round(R[2][si])];
        const dTarget = (i: number) => Math.hypot(R[0][i] - col[0], R[1][i] - col[1], R[2][i] - col[2]);
        const dCanvas = (i: number) => Math.hypot(R[0][i] - C[i * 3], R[1][i] - C[i * 3 + 1], R[2][i] - C[i * 3 + 2]);
        const pts: [number, number][] = [[sx, sy]];
        let prev: [number, number] | null = null;
        let len = 0;
        for (;;) {
          const [x, y] = pts[pts.length - 1];
          const i = at(x, y);
          if (pts.length > 1 && dCanvas(i) < dTarget(i)) break;
          let dir: [number, number];
          const gxv = gx[i];
          const gyv = gy[i];
          const gm = Math.hypot(gxv, gyv);
          if (gm < GMIN) {
            if (prev) dir = prev;
            else if (o.flat) dir = [x < W / 2 ? 1 : -1, 0];
            else break;
          } else {
            dir = [-gyv / gm, gxv / gm];
            // first step: head toward the canvas interior, seeds are often on the border
            if (!prev && dir[0] * (W / 2 - x) + dir[1] * (H / 2 - y) < 0) dir = [-dir[0], -dir[1]];
            if (prev) {
              if (dir[0] * prev[0] + dir[1] * prev[1] < 0) dir = [-dir[0], -dir[1]];
              const mx = 0.7 * dir[0] + 0.3 * prev[0];
              const my = 0.7 * dir[1] + 0.3 * prev[1];
              const mm = Math.hypot(mx, my) || 1;
              dir = [mx / mm, my / mm];
            }
          }
          let nx = x + step * dir[0];
          let ny = y + step * dir[1];
          let outside = false;
          if (nx < 0 || nx > W - 1 || ny < 0 || ny > H - 1) {
            nx = Math.min(W - 1, Math.max(0, nx));
            ny = Math.min(H - 1, Math.max(0, ny));
            outside = true;
          }
          if (dTarget(at(nx, ny)) > COLOR_STOP) break;
          pts.push([nx, ny]);
          if (outside) break;
          prev = dir;
          len += step;
          if (len >= maxLen) break;
        }
        const flat: number[] = [];
        for (const [x, y] of pts) flat.push(norm(x, W), norm(y, H));
        return { kind: "stroke", color: hex(col[0], col[1], col[2]), size, pts: flat };
      };

      while (placed < quota) {
        let best = -1;
        let bs = -1;
        for (let c = 0; c < score.length; c++) {
          if (score[c] > bs) {
            bs = score[c];
            best = c;
          }
        }
        if (best < 0 || bs / area[best] < tau) break;
        const cx = best % cw;
        const cy = (best / cw) | 0;
        let seed = -1;
        let sd = -1;
        const x1 = Math.min(W, (cx + 1) * g);
        const y1 = Math.min(H, (cy + 1) * g);
        for (let y = cy * g; y < y1; y++) {
          for (let x = cx * g; x < x1; x++) {
            if (D[y * W + x] > sd) {
              sd = D[y * W + x];
              seed = y * W + x;
            }
          }
        }
        const stroke = makeStroke(seed % W, (seed / W) | 0);
        const [bx0, by0, bx1, by1] = paintStroke(C, stroke);
        for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) D[y * W + x] = errAt(y * W + x);
        for (let cyy = Math.floor(by0 / g); cyy <= Math.floor((by1 - 1) / g); cyy++) {
          for (let cxx = Math.floor(bx0 / g); cxx <= Math.floor((bx1 - 1) / g); cxx++) rescoreCell(cxx, cyy);
        }
        out.push(stroke);
        placed++;
      }
      carry = quota - placed;
    }
  }
  return out;
}

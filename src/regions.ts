// Flat-colour base layer: split the picture into colour regions and fill each with a serpentine of
// brush strokes kept inside the region, so cartoons/logos get clean fills instead of blotches.
import { dilate, erode } from "./knockout";
import { maskToPolylines } from "./lines";
import { GRID_H, GRID_W, MAX_POINTS, MIN_SPACING_PX, hex, norm, rasterWidth, type Stroke } from "./strokes";

const W = GRID_W;
const H = GRID_H;
const K = 8; // palette size
const INK = 70; // luminance below this is ink (outline or dark fill)
const MIN_AREA = 60; // px; smaller colour islands are left to the refinement pass
const BG_DIST = 24; // regions this close to the backdrop colour are skipped
const THIN_R = 2.2; // regions never thicker than this (px from edge) are traced as lines instead of filled
const LEFTOVER = 0.003; // stop refining a region when this fraction of it is uncovered

type RGB = [number, number, number];

function kmeans(rgba: Uint8ClampedArray): { centers: RGB[]; label: Uint8Array } {
  const n = W * H;
  const centers: RGB[] = [[rgba[0], rgba[1], rgba[2]]];
  const dmin = new Float32Array(n).fill(Infinity);
  while (centers.length < K) {
    const c = centers[centers.length - 1];
    let far = 0;
    let fd = -1;
    for (let i = 0; i < n; i += 3) {
      const d = (rgba[i * 4] - c[0]) ** 2 + (rgba[i * 4 + 1] - c[1]) ** 2 + (rgba[i * 4 + 2] - c[2]) ** 2;
      if (d < dmin[i]) dmin[i] = d;
      if (dmin[i] > fd) { fd = dmin[i]; far = i; }
    }
    centers.push([rgba[far * 4], rgba[far * 4 + 1], rgba[far * 4 + 2]]);
  }
  const label = new Uint8Array(n);
  for (let it = 0; it < 8; it++) {
    const sum = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      let best = 0;
      let bd = Infinity;
      for (let k = 0; k < K; k++) {
        const c = centers[k];
        const d = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      label[i] = best;
      const s = sum[best];
      s[0] += r; s[1] += g; s[2] += b; s[3]++;
    }
    for (let k = 0; k < K; k++) if (sum[k][3]) centers[k] = [sum[k][0] / sum[k][3], sum[k][1] / sum[k][3], sum[k][2] / sum[k][3]];
  }
  return { centers, label };
}

// Thin ink (outlines) takes the label of its nearest non-ink neighbour so fills run underneath it.
function fillUnderInk(rgba: Uint8ClampedArray, label: Uint8Array): void {
  const n = W * H;
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) ink[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2] < INK ? 1 : 0;
  const solid = dilate(erode(ink, W, H, 2), W, H, 2);
  const q: number[] = [];
  const known = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (!ink[i] || solid[i]) { known[i] = 1; q.push(i); }
  for (let qh = 0; qh < q.length; qh++) {
    const i = q[qh];
    const x = i % W;
    const y = (i / W) | 0;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
      if (j >= 0 && !known[j]) { known[j] = 1; label[j] = label[i]; q.push(j); }
    }
  }
}

function majority(label: Uint8Array): Uint8Array {
  const out = label.slice();
  const cnt = new Uint8Array(K);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      cnt.fill(0);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) cnt[label[(y + dy) * W + x + dx]]++;
      let best = label[y * W + x];
      for (let k = 0; k < K; k++) if (cnt[k] > cnt[best]) best = k;
      out[y * W + x] = best;
    }
  }
  return out;
}

// Chamfer distance to the nearest pixel outside `m` (bbox-local, padded so the border counts as outside).
function distance(m: Uint8Array, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = m[i] ? 1e9 : 0;
  const S = Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 1);
        if (x > 0) v = Math.min(v, d[i - w - 1] + S);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + S);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 1);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + S);
        if (x > 0) v = Math.min(v, d[i + w - 1] + S);
      }
      d[i] = v;
    }
  }
  return d;
}

export interface Region {
  px: number[]; // global pixel indices
  color: RGB;
}

function regionsOf(rgba: Uint8ClampedArray, label: Uint8Array, centers: RGB[], bg: RGB | null): Region[] {
  const seen = new Uint8Array(W * H);
  const out: Region[] = [];
  const skip = centers.map((c) => bg !== null && Math.hypot(c[0] - bg[0], c[1] - bg[1], c[2] - bg[2]) < BG_DIST);
  for (let s = 0; s < W * H; s++) {
    if (seen[s] || skip[label[s]]) continue;
    const lab = label[s];
    const px: number[] = [s];
    seen[s] = 1;
    for (let qh = 0; qh < px.length; qh++) {
      const i = px[qh];
      const x = i % W;
      const y = (i / W) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx;
          if (!seen[j] && label[j] === lab) { seen[j] = 1; px.push(j); }
        }
      }
    }
    if (px.length < MIN_AREA) continue;
    let r = 0, g = 0, b = 0;
    for (const i of px) { r += rgba[i * 4]; g += rgba[i * 4 + 1]; b += rgba[i * 4 + 2]; }
    out.push({ px, color: [r / px.length, g / px.length, b / px.length] });
  }
  return out.sort((a, b) => b.px.length - a.px.length);
}

// Serpentine strokes covering the part of the region in `rem` whose centreline stays `inset` from its edge.
function serpentine(
  box: { x0: number; y0: number; w: number; h: number },
  dist: Float32Array,
  rem: Uint8Array,
  d: number,
  color: string,
  size: number,
  insetFrac: number,
): Stroke[] {
  const { x0, y0, w, h } = box;
  const inset = Math.max(0.5, insetFrac * d);
  const s = Math.max(MIN_SPACING_PX, 0.65 * d);
  type Chain = { pts: number[]; lastRow: number; lastX: number };
  const done: Chain[] = [];
  let open: Chain[] = [];
  let row = 0;
  for (let yf = 0; yf < h; yf += s, row++) {
    const y = Math.min(h - 1, Math.round(yf));
    const runs: [number, number][] = [];
    let a = -1;
    for (let x = 0; x <= w; x++) {
      const on = x < w && rem[y * w + x] && dist[y * w + x] >= inset;
      if (on && a < 0) a = x;
      if (!on && a >= 0) { runs.push([a, x - 1]); a = -1; }
    }
    const next: Chain[] = [];
    const used = new Set<Chain>();
    for (const [ra, rb] of runs) {
      let host: Chain | undefined;
      for (const c of open) if (!used.has(c) && c.lastX >= ra - s && c.lastX <= rb + s) { host = c; break; }
      const [p, q] = host && Math.abs(host.lastX - ra) > Math.abs(host.lastX - rb) ? [rb, ra] : [ra, rb];
      const long = Math.abs(q - p) >= MIN_SPACING_PX;
      if (host) {
        used.add(host);
        host.pts.push(p + 0.5 + x0, y + 0.5 + y0);
        if (long) host.pts.push(q + 0.5 + x0, y + 0.5 + y0);
        host.lastRow = row;
        host.lastX = long ? q : p;
        next.push(host);
      } else {
        const c: Chain = { pts: [p + 0.5 + x0, y + 0.5 + y0], lastRow: row, lastX: long ? q : p };
        if (long) c.pts.push(q + 0.5 + x0, y + 0.5 + y0);
        next.push(c);
      }
    }
    for (const c of open) if (!used.has(c)) done.push(c);
    open = next;
  }
  done.push(...open);
  const out: Stroke[] = [];
  for (const c of done) {
    for (let i = 0; i < c.pts.length / 2; i += MAX_POINTS - 1) {
      const part = c.pts.slice(i * 2, Math.min(c.pts.length, (i + MAX_POINTS) * 2));
      const flat: number[] = [];
      for (let k = 0; k < part.length; k += 2) flat.push(norm(part[k], W), norm(part[k + 1], H));
      out.push({ kind: "stroke", color, size, pts: flat });
    }
  }
  return out;
}

export interface RegionOpts {
  budget: number;
  ladder: readonly number[]; // brush z values, descending
  bg: RGB | null;
}

// `coarse` scales the brush width up so the result fits the budget.
function build(regs: Region[], ladder: readonly number[], coarse: number, insetFrac: number): Stroke[] {
  const out: Stroke[] = [];
  for (const reg of regs) {
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (const i of reg.px) {
      const x = i % W;
      const y = (i / W) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    const w = x1 - x0 + 3;
    const h = y1 - y0 + 3;
    const box = { x0: x0 - 1, y0: y0 - 1, w, h };
    const mask = new Uint8Array(w * h);
    for (const i of reg.px) mask[(((i / W) | 0) - box.y0) * w + (i % W) - box.x0] = 1;
    const dist = distance(mask, w, h);
    const ds: number[] = [];
    for (const i of reg.px) ds.push(dist[(((i / W) | 0) - box.y0) * w + (i % W) - box.x0]);
    ds.sort((a, b) => a - b);
    const typical = ds[Math.floor(0.6 * ds.length)];
    const color = hex(Math.round(reg.color[0]), Math.round(reg.color[1]), Math.round(reg.color[2]));
    if (ds[ds.length - 1] < THIN_R) {
      const full = new Uint8Array(W * H);
      for (const i of reg.px) full[i] = 1;
      const lines = maskToPolylines(full, 6);
      let len = 0;
      for (const pl of lines) for (let k = 2; k < pl.length; k += 2) len += Math.hypot(pl[k] - pl[k - 2], pl[k + 1] - pl[k - 1]);
      const wpx = Math.max(1.25, reg.px.length / Math.max(1, len));
      const want = (wpx / W) * 1000;
      const z = ladder.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
      for (const pl of lines) {
        const pts: number[] = [];
        for (let k = 0; k < pl.length; k += 2) pts.push(norm(pl[k] + 0.5, W), norm(pl[k + 1] + 0.5, H));
        out.push({ kind: "stroke", color, size: z / 1000, pts });
      }
      continue;
    }
    const rem = mask.slice();
    const total = reg.px.length;
    let left = total;
    // largest brush that fits the region's typical thickness, then smaller ones for what is left
    let li = ladder.findIndex((z) => rasterWidth(z / 1000) <= 2 * typical * coarse);
    if (li < 0) li = ladder.length - 1;
    for (; li < ladder.length && left > LEFTOVER * total; li++) {
      const size = ladder[li] / 1000;
      const d = rasterWidth(size);
      const strokes = serpentine(box, dist, rem, d, color, size, insetFrac);
      if (strokes.length === 0) continue;
      out.push(...strokes);
      // mark covered: centreline footprint is approximated by erasing a d-wide band around the stroke polylines
      for (const st of strokes) {
        for (let k = 0; k < Math.max(1, st.pts.length / 2 - 1); k++) {
          const ax = st.pts[k * 2] * W - 0.5 - box.x0;
          const ay = st.pts[k * 2 + 1] * H - 0.5 - box.y0;
          const bx = st.pts.length > 2 ? st.pts[k * 2 + 2] * W - 0.5 - box.x0 : ax;
          const by = st.pts.length > 2 ? st.pts[k * 2 + 3] * H - 0.5 - box.y0 : ay;
          const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
          for (let t = 0; t <= steps; t++) {
            const cx = ax + ((bx - ax) * t) / steps;
            const cy = ay + ((by - ay) * t) / steps;
            const r = d / 2;
            for (let yy = Math.max(0, Math.floor(cy - r)); yy <= Math.min(h - 1, Math.ceil(cy + r)); yy++) {
              for (let xx = Math.max(0, Math.floor(cx - r)); xx <= Math.min(w - 1, Math.ceil(cx + r)); xx++) {
                if ((xx - cx) ** 2 + (yy - cy) ** 2 <= r * r) rem[yy * w + xx] = 0;
              }
            }
          }
        }
      }
      left = 0;
      for (let i = 0; i < w * h; i++) left += rem[i];
    }
  }
  return out;
}

// Fills `regs` (kept in the given paint order) with at most `budget` strokes: widen the brushes first,
// then drop the smallest regions.
export function fitRegions(regs: Region[], ladder: readonly number[], budget: number, insetFrac = 0.3): Stroke[] {
  let keep = regs;
  for (;;) {
    for (let coarse = 1; coarse < 8; coarse *= 1.25) {
      const out = build(keep, ladder, coarse, insetFrac);
      if (out.length <= budget) return out;
    }
    if (keep.length <= 1) return [];
    const sorted = keep.map((r, i) => [r.px.length, i] as const).sort((a, b) => a[0] - b[0]);
    const drop = new Set(sorted.slice(0, Math.max(1, Math.floor(keep.length * 0.1))).map((e) => e[1]));
    keep = keep.filter((_, i) => !drop.has(i));
  }
}

export function fillRegions(rgba: Uint8ClampedArray, o: RegionOpts): Stroke[] {
  if (o.budget <= 0 || o.ladder.length === 0) return [];
  const { centers, label: raw } = kmeans(rgba);
  fillUnderInk(rgba, raw);
  const label = majority(raw);
  return fitRegions(regionsOf(rgba, label, centers, o.bg), o.ladder, o.budget);
}

import { GRID_H, GRID_W, hex, type Size, type Stroke } from "./strokes";

export interface ColorOpts {
  colors: number;
  bg: [number, number, number] | null;
  budget: number;
}

const LW = GRID_W / 2; // 180
const LH = GRID_H / 2; // 225
const ASPECT = GRID_H / GRID_W; // 1.25 canvas heights in widths
const SKIP_BG_DIST2 = 40 * 40;

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function d2(a: number[], r: number, g: number, b: number): number {
  const x = a[0] - r, y = a[1] - g, z = a[2] - b;
  return x * x + y * y + z * z;
}

function kmeans(rgba: Uint8ClampedArray, k: number): number[][] {
  const total = GRID_W * GRID_H;
  const stride = Math.max(1, Math.ceil(total / 10000));
  const px: number[] = [];
  for (let i = 0; i < total; i += stride) px.push(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  const n = px.length / 3;
  const rnd = mulberry32(1);
  // k-means++ init
  const centers: number[][] = [];
  const first = Math.floor(rnd() * n);
  centers.push([px[first * 3], px[first * 3 + 1], px[first * 3 + 2]]);
  const dist = new Float64Array(n).fill(Infinity);
  while (centers.length < k) {
    const c = centers[centers.length - 1];
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const d = d2(c, px[i * 3], px[i * 3 + 1], px[i * 3 + 2]);
      if (d < dist[i]) dist[i] = d;
      sum += dist[i];
    }
    if (sum === 0) break; // fewer distinct colors than k
    let t = rnd() * sum;
    let pick = n - 1;
    for (let i = 0; i < n; i++) {
      t -= dist[i];
      if (t <= 0) { pick = i; break; }
    }
    centers.push([px[pick * 3], px[pick * 3 + 1], px[pick * 3 + 2]]);
  }
  const kk = centers.length;
  const lab = new Int32Array(n);
  for (let it = 0; it < 12; it++) {
    const sums = Array.from({ length: kk }, () => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < kk; c++) {
        const d = d2(centers[c], px[i * 3], px[i * 3 + 1], px[i * 3 + 2]);
        if (d < bd) { bd = d; best = c; }
      }
      lab[i] = best;
      const s = sums[best];
      s[0] += px[i * 3]; s[1] += px[i * 3 + 1]; s[2] += px[i * 3 + 2]; s[3]++;
    }
    for (let c = 0; c < kk; c++) {
      const s = sums[c];
      if (s[3]) centers[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
    }
  }
  return centers.map((c) => c.map(Math.round));
}

function labelGrid(rgba: Uint8ClampedArray, centers: number[][]): Uint8Array {
  const g = new Uint8Array(LW * LH);
  for (let y = 0; y < LH; y++) {
    for (let x = 0; x < LW; x++) {
      let r = 0, gg = 0, b = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const o = ((y * 2 + dy) * GRID_W + x * 2 + dx) * 4;
          r += rgba[o]; gg += rgba[o + 1]; b += rgba[o + 2];
        }
      }
      r /= 4; gg /= 4; b /= 4;
      let best = 0, bd = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const d = d2(centers[c], r, gg, b);
        if (d < bd) { bd = d; best = c; }
      }
      g[y * LW + x] = best;
    }
  }
  // 3x3 mode filter
  const out = new Uint8Array(g);
  const cnt = new Uint8Array(centers.length);
  for (let y = 0; y < LH; y++) {
    for (let x = 0; x < LW; x++) {
      cnt.fill(0);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = Math.min(LH - 1, Math.max(0, y + dy));
          const xx = Math.min(LW - 1, Math.max(0, x + dx));
          cnt[g[yy * LW + xx]]++;
        }
      }
      let best = g[y * LW + x];
      for (let c = 0; c < cnt.length; c++) if (cnt[c] > cnt[best]) best = c;
      out[y * LW + x] = best;
    }
  }
  return out;
}

interface Run { label: number; x0: number; x1: number } // x1 exclusive, label-grid columns

function rowRuns(row: Uint8Array, minRun: number): Run[] {
  let runs: Run[] = [];
  let s = 0;
  for (let x = 1; x <= LW; x++) {
    if (x === LW || row[x] !== row[s]) {
      runs.push({ label: row[s], x0: s, x1: x });
      s = x;
    }
  }
  // absorb short runs into the left neighbor (first run: into the right neighbor)
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.x1 - r.x0 >= minRun) continue;
    if (i > 0) r.label = runs[i - 1].label;
    else if (runs.length > 1) r.label = runs[1].label;
  }
  const merged: Run[] = [];
  for (const r of runs) {
    const l = merged[merged.length - 1];
    if (l && l.label === r.label) l.x1 = r.x1;
    else merged.push({ ...r });
  }
  return merged;
}

interface Cand { stroke: Stroke; len: number }

function paint(grid: Uint8Array, order: number[], hexes: string[], skip: Set<number>, s: Size, minRun: number): Cand[][] {
  const pitch = 0.9 * s;
  const rows = Math.ceil(ASPECT / pitch);
  const perColor = new Map<number, Cand[]>();
  for (let r = 0; r < rows; r++) {
    const y = (r + 0.5) / rows;
    const gy = Math.min(LH - 1, Math.floor(y * LH));
    const yy = Math.round(y * 10000) / 10000;
    for (const run of rowRuns(grid.subarray(gy * LW, gy * LW + LW), minRun)) {
      if (skip.has(run.label)) continue;
      const xa = run.x0 / LW;
      const xb = run.x1 / LW;
      const len = xb - xa;
      const pts =
        len <= s
          ? [(xa + xb) / 2, yy]
          : [xa + s / 2, yy, xb - s / 2, yy];
      const stroke: Stroke = {
        kind: "stroke",
        color: hexes[run.label],
        size: s,
        pts: pts.map((v, i) => (i % 2 === 0 ? Math.round(v * 10000) / 10000 : v)),
      };
      let l = perColor.get(run.label);
      if (!l) perColor.set(run.label, (l = []));
      l.push({ stroke, len });
    }
  }
  return order.filter((c) => perColor.has(c)).map((c) => perColor.get(c)!);
}

export function paintColors(rgba: Uint8ClampedArray, opts: ColorOpts): Stroke[] {
  const centers = kmeans(rgba, Math.max(2, opts.colors));
  const grid = labelGrid(rgba, centers);
  const counts = new Array(centers.length).fill(0);
  for (let i = 0; i < grid.length; i++) counts[grid[i]]++;
  if (counts.filter((c) => c > 0).length <= 1) return [];
  const order = centers.map((_, i) => i).filter((i) => counts[i] > 0).sort((a, b) => counts[b] - counts[a]);
  const hexes = centers.map((c) => hex(c[0], c[1], c[2]));
  const skip = new Set<number>();
  if (opts.bg) {
    const [r, g, b] = opts.bg;
    for (const i of order) if (d2(centers[i], r, g, b) <= SKIP_BG_DIST2) skip.add(i);
  }
  const total = (groups: Cand[][]) => groups.reduce((a, g) => a + g.length, 0);

  let groups: Cand[][] = [];
  for (const s of [0.022, 0.036, 0.056] as Size[]) {
    groups = paint(grid, order, hexes, skip, s, 3);
    if (total(groups) <= opts.budget) break;
  }
  for (let minRun = 5; total(groups) > opts.budget && minRun <= 41; minRun += 2) {
    groups = paint(grid, order, hexes, skip, 0.056, minRun);
  }
  if (total(groups) > opts.budget) {
    const all = groups.flat().sort((a, b) => b.len - a.len).slice(0, opts.budget);
    const keep = new Set(all);
    groups = groups.map((g) => g.filter((c) => keep.has(c)));
  }
  return groups.flat().map((c) => c.stroke);
}

import { GRID_H, GRID_W, MAX_POINTS, MIN_SPACING_PX } from "./strokes";

export interface LineOpts {
  detail: number; // fraction of pixels treated as strong edges (default 0.06)
  minLen: number; // min polyline pixel count (default 12)
}

const W = GRID_W;
const H = GRID_H;
const N8: readonly (readonly [number, number])[] = [
  [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0],
];

export function gaussBlur(src: Float32Array, sigma: number, radius: number): Float32Array {
  const k = new Float32Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    k[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
    sum += k[i + radius];
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let a = 0;
      for (let i = -radius; i <= radius; i++) {
        const xx = Math.min(W - 1, Math.max(0, x + i));
        a += src[y * W + xx] * k[i + radius];
      }
      tmp[y * W + x] = a;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let a = 0;
      for (let i = -radius; i <= radius; i++) {
        const yy = Math.min(H - 1, Math.max(0, y + i));
        a += tmp[yy * W + x] * k[i + radius];
      }
      out[y * W + x] = a;
    }
  }
  return out;
}

export function cannyMask(rgba: Uint8ClampedArray, detail: number): Uint8Array {
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  const g = gaussBlur(gray, 1.4, 4);
  const mag = new Float32Array(W * H);
  const dir = new Uint8Array(W * H); // 0:(1,0) 1:(1,1) 2:(0,1) 3:(-1,1)
  let maxMag = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx =
        -g[i - W - 1] + g[i - W + 1] - 2 * g[i - 1] + 2 * g[i + 1] - g[i + W - 1] + g[i + W + 1];
      const gy =
        -g[i - W - 1] - 2 * g[i - W] - g[i - W + 1] + g[i + W - 1] + 2 * g[i + W] + g[i + W + 1];
      const m = Math.hypot(gx, gy);
      mag[i] = m;
      if (m > maxMag) maxMag = m;
      let a = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (a < 0) a += 180;
      dir[i] = a < 22.5 || a >= 157.5 ? 0 : a < 67.5 ? 1 : a < 112.5 ? 2 : 3;
    }
  }
  if (maxMag === 0) return new Uint8Array(W * H);

  // non-max suppression
  const nms = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const m = mag[i];
      if (m <= 0) continue;
      const d = dir[i];
      const o = d === 0 ? 1 : d === 1 ? W + 1 : d === 2 ? W : W - 1;
      if (m >= mag[i + o] && m >= mag[i - o]) nms[i] = 1;
    }
  }

  // thresholds from percentile over ALL pixels
  const BINS = 1024;
  const hist = new Uint32Array(BINS);
  for (let i = 0; i < W * H; i++) hist[Math.min(BINS - 1, Math.floor((mag[i] / maxMag) * BINS))]++;
  const want = Math.max(1, Math.floor(detail * W * H));
  let acc = 0;
  let bin = BINS - 1;
  for (; bin > 0; bin--) {
    acc += hist[bin];
    if (acc >= want) break;
  }
  const high = (bin / BINS) * maxMag;
  const low = 0.4 * high;

  // hysteresis
  const keep = new Uint8Array(W * H);
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (nms[i] && mag[i] >= high && mag[i] > 0) {
      keep[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W;
    const y = (i / W) | 0;
    for (const [dx, dy] of N8) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const j = yy * W + xx;
      if (!keep[j] && nms[j] && mag[j] >= low) {
        keep[j] = 1;
        stack.push(j);
      }
    }
  }
  return keep;
}

// Zhang–Suen thinning; mask has 1px zero border guaranteed by cannyMask.
export function thin(m: Uint8Array): void {
  const del: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const i = y * W + x;
          if (!m[i]) continue;
          const p2 = m[i - W], p3 = m[i - W + 1], p4 = m[i + 1], p5 = m[i + W + 1];
          const p6 = m[i + W], p7 = m[i + W - 1], p8 = m[i - 1], p9 = m[i - W - 1];
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          const A =
            (p2 === 0 && p3 === 1 ? 1 : 0) + (p3 === 0 && p4 === 1 ? 1 : 0) +
            (p4 === 0 && p5 === 1 ? 1 : 0) + (p5 === 0 && p6 === 1 ? 1 : 0) +
            (p6 === 0 && p7 === 1 ? 1 : 0) + (p7 === 0 && p8 === 1 ? 1 : 0) +
            (p8 === 0 && p9 === 1 ? 1 : 0) + (p9 === 0 && p2 === 1 ? 1 : 0);
          if (A !== 1) continue;
          if (pass === 0) {
            if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
          }
          del.push(i);
        }
      }
      if (del.length) changed = true;
      for (const i of del) m[i] = 0;
    }
  }
}

// Remove "staircase" pixels: p with an L of 4-neighbours (e.g. N and W) and nothing on the opposite
// side (S, E, SE) is redundant — N and W are already 8-adjacent. Without this, such pixels read as
// degree-3 junctions and chop every diagonal into tiny fragments.
export function deStair(m: Uint8Array): void {
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!m[i]) continue;
        const N = m[i - W], S = m[i + W], E = m[i + 1], Wn = m[i - 1];
        const NE = m[i - W + 1], NW = m[i - W - 1], SE = m[i + W + 1], SW = m[i + W - 1];
        if ((N && Wn && !S && !E && !SE) || (N && E && !S && !Wn && !SW) ||
            (S && Wn && !N && !E && !NE) || (S && E && !N && !Wn && !NW)) {
          m[i] = 0;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
}

function degreeOf(m: Uint8Array, i: number): number {
  const x = i % W;
  const y = (i / W) | 0;
  let d = 0;
  for (const [dx, dy] of N8) {
    const xx = x + dx;
    const yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    if (m[yy * W + xx]) d++;
  }
  return d;
}

function neighbors(m: Uint8Array, i: number): number[] {
  const x = i % W;
  const y = (i / W) | 0;
  const r: number[] = [];
  for (const [dx, dy] of N8) {
    const xx = x + dx;
    const yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    const j = yy * W + xx;
    if (m[j]) r.push(j);
  }
  return r;
}

export function trace(m: Uint8Array): number[][] {
  const deg = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (m[i]) deg[i] = degreeOf(m, i);
  const visited = new Uint8Array(W * H);
  const paths: number[][] = [];

  const walk = (start: number, first: number): number[] => {
    const path = [start, first];
    let prev = start;
    let cur = first;
    while (deg[cur] === 2) {
      visited[cur] = 1;
      const nb = neighbors(m, cur);
      const next = nb[0] === prev ? nb[1] : nb[0];
      if (next === undefined) break;
      if (deg[next] !== 2) {
        path.push(next);
        break;
      }
      if (visited[next]) break;
      path.push(next);
      prev = cur;
      cur = next;
    }
    return path;
  };

  for (let i = 0; i < W * H; i++) {
    if (!m[i] || deg[i] === 2 || deg[i] === 0) continue;
    for (const n of neighbors(m, i)) {
      if (deg[n] === 2) {
        if (visited[n]) continue;
        paths.push(walk(i, n));
      } else if (i < n) {
        paths.push([i, n]);
      }
    }
  }
  // pure loops
  for (let i = 0; i < W * H; i++) {
    if (!m[i] || visited[i] || deg[i] !== 2) continue;
    const nb = neighbors(m, i);
    visited[i] = 1;
    const path = [i];
    let prev = i;
    let cur = nb[0];
    while (cur !== i && cur !== undefined && !visited[cur]) {
      visited[cur] = 1;
      path.push(cur);
      const nn = neighbors(m, cur);
      const next = nn[0] === prev ? nn[1] : nn[0];
      prev = cur;
      cur = next;
    }
    path.push(i);
    paths.push(path);
  }
  return paths;
}

function pathLen(p: number[]): number {
  let s = 0;
  for (let i = 2; i < p.length; i += 2) s += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return s;
}

function douglasPeucker(p: number[], eps: number): number[] {
  const n = p.length / 2;
  if (n < 3) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const st: [number, number][] = [[0, n - 1]];
  while (st.length) {
    const [a, b] = st.pop()!;
    const ax = p[a * 2], ay = p[a * 2 + 1], bx = p[b * 2], by = p[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const L = Math.hypot(dx, dy);
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = p[i * 2], py = p[i * 2 + 1];
      const d = L === 0 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * (px - ax) - dx * (py - ay)) / L;
      if (d > best) { best = d; bi = i; }
    }
    if (best > eps) {
      keep[bi] = 1;
      st.push([a, bi], [bi, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i * 2], p[i * 2 + 1]);
  return out;
}

function spacing(p: number[], minDist: number): number[] {
  const out: number[] = [p[0], p[1]];
  const n = p.length / 2;
  for (let i = 1; i < n - 1; i++) {
    if (Math.hypot(p[i * 2] - out[out.length - 2], p[i * 2 + 1] - out[out.length - 1]) >= minDist) out.push(p[i * 2], p[i * 2 + 1]);
  }
  if (n > 1) {
    const lx = p[(n - 1) * 2], ly = p[(n - 1) * 2 + 1];
    if (out.length > 2 && Math.hypot(lx - out[out.length - 2], ly - out[out.length - 1]) < minDist) out.length -= 2;
    out.push(lx, ly);
  }
  return out;
}

// Skeleton of a binary mask as simplified polylines (grid px), longest first. Consumes `mask`.
export function maskToPolylines(mask: Uint8Array, minLen = 12): number[][] {
  thin(mask);
  deStair(mask);
  const raw = trace(mask);
  const res: { len: number; pts: number[] }[] = [];
  for (const idx of raw) {
    if (idx.length < minLen) continue;
    const px: number[] = [];
    for (const i of idx) px.push(i % W, (i / W) | 0);
    const len = pathLen(px);
    const simp = spacing(douglasPeucker(px, 1.0), MIN_SPACING_PX);
    for (let s = 0; s < simp.length / 2; s += MAX_POINTS - 1) {
      const chunk = simp.slice(s * 2, Math.min(simp.length / 2, s + MAX_POINTS) * 2);
      if (chunk.length >= 4) res.push({ len: len * (chunk.length / simp.length), pts: chunk });
    }
  }
  res.sort((a, b) => b.len - a.len);
  return res.map((r) => r.pts);
}

export function extractLines(rgba: Uint8ClampedArray, opts: Partial<LineOpts> = {}): number[][] {
  return maskToPolylines(cannyMask(rgba, opts.detail ?? 0.06), opts.minLen ?? 12);
}

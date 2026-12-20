// Turn parsed SVG shapes into strokes: each visible part of a filled shape is filled with in-bounds
// serpentines (z-order respected), stroked paths become pen lines drawn on top.
import { fitRegions, type Region } from "./regions";
import type { Shape, SvgDoc } from "./svg";
import { GRID_H, GRID_W, MAX_POINTS, MIN_SPACING_PX, hex, norm, type Stroke } from "./strokes";

const W = GRID_W;
const H = GRID_H;
const MIN_AREA = 12; // px; smaller visible bits are dropped
const INSET = 0.28; // brush centre this far (x brush width) inside the shape: outlines hide the rest
const LINE_SHARE = 0.3; // at most this share of the budget goes to pen lines

export interface SvgDrawOpts {
  budget: number;
  ladder: readonly number[]; // brush z values, descending
  bg: [number, number, number] | null;
  fit: "contain" | "cover";
  crop: "auto" | "none";
}

interface Mapped {
  shape: Shape;
  subs: number[][]; // grid px
  scale: number;
}

function extent(shapes: Shape[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of shapes) {
    const pad = s.stroke ? s.strokeWidth / 2 : 0;
    for (const sub of s.subs) {
      for (let i = 0; i < sub.length; i += 2) {
        x0 = Math.min(x0, sub[i] - pad); x1 = Math.max(x1, sub[i] + pad);
        y0 = Math.min(y0, sub[i + 1] - pad); y1 = Math.max(y1, sub[i + 1] + pad);
      }
    }
  }
  return [x0, y0, x1 - x0, y1 - y0];
}

// Scanline fill with 2x2 subsamples; a pixel is set when at least two of four samples are inside.
function rasterize(subs: number[][], evenOdd: boolean): Uint8Array {
  const hits = new Uint8Array(W * H);
  const edges: [number, number, number, number][] = [];
  let minY = Infinity, maxY = -Infinity;
  for (const sub of subs) {
    const n = sub.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const e: [number, number, number, number] = [sub[i * 2], sub[i * 2 + 1], sub[j * 2], sub[j * 2 + 1]];
      if (e[1] !== e[3]) { edges.push(e); minY = Math.min(minY, e[1], e[3]); maxY = Math.max(maxY, e[1], e[3]); }
    }
  }
  for (let sy = Math.max(0, Math.floor(minY * 2)); sy <= Math.min(H * 2 - 1, Math.ceil(maxY * 2)); sy++) {
    const y = (sy + 0.5) / 2;
    const xs: [number, number][] = [];
    for (const [ax, ay, bx, by] of edges) {
      if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push([ax + ((y - ay) / (by - ay)) * (bx - ax), by > ay ? 1 : -1]);
    }
    xs.sort((a, b) => a[0] - b[0]);
    let wind = 0;
    for (let k = 0; k + 1 < xs.length; k++) {
      wind += xs[k][1];
      if (!(evenOdd ? (k + 1) % 2 === 1 : wind !== 0)) continue;
      const [xa, xb] = [xs[k][0], xs[k + 1][0]];
      const row = (sy >> 1) * W;
      for (let sx = Math.max(0, Math.ceil(xa * 2 - 0.5)); sx <= Math.min(W * 2 - 1, Math.floor(xb * 2 - 0.5)); sx++) hits[row + (sx >> 1)]++;
    }
  }
  return hits.map((v) => (v >= 2 ? 1 : 0));
}

function components(mask: Uint8Array, color: [number, number, number]): Region[] {
  const seen = new Uint8Array(W * H);
  const out: Region[] = [];
  for (let s = 0; s < W * H; s++) {
    if (!mask[s] || seen[s]) continue;
    const px = [s];
    seen[s] = 1;
    for (let qh = 0; qh < px.length; qh++) {
      const i = px[qh];
      const x = i % W;
      const y = (i / W) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx;
          if (mask[j] && !seen[j]) { seen[j] = 1; px.push(j); }
        }
      }
    }
    if (px.length >= MIN_AREA) out.push({ px, color });
  }
  return out;
}

function penLine(m: Mapped, sub: number[], closed: boolean, ladder: readonly number[], color: string): Stroke[] {
  const pts: number[] = [];
  const push = (x: number, y: number) => {
    const n = pts.length;
    if (n >= 2 && Math.hypot(x - pts[n - 2], y - pts[n - 1]) < MIN_SPACING_PX) return;
    pts.push(x, y);
  };
  // the app smooths strokes, so corners need support points on both sides to stay sharp
  const n = sub.length / 2;
  const cnt = closed ? n + 1 : n;
  const at = (i: number): [number, number] => [sub[(i % n) * 2], sub[(i % n) * 2 + 1]];
  push(...at(0));
  for (let i = 1; i < cnt; i++) {
    const [ax, ay] = at(i - 1);
    const [bx, by] = at(i);
    const len = Math.hypot(bx - ax, by - ay);
    const k = Math.floor(len / 8);
    for (let j = 1; j <= k; j++) push(ax + ((bx - ax) * j) / (k + 1), ay + ((by - ay) * j) / (k + 1));
    if (len > 0 && i < cnt - 1 || closed) {
      const [cx, cy] = at(i + 1);
      const l2 = Math.hypot(cx - bx, cy - by);
      const cos = len && l2 ? ((bx - ax) * (cx - bx) + (by - ay) * (cy - by)) / (len * l2) : 1;
      if (cos < 0.7 && len > 8 && l2 > 8) {
        push(bx - ((bx - ax) / len) * 4.5, by - ((by - ay) / len) * 4.5);
        push(bx, by);
        push(bx + ((cx - bx) / l2) * 4.5, by + ((cy - by) / l2) * 4.5);
        continue;
      }
    }
    push(bx, by);
  }
  if (pts.length < 4) return [];
  const want = ((m.shape.strokeWidth * m.scale) / W) * 1000;
  const z = ladder.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
  const out: Stroke[] = [];
  for (let s = 0; s < pts.length / 2; s += MAX_POINTS - 1) {
    const part = pts.slice(s * 2, Math.min(pts.length / 2, s + MAX_POINTS) * 2);
    if (part.length < 4) continue;
    const flat: number[] = [];
    for (let k = 0; k < part.length; k += 2) flat.push(norm(part[k], W), norm(part[k + 1], H));
    out.push({ kind: "stroke", color, size: z / 1000, pts: flat });
  }
  return out;
}

export function svgStrokes(doc: SvgDoc, o: SvgDrawOpts): Stroke[] {
  const [bx, by, bw, bh] = o.crop === "auto" ? (() => {
    const [x, y, w, h] = extent(doc.shapes);
    const m = 0.03 * Math.max(w, h);
    return [x - m, y - m, w + 2 * m, h + 2 * m] as const;
  })() : doc.box;
  const scale = o.fit === "contain" ? Math.min(W / bw, H / bh) : Math.max(W / bw, H / bh);
  const ox = (W - bw * scale) / 2 - bx * scale;
  const oy = (H - bh * scale) / 2 - by * scale;
  const mapped: Mapped[] = doc.shapes.map((shape) => ({
    shape,
    scale,
    subs: shape.subs.map((s) => s.map((v, i) => (i % 2 ? v * scale + oy : v * scale + ox))),
  }));

  // visible fills, painted back to front, found front to back
  const covered = new Uint8Array(W * H);
  const fills: Region[][] = new Array(mapped.length).fill(null).map(() => []);
  for (let i = mapped.length - 1; i >= 0; i--) {
    const { shape, subs } = mapped[i];
    if (!shape.fill) continue;
    const mask = rasterize(subs, shape.evenOdd);
    const vis = mask.map((v, k) => (v && !covered[k] ? 1 : 0));
    if (shape.opaque) for (let k = 0; k < W * H; k++) if (mask[k]) covered[k] = 1;
    fills[i] = components(vis, shape.fill);
  }
  const regions = fills.flat();

  // pen lines for stroked paths
  const lines: Stroke[] = [];
  for (const m of mapped) {
    if (!m.shape.stroke) continue;
    const color = hex(...m.shape.stroke);
    m.subs.forEach((sub, k) => lines.push(...penLine(m, sub, m.shape.closed[k], o.ladder, color)));
  }
  const lineCap = Math.floor(LINE_SHARE * o.budget);
  if (lines.length > lineCap) {
    const len = (s: Stroke) => s.pts.length;
    const keep = new Set([...lines].sort((a, b) => len(b) - len(a)).slice(0, lineCap));
    lines.splice(0, lines.length, ...lines.filter((s) => keep.has(s)));
  }

  const out = fitRegions(regions, o.ladder, o.budget - lines.length, INSET);
  return [...out, ...lines];
}

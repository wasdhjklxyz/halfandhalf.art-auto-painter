import { paintPicture } from "./paint";
import { fillRegions } from "./regions";
import { extractInk } from "./ink";
import { extractLines } from "./lines";
import {
  FREE_Z, GRID_H, GRID_W, MAX_POINTS, MAX_TOTAL, UI_Z, hex, nearestUiZ, norm, parseHex, zOf, type Stroke,
} from "./strokes";

export interface VectorizeOpts {
  style: "both" | "lines" | "color";
  detail: number;
  bg: "auto" | "none" | string;
  lineZ: number; // line pen, thousandths of canvas width
  lineColor: string;
  maxStrokes: number;
  minZ: number;
  maxZ: number;
  sizes: "free" | "ui";
  flat: boolean;
}

export const DEFAULTS: VectorizeOpts = {
  style: "color",
  detail: 0.06,
  bg: "auto",
  lineZ: 6,
  lineColor: "#1A120B",
  maxStrokes: MAX_TOTAL,
  minZ: 4,
  maxZ: 56,
  sizes: "free",
  flat: false,
};

export function assertInvariants(strokes: Stroke[]): void {
  if (strokes.length > 400) throw new Error(`invariant: ${strokes.length} strokes > 400`);
  for (const [i, s] of strokes.entries()) {
    if (s.pts.length < 2 || s.pts.length % 2) throw new Error(`invariant: stroke ${i} has ${s.pts.length} coords`);
    if (s.pts.length / 2 > MAX_POINTS) throw new Error(`invariant: stroke ${i} has > ${MAX_POINTS} points`);
    if (s.kind === "fill") {
      if (i !== 0) throw new Error(`invariant: fill at index ${i}`);
      if (s.size !== 0) throw new Error(`invariant: fill size ${s.size}`);
    } else {
      const z = zOf(s.size);
      if (z < 1 || z > 200 || Math.abs(s.size * 1000 - z) >= 1e-9) throw new Error(`invariant: stroke ${i} bad size ${s.size}`);
    }
    if (!/^#[0-9A-F]{6}$/.test(s.color)) throw new Error(`invariant: stroke ${i} bad color ${s.color}`);
    for (const v of s.pts) if (!(v >= 0 && v <= 1)) throw new Error(`invariant: stroke ${i} coord ${v} out of range`);
  }
}

export function vectorize(
  rgba: Uint8ClampedArray,
  bgMedian: [number, number, number],
  o: Partial<VectorizeOpts> = {},
): Stroke[] {
  const opts = { ...DEFAULTS, ...o };
  let bg: [number, number, number] | null;
  if (opts.bg === "auto") bg = opts.style === "lines" ? null : bgMedian;
  else if (opts.bg === "none") bg = null;
  else bg = parseHex(opts.bg);

  const total = Math.min(opts.maxStrokes, MAX_TOTAL);
  const out: Stroke[] = [];
  let budget = total;
  if (bg) {
    out.push({ kind: "fill", color: hex(bg[0], bg[1], bg[2]), size: 0, pts: [0.5, 0.5] });
    budget--;
  }
  const ladder = (opts.sizes === "ui" ? UI_Z : FREE_Z).filter((z) => z >= opts.minZ && z <= opts.maxZ);
  if (ladder.length === 0) {
    throw new Error(`no brush size between --min-brush and --max-brush for --sizes ${opts.sizes}`);
  }
  const colorBudget = opts.style === "color" ? budget : opts.style === "both" ? Math.round(0.8 * budget) : 0;

  if (colorBudget > 0) {
    // flat mode: a clean region-fill base first, then the error-driven painter refines what is left
    const base = opts.flat ? fillRegions(rgba, { budget: colorBudget, ladder, bg }) : [];
    out.push(...base);
    // with outlines on top, the outlines carry the detail; refinement would only add dark dabs
    if (!(opts.flat && opts.style === "both")) out.push(...paintPicture(rgba, { budget: colorBudget - base.length, ladder, bg, flat: opts.flat, base }));
  }
  if (opts.style !== "color") {
    // lines get whatever the colour layer did not use
    const room = total - out.length;
    const lineSize = (opts.sizes === "ui" ? nearestUiZ(opts.lineZ) : opts.lineZ) / 1000;
    const lineColor = hex(...parseHex(opts.lineColor));
    const emit = (pl: number[]) => {
      const pts: number[] = [];
      for (let i = 0; i < pl.length; i += 2) pts.push(norm(pl[i], GRID_W), norm(pl[i + 1], GRID_H));
      out.push({ kind: "stroke", color: lineColor, size: lineSize, pts });
    };
    if (opts.flat) {
      const ink = extractInk(rgba);
      for (const pl of ink.lines) if (out.length < total) emit(pl);
      for (const d of ink.dots) {
        if (out.length >= total) break;
        const z = ladder.reduce((a, b) => (Math.abs(b - (d.width / GRID_W) * 1000) < Math.abs(a - (d.width / GRID_W) * 1000) ? b : a));
        out.push({ kind: "stroke", color: lineColor, size: z / 1000, pts: [norm(d.x, GRID_W), norm(d.y, GRID_H)] });
      }
    } else {
      for (const pl of extractLines(rgba, { detail: opts.detail }).slice(0, room)) emit(pl);
    }
  }
  assertInvariants(out);
  return out;
}

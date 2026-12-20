import { paintColors } from "./color";
import { extractLines } from "./lines";
import {
  GRID_H, GRID_W, MAX_POINTS, MAX_TOTAL, SIZES, VALID_SIZES, hex, norm, parseHex, type Stroke,
} from "./strokes";

export interface VectorizeOpts {
  style: "both" | "lines" | "color";
  colors: number;
  detail: number;
  bg: "auto" | "none" | string;
  lineSize: "fine" | "thin";
  lineColor: string;
  maxStrokes: number;
}

export const DEFAULTS: VectorizeOpts = {
  style: "both",
  colors: 8,
  detail: 0.06,
  bg: "auto",
  lineSize: "fine",
  lineColor: "#1A120B",
  maxStrokes: MAX_TOTAL,
};

export function assertInvariants(strokes: Stroke[]): void {
  if (strokes.length > 400) throw new Error(`invariant: ${strokes.length} strokes > 400`);
  for (const [i, s] of strokes.entries()) {
    if (s.pts.length < 2 || s.pts.length % 2) throw new Error(`invariant: stroke ${i} has ${s.pts.length} coords`);
    if (s.pts.length / 2 > MAX_POINTS) throw new Error(`invariant: stroke ${i} has > ${MAX_POINTS} points`);
    if (!VALID_SIZES.includes(s.size)) throw new Error(`invariant: stroke ${i} bad size ${s.size}`);
    if (s.kind === "stroke" && s.size === 0) throw new Error(`invariant: stroke ${i} size 0`);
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
  const colorBudget = opts.style === "color" ? budget : opts.style === "both" ? Math.round(0.55 * budget) : 0;

  if (colorBudget > 0) out.push(...paintColors(rgba, { colors: opts.colors, bg, budget: colorBudget }));
  if (opts.style !== "color") {
    // lines get whatever the colour layer did not use
    const room = total - out.length;
    const lineColor = hex(...parseHex(opts.lineColor));
    for (const pl of extractLines(rgba, { detail: opts.detail }).slice(0, room)) {
      const pts: number[] = [];
      for (let i = 0; i < pl.length; i += 2) pts.push(norm(pl[i], GRID_W), norm(pl[i + 1], GRID_H));
      out.push({ kind: "stroke", color: lineColor, size: SIZES[opts.lineSize], pts });
    }
  }
  assertInvariants(out);
  return out;
}

// SVG input: either parse the drawable shapes (exact fills and outlines) or rasterise with resvg.
import { Resvg } from "@resvg/resvg-js";
import { XMLParser } from "fast-xml-parser";
import svgpath from "svgpath";

type RGB = [number, number, number];
type Mat = [number, number, number, number, number, number];

export interface Shape {
  subs: number[][]; // flattened subpaths, x,y pairs in root user space
  closed: boolean[];
  fill: RGB | null;
  stroke: RGB | null;
  strokeWidth: number; // user units, after transform scale
  evenOdd: boolean;
  opaque: boolean; // fully opaque fill (can hide what is below it)
}

export interface SvgDoc {
  shapes: Shape[];
  box: [number, number, number, number]; // viewBox x, y, w, h
}

export class UnsupportedSvg extends Error {}

const NAMED: Record<string, RGB> = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], lime: [0, 255, 0], blue: [0, 0, 255],
  yellow: [255, 255, 0], orange: [255, 165, 0], gray: [128, 128, 128], grey: [128, 128, 128], brown: [165, 42, 42],
  pink: [255, 192, 203], purple: [128, 0, 128], cyan: [0, 255, 255], magenta: [255, 0, 255], navy: [0, 0, 128],
};

type Node = Record<string, unknown>;
type Style = Record<string, string>;

const num = (s: string | undefined, d: number): number => {
  const v = parseFloat(s ?? "");
  return Number.isFinite(v) ? v : d;
};

function parseTransform(t: string | undefined): Mat {
  let m: Mat = [1, 0, 0, 1, 0, 0];
  if (!t) return m;
  for (const [, name, args] of t.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const a = args.split(/[\s,]+/).filter(Boolean).map(Number);
    let n: Mat;
    if (name === "matrix") n = a as Mat;
    else if (name === "translate") n = [1, 0, 0, 1, a[0], a[1] ?? 0];
    else if (name === "scale") n = [a[0], 0, 0, a[1] ?? a[0], 0, 0];
    else if (name === "rotate") {
      const r = (a[0] * Math.PI) / 180;
      const c = Math.cos(r), s = Math.sin(r);
      const [cx, cy] = [a[1] ?? 0, a[2] ?? 0];
      n = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
    } else if (name === "skewX") n = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0];
    else if (name === "skewY") n = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0];
    else throw new UnsupportedSvg(`transform ${name}`);
    m = mul(m, n);
  }
  return m;
}

function mul(p: Mat, c: Mat): Mat {
  return [
    p[0] * c[0] + p[2] * c[1], p[1] * c[0] + p[3] * c[1],
    p[0] * c[2] + p[2] * c[3], p[1] * c[2] + p[3] * c[3],
    p[0] * c[4] + p[2] * c[5] + p[4], p[1] * c[4] + p[3] * c[5] + p[5],
  ];
}

function parseColor(v: string, grads: Map<string, RGB>): RGB | null {
  v = v.trim().toLowerCase();
  if (v === "none" || v === "transparent") return null;
  if (v === "currentcolor") return [0, 0, 0];
  const url = v.match(/^url\(\s*['"]?#([^'")\s]+)/);
  if (url) {
    const g = grads.get(url[1]);
    if (!g) throw new UnsupportedSvg(`paint ${v}`);
    return g;
  }
  let m = v.match(/^#([0-9a-f]{3})$/);
  if (m) return [...m[1]].map((c) => parseInt(c + c, 16)) as RGB;
  m = v.match(/^#([0-9a-f]{6})/);
  if (m) return [0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16)) as RGB;
  m = v.match(/^rgba?\(([^)]*)\)/);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map((x) => (x.endsWith("%") ? (parseFloat(x) * 255) / 100 : parseFloat(x)));
    return p.map((x) => Math.max(0, Math.min(255, Math.round(x)))) as RGB;
  }
  if (NAMED[v]) return NAMED[v];
  throw new UnsupportedSvg(`colour ${v}`);
}

function flatten(d: string, M: Mat, tol: number): { subs: number[][]; closed: boolean[] } {
  const subs: number[][] = [];
  const closed: boolean[] = [];
  let cur: number[] = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  const P = (px: number, py: number) => cur.push(M[0] * px + M[2] * py + M[4], M[1] * px + M[3] * py + M[5]);
  const flush = (c: boolean) => {
    if (cur.length >= 4) { subs.push(cur); closed.push(c); }
    cur = [];
  };
  const scale = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) || 1;
  const steps = (len: number) => Math.max(3, Math.min(80, Math.ceil((len * scale) / tol)));
  for (const seg of (svgpath(d).abs().unarc().unshort() as unknown as { segments: (string | number)[][] }).segments) {
    const c = seg[0] as string;
    const a = seg.slice(1) as number[];
    if (c === "M") { flush(false); x = sx = a[0]; y = sy = a[1]; P(x, y); }
    else if (c === "L") { x = a[0]; y = a[1]; P(x, y); }
    else if (c === "H") { x = a[0]; P(x, y); }
    else if (c === "V") { y = a[0]; P(x, y); }
    else if (c === "C") {
      const n = steps(Math.hypot(a[0] - x, a[1] - y) + Math.hypot(a[2] - a[0], a[3] - a[1]) + Math.hypot(a[4] - a[2], a[5] - a[3]));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        P(u * u * u * x + 3 * u * u * t * a[0] + 3 * u * t * t * a[2] + t * t * t * a[4], u * u * u * y + 3 * u * u * t * a[1] + 3 * u * t * t * a[3] + t * t * t * a[5]);
      }
      x = a[4]; y = a[5];
    } else if (c === "Q") {
      const n = steps(Math.hypot(a[0] - x, a[1] - y) + Math.hypot(a[2] - a[0], a[3] - a[1]));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        P(u * u * x + 2 * u * t * a[0] + t * t * a[2], u * u * y + 2 * u * t * a[1] + t * t * a[3]);
      }
      x = a[2]; y = a[3];
    } else if (c === "Z") { flush(true); x = sx; y = sy; P(x, y); }
  }
  flush(false);
  return { subs, closed };
}

function shapeD(tag: string, at: Style): string | null {
  const f = (k: string) => num(at[k], 0);
  if (tag === "path") return at.d ?? null;
  if (tag === "rect") {
    const [x, y, w, h] = [f("x"), f("y"), f("width"), f("height")];
    return w > 0 && h > 0 ? `M${x} ${y}H${x + w}V${y + h}H${x}Z` : null;
  }
  if (tag === "circle" || tag === "ellipse") {
    const rx = tag === "circle" ? f("r") : f("rx");
    const ry = tag === "circle" ? f("r") : f("ry");
    const [cx, cy] = [f("cx"), f("cy")];
    return rx > 0 && ry > 0 ? `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z` : null;
  }
  if (tag === "line") return `M${f("x1")} ${f("y1")}L${f("x2")} ${f("y2")}`;
  if (tag === "polyline" || tag === "polygon") {
    const p = (at.points ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
    if (p.length < 4) return null;
    let d = `M${p[0]} ${p[1]}`;
    for (let i = 2; i + 1 < p.length; i += 2) d += `L${p[i]} ${p[i + 1]}`;
    return d + (tag === "polygon" ? "Z" : "");
  }
  return null;
}

const SKIP = new Set(["defs", "title", "desc", "metadata", "linearGradient", "radialGradient", "style", "#text"]);
const BAD = new Set(["use", "image", "clipPath", "mask", "filter", "pattern", "text", "foreignObject", "switch", "symbol", "marker"]);

function kids(n: unknown): { tag: string; node: Node }[] {
  const out: { tag: string; node: Node }[] = [];
  for (const c of (Array.isArray(n) ? n : []) as Node[]) {
    const tag = Object.keys(c).find((k) => k !== ":@");
    if (tag) out.push({ tag, node: c });
  }
  return out;
}

function attrs(c: Node): Style {
  const raw = (c[":@"] ?? {}) as Record<string, string>;
  const out: Style = {};
  for (const [k, v] of Object.entries(raw)) out[k.replace(/^@_/, "")] = String(v);
  return out;
}

function stopColors(nodes: { tag: string; node: Node }[], grads: Map<string, RGB>, ids: Map<string, RGB>): void {
  for (const { tag, node } of nodes) {
    const at = attrs(node);
    if (tag === "linearGradient" || tag === "radialGradient") {
      const cols: RGB[] = [];
      for (const s of kids(node[tag])) {
        if (s.tag !== "stop") continue;
        const sa = attrs(s.node);
        const st: Style = { ...parseStyle(sa.style) };
        const c = st["stop-color"] ?? sa["stop-color"] ?? "black";
        try { const p = parseColor(c, ids); if (p) cols.push(p); } catch { /* unreadable stop: ignore */ }
      }
      if (cols.length && at.id) grads.set(at.id, [0, 1, 2].map((k) => Math.round(cols.reduce((a, c) => a + c[k], 0) / cols.length)) as RGB);
    }
    stopColors(kids(node[tag]), grads, ids);
  }
}

function parseStyle(s: string | undefined): Style {
  const out: Style = {};
  for (const part of (s ?? "").split(";")) {
    const i = part.indexOf(":");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function classRules(nodes: { tag: string; node: Node }[], rules: Map<string, Style>): void {
  for (const { tag, node } of nodes) {
    if (tag === "style") {
      const body = (node[tag] as { "#text"?: string }[]).map((t) => t["#text"] ?? "").join("");
      for (const [, sel, decl] of body.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        for (const s of sel.split(",")) {
          const m = s.trim().match(/^\.([\w-]+)$/);
          if (!m) throw new UnsupportedSvg(`css selector ${s.trim()}`);
          rules.set(m[1], { ...(rules.get(m[1]) ?? {}), ...parseStyle(decl) });
        }
      }
    } else classRules(kids(node[tag]), rules);
  }
}

export function parseSvg(text: string): SvgDoc {
  const doc = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text" }).parse(text) as Node[];
  const root = kids(doc).find((k) => k.tag === "svg");
  if (!root) throw new UnsupportedSvg("no <svg> root");
  const ra = attrs(root.node);
  const vb = ra.viewBox?.split(/[\s,]+/).map(Number);
  const box: [number, number, number, number] =
    vb && vb.length === 4 && vb.every(Number.isFinite) ? (vb as [number, number, number, number]) : [0, 0, num(ra.width, 0), num(ra.height, 0)];
  if (!(box[2] > 0 && box[3] > 0)) throw new UnsupportedSvg("no size");
  const rootKids = kids(root.node.svg);
  const grads = new Map<string, RGB>();
  stopColors(rootKids, grads, grads);
  const rules = new Map<string, Style>();
  classRules(rootKids, rules);
  const tol = Math.max(box[2], box[3]) / 300;
  const shapes: Shape[] = [];

  const walk = (nodes: { tag: string; node: Node }[], inh: Style, M: Mat, opacity: number): void => {
    for (const { tag, node } of nodes) {
      if (SKIP.has(tag) || tag.includes(":")) continue;
      if (BAD.has(tag)) throw new UnsupportedSvg(`<${tag}>`);
      const at = attrs(node);
      const own: Style = { ...at };
      for (const cl of (at.class ?? "").split(/\s+/)) Object.assign(own, rules.get(cl) ?? {});
      Object.assign(own, parseStyle(at.style));
      if (own["clip-path"] && own["clip-path"] !== "none") throw new UnsupportedSvg("clip-path");
      if (own.mask && own.mask !== "none") throw new UnsupportedSvg("mask");
      if (own.filter && own.filter !== "none") throw new UnsupportedSvg("filter");
      if (own.display === "none" || own.visibility === "hidden") continue;
      const st: Style = { ...inh };
      for (const k of ["fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity", "fill-rule"]) if (own[k] !== undefined) st[k] = own[k];
      const m = mul(M, parseTransform(at.transform));
      const op = opacity * num(own.opacity, 1);
      if (tag === "g" || tag === "a") { walk(kids(node[tag]), st, m, op); continue; }
      const d = shapeD(tag, own);
      if (!d) continue;
      const fill = parseColor(st.fill ?? "black", grads);
      const stroke = parseColor(st.stroke ?? "none", grads);
      const fo = op * num(st["fill-opacity"], 1);
      const so = op * num(st["stroke-opacity"], 1);
      if (!(fill && fo > 0.02) && !(stroke && so > 0.02)) continue;
      const { subs, closed } = flatten(d, m, tol);
      if (!subs.length) continue;
      const mix = (c: RGB, o: number): RGB => c.map((v) => Math.round(v * o + 255 * (1 - o))) as RGB;
      shapes.push({
        subs,
        closed,
        fill: fill && fo > 0.02 ? mix(fill, Math.min(1, fo)) : null,
        stroke: stroke && so > 0.02 ? mix(stroke, Math.min(1, so)) : null,
        strokeWidth: num(st["stroke-width"], 1) * (Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1),
        evenOdd: st["fill-rule"] === "evenodd",
        opaque: fo >= 0.99,
      });
    }
  };
  walk(rootKids, {}, [1, 0, 0, 1, -0, -0], 1);
  return { shapes, box };
}

// Fallback for SVGs the shape parser cannot read (gradients with masks, filters, <use>, text...).
export function rasterizeSvg(text: string, longSide = 1600): Buffer {
  const r = new Resvg(text, { background: "white", fitTo: { mode: "width", value: longSide } });
  return Buffer.from(r.render().asPng());
}

import { expect, test } from "bun:test";
import { GRID_H, GRID_W, MAX_TOTAL, parseHex } from "../src/strokes";
import { assertInvariants, vectorize } from "../src/vectorize";

function synth(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(GRID_W * GRID_H * 4).fill(255);
  const set = (x: number, y: number, r: number, g: number, b: number) => {
    const o = (y * GRID_W + x) * 4;
    px[o] = r; px[o + 1] = g; px[o + 2] = b;
  };
  for (let y = 60; y <= 200; y++) for (let x = 40; x <= 160; x++) set(x, y, 255, 0, 0);
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const d = Math.hypot(x - 260, y - 300);
      if (Math.abs(d - 70) <= 2.5) set(x, y, 0, 0, 0);
    }
  }
  return px;
}
const WHITE: [number, number, number] = [255, 255, 255];
const rgba = synth();

const toPx = (v: number, size: number) => v * size - 0.5;
const distRect = (x: number, y: number) => {
  // distance to outline of x∈[40,160], y∈[60,200]
  const dx = Math.max(40 - x, 0, x - 160);
  const dy = Math.max(60 - y, 0, y - 200);
  if (dx > 0 || dy > 0) return Math.hypot(dx, dy);
  return Math.min(x - 40, 160 - x, y - 60, 200 - y);
};

test("both: invariants hold and stays under the cap", () => {
  const s = vectorize(rgba, WHITE, { style: "both" });
  assertInvariants(s);
  expect(s.length).toBeLessThanOrEqual(MAX_TOTAL);
  expect(s[0].kind).toBe("fill");
});

test("lines: every point sits on the ring or the rectangle outline", () => {
  const s = vectorize(rgba, WHITE, { style: "lines" });
  expect(s.length).toBeGreaterThanOrEqual(1);
  for (const st of s) {
    expect(st.kind).toBe("stroke");
    for (let i = 0; i < st.pts.length; i += 2) {
      const x = toPx(st.pts[i], GRID_W);
      const y = toPx(st.pts[i + 1], GRID_H);
      const onRing = Math.abs(Math.hypot(x - 260, y - 300) - 70) <= 4;
      expect(onRing || distRect(x, y) <= 4).toBe(true);
    }
  }
});

test("color: white bg fill first, red strokes stay inside the rectangle", () => {
  const s = vectorize(rgba, WHITE, { style: "color" });
  assertInvariants(s);
  expect(s[0].kind).toBe("fill");
  const [r, g, b] = parseHex(s[0].color);
  expect(Math.hypot(255 - r, 255 - g, 255 - b)).toBeLessThan(40);
  const reds = s.filter((st) => {
    const [cr, cg, cb] = parseHex(st.color);
    return Math.hypot(cr - 255, cg, cb) < 40;
  });
  expect(reds.length).toBeGreaterThan(0);
  for (const st of reds) {
    for (let i = 0; i < st.pts.length; i += 2) {
      expect(st.pts[i]).toBeGreaterThanOrEqual(40 / GRID_W - 0.06);
      expect(st.pts[i]).toBeLessThanOrEqual(161 / GRID_W + 0.06);
      expect(st.pts[i + 1]).toBeGreaterThanOrEqual(60 / GRID_H - 0.06);
      expect(st.pts[i + 1]).toBeLessThanOrEqual(201 / GRID_H + 0.06);
    }
  }
});

test("maxStrokes is honoured", () => {
  const s = vectorize(rgba, WHITE, { style: "both", maxStrokes: 20 });
  assertInvariants(s);
  expect(s.length).toBeLessThanOrEqual(20);
});

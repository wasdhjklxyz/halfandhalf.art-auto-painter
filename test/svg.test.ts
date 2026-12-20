import { expect, test } from "bun:test";
import { parseSvg, UnsupportedSvg } from "../src/svg";
import { svgStrokes } from "../src/svgdraw";
import { renderStrokes } from "../src/render";
import { FREE_Z, GRID_W, GRID_H } from "../src/strokes";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<rect width="100" height="100" fill="#ffffff"/>
<g transform="translate(20,20)"><rect width="60" height="60" fill="#ff0000" stroke="#000" stroke-width="4"/></g></svg>`;

test("svg shapes fill inside their outline and stay under budget", () => {
  const doc = parseSvg(SVG);
  const st = svgStrokes(doc, { budget: 100, ladder: FREE_Z, bg: [255, 255, 255], fit: "contain", crop: "none" });
  expect(st.length).toBeLessThanOrEqual(100);
  const c = renderStrokes([{ kind: "fill", color: "#ffffff", size: 0, pts: [0.5, 0.5] }, ...st]);
  const at = (x: number, y: number) => Array.from(c.slice((y * GRID_W + x) * 3, (y * GRID_W + x) * 3 + 3));
  const [r, g] = at(GRID_W / 2, GRID_H / 2);
  expect(r).toBeGreaterThan(200);
  expect(g).toBeLessThan(60);
  expect(at(5, 5)[1]).toBeGreaterThan(240);
});

test("unsupported svg features are reported", () => {
  expect(() => parseSvg(`<svg viewBox="0 0 9 9"><use href="#a"/></svg>`)).toThrow(UnsupportedSvg);
});

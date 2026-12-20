import { parseArgs } from "node:util";
import { mkdir, readFile } from "node:fs/promises";
import { basename as pbase, extname, join } from "node:path";
import { readClipboardImage } from "./clipboard";
import { emitPreview, emitSnippet } from "./emit";
import { loadFitted } from "./image";
import { parseSvg, rasterizeSvg, UnsupportedSvg } from "./svg";
import { svgStrokes } from "./svgdraw";
import { renderStrokes, psnr } from "./render";
import { FREE_Z, MAX_TOTAL, UI_Z, hex, parseHex } from "./strokes";
import { assertInvariants, vectorize } from "./vectorize";


const USAGE = `usage: bun run draw [image] [flags]
  (no image)                 use the image on the clipboard (needs wl-paste, xclip or pngpaste)
  --style both|lines|color   color = photo-faithful painting, both = painting + outlines (default color)
  --detail F                 line-art density, 0.01-0.3 (default 0.06)
  --fit contain|cover        contain = whole image, cover = fill 4:5 (default contain)
  --crop auto|none           trim flat borders around the subject (default auto)
  --posterize N              levels per colour channel, 2-256, 256 = off (default 256)
  --svg paths|raster         SVG input: draw the shapes directly (default; falls back to raster if unsupported) or rasterise first
  --knockout                 turn a solid black backdrop white, keeping the subject's outline
  --flat                     fill flat colour regions cleanly (cartoons, logos); best with --style both
  --bg auto|none|#RRGGBB     background fill (default auto)
  --line-size Z              line pen, 3-56 thousandths of canvas width (default 6)
  --min-brush Z              smallest painting brush, 3-56 (default 4)
  --max-brush Z              largest painting brush, 3-56 (default 56)
  --sizes free|ui            free = any brush size, ui = only the app's 12/22/36/56 (default free)
  --line-color #RRGGBB       line colour (default #1A120B)
  --max-strokes N            stroke cap, <= ${MAX_TOTAL} (default ${MAX_TOTAL})
  --repeat                   stay armed for later rounds (default: first round only)
  --done                     click Done after drawing (default off)
  --out DIR                  output directory (default out)`;

function die(msg: string, code = 2): never {
  console.error(msg);
  process.exit(code);
}

function oneOf(flag: string, v: string, allowed: string[]): string {
  if (!allowed.includes(v)) die(`--${flag}: "${v}" is not valid; allowed: ${allowed.join(", ")}`);
  return v;
}

function num(flag: string, v: string, lo: number, hi: number, integer: boolean): number {
  const n = Number(v);
  if (!Number.isFinite(n) || v.trim() === "" || (integer && !Number.isInteger(n))) {
    die(`--${flag}: "${v}" is not a ${integer ? "whole " : ""}number (allowed ${lo}..${hi})`);
  }
  return Math.min(hi, Math.max(lo, n));
}

function color(flag: string, v: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(v)) die(`--${flag}: "${v}" is not valid; allowed: #RRGGBB`);
  return v.toUpperCase();
}

async function copyToClipboard(text: string): Promise<string | null> {
  const cmds: string[][] = [];
  if (process.env.WAYLAND_DISPLAY) cmds.push(["wl-copy"]);
  cmds.push(["xclip", "-selection", "clipboard"], ["pbcopy"]);
  for (const cmd of cmds) {
    if (!Bun.which(cmd[0])) continue;
    try {
      const p = Bun.spawn(cmd, { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
      p.stdin.write(text);
      await p.stdin.end();
      // wl-copy/xclip fork a selection owner; do not wait on them beyond the stdin close.
      return cmd[0];
    } catch {
      /* try next */
    }
  }
  return null;
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: Bun.argv.slice(2),
      allowPositionals: true,
      options: {
        style: { type: "string", default: "color" },
        detail: { type: "string", default: "0.06" },
        fit: { type: "string", default: "contain" },
        crop: { type: "string", default: "auto" },
        posterize: { type: "string", default: "256" },
        flat: { type: "boolean", default: false },
        knockout: { type: "boolean", default: false },
        svg: { type: "string", default: "paths" },
        bg: { type: "string", default: "auto" },
        "line-size": { type: "string", default: "6" },
        "min-brush": { type: "string", default: "4" },
        "max-brush": { type: "string", default: "56" },
        sizes: { type: "string", default: "free" },
        "line-color": { type: "string", default: "#1A120B" },
        "max-strokes": { type: "string", default: String(MAX_TOTAL) },
        repeat: { type: "boolean", default: false },
        done: { type: "boolean", default: false },
        out: { type: "string", default: "out" },
      },
    });
  } catch (e: any) {
    die(`${e.message}\n${USAGE}`);
  }
  const { values: v, positionals } = parsed;
  if (positionals.length > 1) die(USAGE);
  const file = positionals[0] as string | undefined;

  const style = oneOf("style", v.style!, ["both", "lines", "color"]) as "both" | "lines" | "color";
  const detail = num("detail", v.detail!, 0.01, 0.3, false);
  const fit = oneOf("fit", v.fit!, ["contain", "cover"]) as "contain" | "cover";
  const crop = oneOf("crop", v.crop!, ["auto", "none"]) as "auto" | "none";
  const posterize = num("posterize", v.posterize!, 2, 256, true);
  const bg = v.bg === "auto" || v.bg === "none" ? v.bg! : color("bg", v.bg!);
  const lineZ = num("line-size", v["line-size"]!, 3, 56, true);
  const minZ = num("min-brush", v["min-brush"]!, 3, 56, true);
  const maxZ = num("max-brush", v["max-brush"]!, 3, 56, true);
  if (maxZ < minZ) die("--max-brush must be >= --min-brush");
  const sizes = oneOf("sizes", v.sizes!, ["free", "ui"]) as "free" | "ui";
  const lineColor = color("line-color", v["line-color"]!);
  const maxStrokes = num("max-strokes", v["max-strokes"]!, 1, MAX_TOTAL, true);

  const svgMode = oneOf("svg", v.svg!, ["paths", "raster"]);
  const isSvg = !!file && extname(file).toLowerCase() === ".svg";
  let svgText = "";
  if (isSvg) {
    try {
      svgText = await readFile(file!, "utf8");
    } catch (e: any) {
      die(e.message, 1);
    }
  }
  let img;
  try {
    img = await loadFitted(isSvg ? rasterizeSvg(svgText) : (file ?? (await readClipboardImage())), fit, { crop, posterize, knockout: !!v.knockout });
  } catch (e: any) {
    die(e.message, 1);
  }
  let strokes;
  try {
    let direct = null;
    if (isSvg && svgMode === "paths") {
      try {
        const doc = parseSvg(svgText);
        if (doc.shapes.length === 0) throw new Error(`${file} has no drawable shapes (the SVG is empty)`);
        direct = doc;
      } catch (e) {
        if (!(e instanceof UnsupportedSvg)) throw e;
        console.error(`svg: ${e.message} unsupported, rasterising instead`);
      }
    }
    if (direct) {
      const ladder = (sizes === "ui" ? UI_Z : FREE_Z).filter((z) => z >= minZ && z <= maxZ);
      const fillBg = bg === "none" ? null : bg === "auto" ? ([255, 255, 255] as [number, number, number]) : parseHex(bg);
      const room = maxStrokes - (fillBg ? 1 : 0);
      strokes = [
        ...(fillBg ? [{ kind: "fill" as const, color: hex(...fillBg), size: 0, pts: [0.5, 0.5] }] : []),
        ...svgStrokes(direct, { budget: room, ladder, bg: fillBg, fit, crop }),
      ];
      assertInvariants(strokes);
    } else {
      strokes = vectorize(img.rgba, img.bg, { style, detail, bg, lineZ, lineColor, maxStrokes, minZ, maxZ, sizes, flat: !!v.flat });
    }
  } catch (e: any) {
    die(e.message, 1);
  }
  const all = strokes;
  const db = psnr(renderStrokes(all), img.rgba);
  const snippet = await emitSnippet(all, { once: !v.repeat, done: !!v.done });
  const preview = emitPreview(all);

  const name = file ? pbase(file, extname(file)) : "clipboard";
  await mkdir(v.out!, { recursive: true });
  const snipPath = join(v.out!, `${name}.drawer.js`);
  const prevPath = join(v.out!, `${name}.preview.html`);
  await Bun.write(snipPath, snippet);
  await Bun.write(prevPath, preview);
  const clip = await copyToClipboard(snippet);

  const fills = strokes.filter((s) => s.kind === "fill").length;
  const lineN = style === "color" ? 0 : strokes.filter((s) => s.kind === "stroke" && s.color === lineColor).length;
  const painted = strokes.length - fills - lineN;
  const distinct = new Set(strokes.filter((s) => s.kind === "stroke" && (style === "color" || s.color !== lineColor)).map((s) => s.color)).size;
  console.log(
    `${all.length} strokes: ${fills} fill, ${painted} painted (${distinct} colours), ${lineN} line · simulated PSNR ${db.toFixed(1)} dB`,
  );
  console.log(`snippet ${(Buffer.byteLength(snippet) / 1024).toFixed(1)} KiB${clip ? ` (copied via ${clip})` : ""}`);
  console.log(`  ${snipPath}\n  ${prevPath}`);
}

await main();

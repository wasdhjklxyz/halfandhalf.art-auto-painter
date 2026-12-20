import { parseArgs } from "node:util";
import { mkdir } from "node:fs/promises";
import { basename as pbase, extname, join } from "node:path";
import { emitPreview, emitSnippet } from "./emit";
import { loadFitted } from "./image";
import { MAX_TOTAL } from "./strokes";
import { vectorize } from "./vectorize";

const USAGE = `usage: bun run draw <image> [flags]
  --style both|lines|color   what to draw (default both)
  --colors N                 colour clusters, 2-12 (default 8)
  --detail F                 line-art density, 0.01-0.3 (default 0.06)
  --fit contain|cover        contain = whole image, cover = fill 4:5 (default contain)
  --bg auto|none|#RRGGBB     background fill (default auto)
  --line-size fine|thin      line brush (default fine)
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
        style: { type: "string", default: "both" },
        colors: { type: "string", default: "8" },
        detail: { type: "string", default: "0.06" },
        fit: { type: "string", default: "contain" },
        bg: { type: "string", default: "auto" },
        "line-size": { type: "string", default: "fine" },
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
  if (positionals.length !== 1) die(USAGE);
  const file = positionals[0];

  const style = oneOf("style", v.style!, ["both", "lines", "color"]) as "both" | "lines" | "color";
  const colors = num("colors", v.colors!, 2, 12, true);
  const detail = num("detail", v.detail!, 0.01, 0.3, false);
  const fit = oneOf("fit", v.fit!, ["contain", "cover"]) as "contain" | "cover";
  const bg = v.bg === "auto" || v.bg === "none" ? v.bg! : color("bg", v.bg!);
  const lineSize = oneOf("line-size", v["line-size"]!, ["fine", "thin"]) as "fine" | "thin";
  const lineColor = color("line-color", v["line-color"]!);
  const maxStrokes = num("max-strokes", v["max-strokes"]!, 1, MAX_TOTAL, true);

  let img;
  try {
    img = await loadFitted(file, fit);
  } catch (e: any) {
    die(e.message, 1);
  }
  const strokes = vectorize(img.rgba, img.bg, { style, colors, detail, bg, lineSize, lineColor, maxStrokes });
  const snippet = await emitSnippet(strokes, { once: !v.repeat, done: !!v.done });
  const preview = emitPreview(strokes);

  const name = pbase(file, extname(file));
  await mkdir(v.out!, { recursive: true });
  const snipPath = join(v.out!, `${name}.drawer.js`);
  const prevPath = join(v.out!, `${name}.preview.html`);
  await Bun.write(snipPath, snippet);
  await Bun.write(prevPath, preview);
  const clip = await copyToClipboard(snippet);

  const fills = strokes.filter((s) => s.kind === "fill").length;
  const palette = new Set(strokes.filter((s) => s.kind === "stroke" && s.color !== lineColor).map((s) => s.color));
  const lineN = strokes.filter((s) => s.kind === "stroke" && s.color === lineColor).length;
  console.log(
    `${strokes.length} strokes: ${fills} fill, ${strokes.length - fills - lineN} colour (${palette.size} colours), ${lineN} line`,
  );
  console.log(`snippet ${(Buffer.byteLength(snippet) / 1024).toFixed(1)} KiB${clip ? ` (copied via ${clip})` : ""}`);
  console.log(`  ${snipPath}\n  ${prevPath}`);
  console.log(
    [
      "",
      "1. Open https://halfandhalf.art",
      '2. Open DevTools console (Firefox: type "allow pasting" first)',
      "3. Paste the snippet and press Enter",
      '4. Click "Draw with a Stranger"',
    ].join("\n"),
  );
}

await main();

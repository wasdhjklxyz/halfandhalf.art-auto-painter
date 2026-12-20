import type { Stroke } from "./strokes";

export interface SnippetConfig {
  once: boolean;
  done: boolean;
}

export async function emitSnippet(strokes: Stroke[], cfg: SnippetConfig): Promise<string> {
  const tpl = await Bun.file(new URL("./replay.js", import.meta.url)).text();
  const wire = strokes.map((s) => ({ k: s.kind === "fill" ? 1 : 0, c: s.color, z: s.size, p: s.pts }));
  // Function replacers: JSON may contain "$&"-style sequences that String.replace would interpret.
  const body = tpl
    .replace("__STROKES__", () => JSON.stringify(wire))
    .replace("__CONFIG__", () => JSON.stringify(cfg));
  return `(()=>{\n${body}\n})();\n`;
}

// Standalone preview using the app's own draw recipe (see Ly/A0 in the app bundle).
export function emitPreview(strokes: Stroke[]): string {
  const data = JSON.stringify(strokes.map((s) => ({ k: s.kind, c: s.color, z: s.size, p: s.pts })));
  return `<!doctype html>
<meta charset="utf-8">
<title>halfdraw preview</title>
<body style="margin:0;background:#888">
<canvas id="c" width="720" height="900" style="display:block"></canvas>
<script>
const strokes = ${data};
const cv = document.getElementById("c");
const ctx = cv.getContext("2d");
ctx.fillStyle = "#FFFEFB";
ctx.fillRect(0, 0, cv.width, cv.height);
ctx.scale(2, 2); // the app rasterizes into 360x450 and upscales
const W = 360, H = 450;
ctx.lineCap = "round";
ctx.lineJoin = "round";
for (const s of strokes) {
  if (s.k === "fill") {
    ctx.fillStyle = s.c;
    ctx.fillRect(0, 0, W, H);
    continue;
  }
  const pts = [];
  for (let i = 0; i < s.p.length; i += 2) pts.push({ x: s.p[i] * W, y: s.p[i + 1] * H });
  const lw = Math.max(1.25, s.z * W);
  ctx.strokeStyle = s.c;
  ctx.fillStyle = s.c;
  ctx.lineWidth = lw;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, Math.max(0.8, lw / 2), 0, Math.PI * 2);
    ctx.fill();
    continue;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const l = pts[pts.length - 1];
  ctx.lineTo(l.x, l.y);
  ctx.stroke();
}
</script>
`;
}

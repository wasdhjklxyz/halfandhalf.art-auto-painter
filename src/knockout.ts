// Turn a solid black backdrop (e.g. a transparent PNG saved as JPEG) white, keeping the subject's own
// black outline. Works on a copy of the bitmap no larger than WORK px on the long side.
const WORK = 1600;
const DARK = 40; // max(r,g,b) at or below this counts as black
const ERODE = 6; // bg core must be at least this far from any non-black pixel
const THIN = 14; // light streaks up to ~2*THIN px wide are residue, not subject
const REACH = 24; // light pixels farther than this from the subject's solid body are residue
const KEEP = 4; // ...and only pixels at least this far from the subject are whitened (outline thickness)

// Chebyshev erosion (1 = still set) with out-of-bounds treated as set.
export function erode(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = r; // distance to the last unset pixel on the left, capped
    const row = y * w;
    const left = new Int32Array(w);
    for (let x = 0; x < w; x++) {
      run = m[row + x] ? run + 1 : 0;
      left[x] = run;
    }
    run = r;
    for (let x = w - 1; x >= 0; x--) {
      run = m[row + x] ? run + 1 : 0;
      tmp[row + x] = Math.min(left[x], run) > r ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    const up = new Int32Array(h);
    let run = r;
    for (let y = 0; y < h; y++) {
      run = tmp[y * w + x] ? run + 1 : 0;
      up[y] = run;
    }
    run = r;
    for (let y = h - 1; y >= 0; y--) {
      run = tmp[y * w + x] ? run + 1 : 0;
      out[y * w + x] = Math.min(up[y], run) > r ? 1 : 0;
    }
  }
  return out;
}

export function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const inv = m.map((v) => 1 - v);
  return erode(inv, w, h, r).map((v) => 1 - v);
}

// 4-connected BFS; returns visited mask and calls nothing else.
function flood(seed: number[], pass: Uint8Array, w: number, h: number): Uint8Array {
  const seen = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
  let qh = 0;
  let qt = 0;
  for (const s of seed) if (pass[s] && !seen[s]) { seen[s] = 1; q[qt++] = s; }
  while (qh < qt) {
    const i = q[qh++];
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0 && pass[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; q[qt++] = i - 1; }
    if (x < w - 1 && pass[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; q[qt++] = i + 1; }
    if (y > 0 && pass[i - w] && !seen[i - w]) { seen[i - w] = 1; q[qt++] = i - w; }
    if (y < h - 1 && pass[i + w] && !seen[i + w]) { seen[i + w] = 1; q[qt++] = i + w; }
  }
  return seen;
}

interface Bitmapped {
  bitmap: { width: number; height: number; data: Uint8Array };
  resize(o: { w: number; h: number }): unknown;
}

export function knockoutBlack(im: Bitmapped): void {
  const long = Math.max(im.bitmap.width, im.bitmap.height);
  if (long > WORK) {
    const s = WORK / long;
    im.resize({ w: Math.max(1, Math.round(im.bitmap.width * s)), h: Math.max(1, Math.round(im.bitmap.height * s)) });
  }
  const w: number = im.bitmap.width;
  const h: number = im.bitmap.height;
  const d = im.bitmap.data;
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) dark[i] = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) <= DARK ? 1 : 0;

  // Only the subject survives: light pixels, merged across its outlines, that are not in the largest
  // blob (compression/checkerboard residue in the backdrop) count as black.
  const light = dark.map((v) => 1 - v);
  const solid = dilate(erode(light, w, h, THIN), w, h, THIN); // drops streaks thinner than 2*THIN
  const merged = dilate(solid, w, h, KEEP);
  const seen = new Uint8Array(w * h);
  let best: Uint8Array | null = null;
  let bestArea = 0;
  for (let s = 0; s < w * h; s++) {
    if (!merged[s] || seen[s]) continue;
    const comp = flood([s], merged, w, h);
    let area = 0;
    for (let i = 0; i < w * h; i++) if (comp[i]) { seen[i] = 1; area++; }
    if (area > bestArea) { bestArea = area; best = comp; }
  }
  const clean = dark.slice();
  const zone = best ? dilate(best, w, h, REACH) : new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (light[i] && !zone[i]) clean[i] = 1;

  const eroded = erode(clean, w, h, ERODE);
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  const core = flood(border, eroded, w, h);
  const bgMask = dilate(core, w, h, ERODE - KEEP);
  for (let i = 0; i < w * h; i++) {
    if (bgMask[i] && clean[i]) {
      d[i * 4] = 255;
      d[i * 4 + 1] = 255;
      d[i * 4 + 2] = 255;
    }
  }
}

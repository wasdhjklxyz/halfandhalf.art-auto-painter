import { Jimp } from "jimp";
import { knockoutBlack } from "./knockout";
import { GRID_H, GRID_W } from "./strokes";

export interface Fitted {
  rgba: Uint8ClampedArray; // GRID_W*GRID_H*4, fully opaque
  bg: [number, number, number];
}

function median(a: number[]): number {
  a.sort((x, y) => x - y);
  return a[a.length >> 1];
}

export interface Preprocess {
  crop: "auto" | "none";
  posterize: number; // levels per channel, 256 = off
  knockout: boolean; // whiten a solid black backdrop
}

export async function loadFitted(input: string | Buffer, fit: "contain" | "cover", pre: Preprocess): Promise<Fitted> {
  let im: any;
  try {
    im = await Jimp.read(input);
  } catch (e: any) {
    throw new Error(`cannot read image: ${typeof input === "string" ? input : "clipboard"}: ${e?.message ?? e}`);
  }
  // Flatten alpha onto white before resizing (avoids dark fringes from premultiplied-less resampling).
  const src: Buffer = im.bitmap.data;
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a !== 255) {
      src[i] = Math.round((src[i] * a + 255 * (255 - a)) / 255);
      src[i + 1] = Math.round((src[i + 1] * a + 255 * (255 - a)) / 255);
      src[i + 2] = Math.round((src[i + 2] * a + 255 * (255 - a)) / 255);
      src[i + 3] = 255;
    }
  }
  if (pre.knockout) knockoutBlack(im);
  if (pre.crop === "auto") {
    const bw: number = im.bitmap.width;
    const bh: number = im.bitmap.height;
    const m = Math.round(0.03 * Math.min(bw, bh));
    const r = im.autocropRect({ tolerance: 0.03, cropOnlyFrames: false, leaveBorder: m });
    // flat or near-empty image: keep the original
    if (r.w >= 16 && r.h >= 16 && r.w * r.h >= 0.1 * bw * bh) im.crop(r);
  }
  if (pre.posterize < 256) im.posterize(pre.posterize);
  const iw: number = im.bitmap.width;
  const ih: number = im.bitmap.height;
  const sc = fit === "contain" ? Math.min(GRID_W / iw, GRID_H / ih) : Math.max(GRID_W / iw, GRID_H / ih);
  const w = Math.max(1, Math.round(iw * sc));
  const h = Math.max(1, Math.round(ih * sc));
  im.resize({ w, h });
  const d: Buffer = im.bitmap.data;

  // bg = per-channel median of the 1px outer ring
  const ring: number[][] = [[], [], []];
  const take = (x: number, y: number) => {
    const o = (y * w + x) * 4;
    ring[0].push(d[o]);
    ring[1].push(d[o + 1]);
    ring[2].push(d[o + 2]);
  };
  for (let x = 0; x < w; x++) {
    take(x, 0);
    take(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    take(0, y);
    take(w - 1, y);
  }
  const bg: [number, number, number] = [median(ring[0]), median(ring[1]), median(ring[2])];

  const out = new Uint8ClampedArray(GRID_W * GRID_H * 4);
  if (fit === "contain") {
    for (let i = 0; i < GRID_W * GRID_H; i++) {
      out[i * 4] = bg[0];
      out[i * 4 + 1] = bg[1];
      out[i * 4 + 2] = bg[2];
      out[i * 4 + 3] = 255;
    }
    const ox = Math.floor((GRID_W - w) / 2);
    const oy = Math.floor((GRID_H - h) / 2);
    for (let y = 0; y < h; y++) {
      const gy = y + oy;
      if (gy < 0 || gy >= GRID_H) continue;
      for (let x = 0; x < w; x++) {
        const gx = x + ox;
        if (gx < 0 || gx >= GRID_W) continue;
        const o = (y * w + x) * 4;
        const p = (gy * GRID_W + gx) * 4;
        out[p] = d[o];
        out[p + 1] = d[o + 1];
        out[p + 2] = d[o + 2];
      }
    }
  } else {
    const ox = Math.floor((w - GRID_W) / 2);
    const oy = Math.floor((h - GRID_H) / 2);
    for (let y = 0; y < GRID_H; y++) {
      const sy = Math.min(h - 1, Math.max(0, y + oy));
      for (let x = 0; x < GRID_W; x++) {
        const sx = Math.min(w - 1, Math.max(0, x + ox));
        const o = (sy * w + sx) * 4;
        const p = (y * GRID_W + x) * 4;
        out[p] = d[o];
        out[p + 1] = d[o + 1];
        out[p + 2] = d[o + 2];
        out[p + 3] = 255;
      }
    }
  }
  return { rgba: out, bg };
}

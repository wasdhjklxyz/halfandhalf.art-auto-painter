// halfdraw in-page runtime. emit.ts substitutes the two template tokens below and wraps this body
// in an IIFE. Plain browser JS, no imports.
const STROKES = __STROKES__; // [{k:0|1 (fill), c:"#RRGGBB", z:size, p:[x0,y0,...]}]
const CONFIG = __CONFIG__; // {once:boolean, done:boolean}

const SEL = {
  canvas: '[data-testid="board"] canvas[data-testid="canvas"]',
  tools: '[data-testid="draw-tools"]',
  more: '[data-testid="palette-more"]',
  tray: '[data-testid="tool-tray"]',
  brush: 'button[aria-label="Brush"]',
  fill: 'button[aria-label="Fill"]',
  color: 'input[type="color"]',
  done: '[data-testid="done"]',
};
const SIZE_LABEL = { 0.012: "Fine brush", 0.022: "Thin brush", 0.036: "Medium brush", 0.056: "Thick brush" };
const TAG = "[halfdraw]";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (window.__halfDrawer) window.__halfDrawer.disarm();

function need(sel) {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`missing ${sel}; app UI changed?`);
  return el;
}

function setColor(hex) {
  const input = need(SEL.color);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  // React ignores a "change" to the value it already holds; nudge first.
  if (input.value.toLowerCase() === hex.toLowerCase()) {
    setter.call(input, "#010101");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  setter.call(input, hex);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function patchSend() {
  const orig = WebSocket.prototype.send;
  let pending = null;
  let timer = 0;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = 0;
    if (pending) {
      const [ws, data] = pending;
      pending = null;
      orig.call(ws, data);
    }
  };
  WebSocket.prototype.send = function (data) {
    if (typeof data === "string" && data.startsWith('{"type":"strokes"')) {
      pending = [this, data]; // keep only the newest full list
      if (!timer) timer = setTimeout(flush, 1000); // throttle, not debounce
      return;
    }
    flush();
    return orig.call(this, data);
  };
  return {
    flush,
    restore() {
      flush();
      WebSocket.prototype.send = orig;
    },
  };
}

let drawing = false;

async function drawNow() {
  if (drawing) return;
  drawing = true;
  const ws = patchSend();
  try {
    const canvas = need(SEL.canvas);
    need(SEL.tools);
    if (!document.querySelector(SEL.tray)) need(SEL.more).click();
    await sleep(0);
    need(SEL.tray);
    need(SEL.color);

    const cur = { fill: false, size: 0.022, color: null };
    const t0 = performance.now();
    let nf = 0;
    let ns = 0;
    for (let i = 0; i < STROKES.length; i++) {
      const s = STROKES[i];
      if (!canvas.isConnected) {
        console.warn(`${TAG} canvas went away after ${i} strokes`);
        break;
      }
      let changed = false;
      if (s.c !== cur.color) {
        setColor(s.c);
        cur.color = s.c;
        changed = true;
      }
      if (s.k) {
        if (!cur.fill) {
          need(SEL.fill).click();
          cur.fill = true;
          changed = true;
        }
      } else {
        if (cur.fill) {
          need(SEL.brush).click();
          cur.fill = false;
          changed = true;
        }
        if (s.z !== cur.size) {
          need(`button[aria-label="${SIZE_LABEL[s.z]}"]`).click();
          cur.size = s.z;
          changed = true;
        }
      }
      if (changed) await sleep(0);

      const rect = canvas.getBoundingClientRect();
      const mk = (type, x, y, buttons) =>
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: type === "pointermove" ? -1 : 0,
          buttons,
          clientX: rect.left + x * rect.width,
          clientY: rect.top + y * rect.height,
        });
      const p = s.p;
      const n = p.length / 2;
      if (s.k) {
        canvas.dispatchEvent(mk("pointerdown", p[0], p[1], 1));
        nf++;
      } else {
        canvas.dispatchEvent(mk("pointerdown", p[0], p[1], 1));
        if (n > 1) {
          const rest = [];
          for (let j = 1; j < n; j++) rest.push(mk("pointermove", p[j * 2], p[j * 2 + 1], 1));
          const mv = rest[rest.length - 1];
          Object.defineProperty(mv, "getCoalescedEvents", { value: () => rest });
          window.dispatchEvent(mv);
        }
        window.dispatchEvent(mk("pointerup", p[(n - 1) * 2], p[(n - 1) * 2 + 1], 0));
        ns++;
      }
      if (i % 8 === 7) await sleep(0);
    }
    await sleep(150); // let the app's own debounced sends land in the throttle buffer
    ws.restore();
    console.log(`${TAG} drew ${ns} strokes + ${nf} fills in ${Math.round(performance.now() - t0)} ms`);
    if (CONFIG.done) need(SEL.done).click();
  } catch (e) {
    console.error(`${TAG} ${e && e.message ? e.message : e}`);
  } finally {
    ws.restore();
    drawing = false;
  }
}

const seen = new WeakSet();
let observer = null;
let busy = false;

function check() {
  if (busy) return;
  const canvas = document.querySelector(SEL.canvas);
  if (!canvas || !document.querySelector(SEL.tools) || !canvas.clientWidth || seen.has(canvas)) return;
  seen.add(canvas);
  busy = true;
  console.log(`${TAG} round detected, drawing`);
  sleep(150)
    .then(drawNow)
    .then(() => {
      busy = false;
      if (CONFIG.once) disarm();
    });
}

function arm() {
  if (observer) return;
  observer = new MutationObserver(check);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  console.log(`${TAG} armed (${STROKES.length} strokes, ${CONFIG.once ? "once" : "every round"}); click "Draw with a Stranger"`);
  check();
}

function disarm() {
  if (observer) observer.disconnect();
  observer = null;
}

window.__halfDrawer = { arm, disarm, drawNow, strokes: STROKES, config: CONFIG };
arm();

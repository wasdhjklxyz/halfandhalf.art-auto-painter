// Offline end-to-end harness: serves the saved site from files/ plus a /ws that speaks just enough protocol.
import { mkdirSync } from "node:fs";

const snippetPath = Bun.argv[2];
if (!snippetPath) {
  console.error("usage: bun test/mock-server.ts <snippet.js>");
  process.exit(2);
}
const root = new URL("../files/", import.meta.url).pathname;
const html = (await Bun.file(root + "index.html").text()).replace(
  /(src|href)="(?!https?:)[^"]*_files\/([^"\/]+)"/g,
  (_m, a, name) => `${a}="/a/${name}"`,
);
mkdirSync("out", { recursive: true });
let msgs = 0;

Bun.serve({
  port: 8787,
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") return server.upgrade(req) ? undefined : new Response("upgrade failed", { status: 400 });
    if (url.pathname === "/") return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (url.pathname.startsWith("/a/")) {
      const name = decodeURIComponent(url.pathname.slice(3));
      if (name.includes("/") || name.includes("..")) return new Response("no", { status: 404 });
      const f = Bun.file(root + name);
      return f.size ? new Response(f) : new Response("not found", { status: 404 });
    }
    if (url.pathname === "/snippet.js") return new Response(Bun.file(snippetPath), { headers: { "content-type": "text/javascript" } });
    return new Response("not found", { status: 404 });
  },
  websocket: {
    open(ws) {
      ws.send(JSON.stringify({ type: "welcome", serverNow: Date.now(), online: 1, country: "US" }));
    },
    message(ws, raw) {
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (m.type === "queue") {
        ws.send(
          JSON.stringify({
            type: "matched", serverNow: Date.now(), startedAt: Date.now(), durationMs: 25000, roomId: "r1",
            role: "left", prompt: "a cat", you: { country: "US" }, partner: { country: "GB" },
          }),
        );
      } else if (m.type === "strokes") {
        msgs++;
        Bun.write("out/received.json", JSON.stringify(m.strokes));
        console.log(`strokes msgs=${msgs} last_len=${m.strokes.length}`);
      }
    },
  },
});
console.log("mock on http://localhost:8787/");

const TYPES = ["image/png", "image/jpeg", "image/bmp", "image/gif", "image/webp"];

async function run(cmd: string[]): Promise<Buffer | null> {
  try {
    const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" });
    const buf = Buffer.from(await new Response(p.stdout).arrayBuffer());
    return (await p.exited) === 0 ? buf : null;
  } catch {
    return null;
  }
}

async function pickType(listCmd: string[]): Promise<string | null> {
  const list = await run(listCmd);
  if (!list) return null;
  const have = new Set(list.toString("utf8").split("\n").map((s) => s.trim()));
  return TYPES.find((t) => have.has(t)) ?? null;
}

export async function readClipboardImage(): Promise<Buffer> {
  const tried: string[] = [];
  const attempt = async (bin: string, fn: () => Promise<Buffer | null>): Promise<Buffer | null> => {
    if (!Bun.which(bin)) return null;
    tried.push(bin);
    const data = await fn();
    return data && data.length > 0 ? data : null;
  };

  if (process.env.WAYLAND_DISPLAY) {
    const data = await attempt("wl-paste", async () => {
      const type = await pickType(["wl-paste", "--list-types"]);
      return type ? run(["wl-paste", "--no-newline", "--type", type]) : null;
    });
    if (data) return data;
  }

  const x = await attempt("xclip", async () => {
    const type = await pickType(["xclip", "-selection", "clipboard", "-t", "TARGETS", "-o"]);
    return type ? run(["xclip", "-selection", "clipboard", "-t", type, "-o"]) : null;
  });
  if (x) return x;

  const m = await attempt("pngpaste", () => run(["pngpaste", "-"]));
  if (m) return m;

  throw new Error(
    `no image on the clipboard (tried: ${tried.length ? tried.join(", ") : "none"}; install wl-clipboard, xclip or pngpaste)`,
  );
}

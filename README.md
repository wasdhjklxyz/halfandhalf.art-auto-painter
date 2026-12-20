# halfdraw

Turns an image into a console snippet that paints it on halfandhalf.art.
The CLI converts the picture into brush strokes, and the snippet replays them in the page.

## Setup

Requires [Bun](https://bun.sh).

```sh
bun install
```

## Setup with Nix (no Bun needed)

Run straight from the flake:

```sh
nix run github:wasdhjklxyz/halfandhalf.art-auto-painter -- path/to/photo.jpg --style both
```

From a checkout, `nix run . -- path/to/photo.jpg`, or `nix develop` for a shell with Bun (it runs `bun install` on first entry, then `bun run draw ...`, `bun test` as below).

After changing `package.json` or `bun.lock`, set `outputHash` in `flake.nix` to `pkgs.lib.fakeHash`, run `nix build`, and paste the hash from the error.

## Run

```sh
bun run draw path/to/photo.jpg
```

Omit the path to use an image copied to the clipboard: `bun run draw` (needs `wl-paste`, `xclip` or `pngpaste`; output is named `out/clipboard.*`).

This writes `out/<name>.drawer.js` (the snippet, also copied to the clipboard when `wl-copy`, `xclip` or `pbcopy` is available) and `out/<name>.preview.html` (open it in a browser to see the result).

Then:

1. Open https://halfandhalf.art
2. Open the DevTools console (Firefox: type `allow pasting` first)
3. Paste the snippet and press Enter
4. Click "Draw with a Stranger"

## Options

| Flag | Meaning | Default |
| --- | --- | --- |
| `--style both\|lines\|color` | `color` paints the photo, `both` adds outlines on top | `color` |
| `--sizes free\|ui` | `free` uses any brush size, `ui` only the app's 12/22/36/56 | `free` |
| `--min-brush Z`, `--max-brush Z` | brush range, 3-56 (thousandths of canvas width) | `4`, `56` |
| `--line-size Z` | outline pen, 3-56 | `6` |
| `--line-color #RRGGBB` | outline colour | `#1A120B` |
| `--detail F` | outline density, 0.01-0.3 (ignored with `--flat`, which traces the drawn ink lines instead) | `0.06` |
| `--fit contain\|cover` | whole image or fill the 4:5 canvas | `contain` |
| `--crop auto\|none` | trim flat borders around the subject | `auto` |
| `--posterize N` | levels per colour channel, 2-256, `256` = off | `256` |
| `--knockout` | turn a solid black backdrop white, keeping the subject's outline | off |
| `--svg` | `paths` draws the SVG's shapes directly (exact fills and outlines; falls back to raster when it uses `<use>`, clips, masks, filters, text...), `raster` renders it first | `paths` |
| `--flat` | fill flat colour regions cleanly (cartoons, logos); best with `--style both` | off |
| `--bg auto\|none\|#RRGGBB` | background fill | `auto` |
| `--max-strokes N` | stroke cap, at most 390 | `390` |
| `--repeat` | stay armed for later rounds | off |
| `--done` | click Done after drawing | off |
| `--out DIR` | output directory | `out` |

The app redraws every stroke on every pointer event, so drawing time grows with stroke count. If it is slow, lower `--max-strokes`.

Free brush sizes need the snippet to reach the app's React state. If that fails it warns and snaps to the nearest of the four UI sizes.

## Development

```sh
bun test                        # unit tests
bun run mock out/<name>.drawer.js   # local mock of the site on http://localhost:8787 (needs the saved site in files/)
```

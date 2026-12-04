/**
 * Which heatmap cell each device pixel shows when Plotly draws a heatmap
 * (traces/heatmap/plot.js). Pure float64 code, run by the worker per view and
 * read by the heatmap shader from two small lookup textures, so the result
 * never depends on GPU float32 rounding.
 *
 * Plotly draws a heatmap one of two ways (zsmooth aside):
 * - 'fast' (trace._islinear: linear axes, evenly spaced x / y, no gaps) as an
 *   n x m canvas, one pixel per cell, in an svg <image> at the first edge
 *   (`left`: its l2p, rounded to 0.01 px) with width Math.round(right - left),
 *   stretched by the browser with `image-rendering: pixelated`;
 * - 'default' (irregular cells, and every grid in Safari user agents, where
 *   supportsPixelatedImage() says no) as a W x H canvas (CSS px) whose brick
 *   edges are rounded to whole CSS px relative to `left`, the image clipped to
 *   half a plot length beyond each side, drawn with smoothing.
 * The browser's arithmetic then decides which cell a device pixel gets.
 * Measured with bench/gen-fixtures-heatmap-fast.mjs (fixtures in
 * test/fixtures/heatmap-fast/):
 *
 * - Chromium: no snapping; a pixel shows the cell (or canvas pixel) under its
 *   centre. When the centre falls exactly on a cell boundary of the fast image
 *   (common at dpr 2: a boundary on a quarter CSS px) the result is GPU
 *   interpolation noise: it can change along the boundary, between browser
 *   launches and with what was painted before (half the tie pixels go each
 *   way). It leans on how float32(1 / W) rounds (W = image width in CSS px):
 *   we give the pixel the upper cell when that rounds up and the lower cell
 *   when it rounds down, which matches about 60% of tie pixels in held-out
 *   measurements against 50% for either fixed side.
 * - Firefox (WebRender): both images are snapped to device pixels (both edges
 *   rounded half up); then a centre exactly on a boundary takes the lower cell.
 * - WebKit: the default image only; we take the canvas pixel under the device
 *   pixel centre. Its filter blends neighbours across a brick edge (up to one
 *   device pixel each side), which we don't reproduce.
 * Smoothing blends pixels next to a brick edge in Chromium and Firefox too; the
 * pixel under the centre is the blend's larger part.
 *
 * At a fractional page offset Chromium and Firefox put Plotly's svg and our
 * canvas on the same pixel (both rounded to whole CSS px); WebKit rounds the
 * svg to device pixels and the canvas to CSS px (svgCanvasShift).
 */

export type HeatmapImageMode = 'nearest' | 'snapped' | 'bricks';

/**
 * How the browser this code runs in shows Plotly's heatmap images. 'bricks'
 * mirrors Plotly's own user-agent test (lib/supports_pixelated_image.js:
 * Safari, macOS WKWebView and iOS never get the pixelated image; all are the
 * WebKit engine); 'snapped' is Gecko, which snaps images to device pixels;
 * everything else (Chromium) maps pixel centres.
 */
export function heatmapImageMode(ua: string): HeatmapImageMode {
  if (/Version\/[\d.]+.*Safari/.test(ua) || /Macintosh.+AppleWebKit.+Gecko\)$/.test(ua) || /iPad|iPhone|iPod/.test(ua)) return 'bricks';
  if (/\bGecko\/\d/.test(ua) && /Firefox\//.test(ua)) return 'snapped';
  return 'nearest';
}

/**
 * Where Plotly's svg content sits relative to our canvas, in CSS px, for a
 * chart whose top-left is at `page` CSS px (document coordinates) along one
 * axis. Measured (bench/_wf probes, test/fixtures/heatmap-fast): Chromium and
 * Firefox place both the svg root and our canvas at `page` rounded to whole
 * CSS px, so nothing moves; WebKit rounds the svg to whole device pixels but
 * the canvas to whole CSS px, so at dpr 2 a page offset of .25 puts Plotly one
 * device pixel right of our canvas and .5 one device pixel left. `browser` is
 * heatmapImageMode(userAgent): 'bricks' is the WebKit engine.
 */
export function svgCanvasShift(browser: HeatmapImageMode, page: number, dpr: number): number {
  if (browser !== 'bricks') return 0;
  return Math.round(page * dpr) / dpr - Math.round(page);
}

/** Plotly's l2p for a linear axis: `d3.round(_b + _m * v, 2)` with its `_m` / `_b` (set_convert.js). */
export function plotlyL2p(range: readonly [number, number], length: number, isY: boolean): (v: number) => number {
  const m = isY ? length / (range[0] - range[1]) : length / (range[1] - range[0]);
  const b = isY ? -m * range[1] : -m * range[0];
  return (v) => Math.round((b + m * v) * 100) / 100;
}

/**
 * Cell index (ascending edge order, as the z texture stores it) for `count`
 * device pixels starting at device pixel `dev0`, along one axis; -1 where the
 * pixel shows no cell. `edgesPx` are Plotly's c2p of the ascending cell edges
 * (plot CSS px, see plotlyL2p); `offset` is the plot edge in CSS px from the
 * canvas origin, `length` the plot length (ax._length). Device pixels count
 * from the canvas origin (top for y). `browser` is heatmapImageMode(ua),
 * `method` how Plotly draws the trace. O(count + cells + image width).
 */
export function axisCells(
  edgesPx: ArrayLike<number>,
  offset: number,
  length: number,
  dpr: number,
  dev0: number,
  count: number,
  browser: HeatmapImageMode,
  method: 'fast' | 'default' = 'fast',
): Float32Array {
  // WebKit never gets the fast image (Plotly's user-agent test)
  const mode = method === 'default' || browser === 'bricks' ? 'bricks' : browser;
  const n = edgesPx.length - 1;
  const out = new Float32Array(count).fill(-1);
  if (n < 1) return out;
  const p0 = edgesPx[0];
  const pn = edgesPx[n];
  const rev = pn < p0; // pixels run against the data: image column 0 is the last cell
  let left = Math.min(p0, pn);
  let right = Math.max(p0, pn);
  if (mode === 'bricks') {
    left = Math.max(-0.5 * length, left);
    right = Math.min(1.5 * length, right);
  }
  const W = Math.round(right - left);
  if (W < 1 || left >= length || right <= 0) return out;
  const S = offset + left; // image start, CSS px from the canvas origin

  if (mode === 'bricks') {
    // canvas pixel -> brick, as Plotly fills them: brick i spans the rounded edges i and i+1
    const brick = new Int32Array(W).fill(-1);
    const px = (i: number) => Math.min(W, Math.max(0, Math.round(edgesPx[i] - left)));
    for (let i = 0; i < n; i++) {
      const a = px(i);
      const b = px(i + 1);
      for (let j = Math.min(a, b); j < Math.max(a, b); j++) brick[j] = i;
    }
    // Firefox snaps this image to device pixels too; Chromium doesn't, and in WebKit it makes no measurable difference
    const snap = browser === 'snapped';
    const a = snap ? Math.round(S * dpr) : S * dpr;
    const b = snap ? Math.round((S + W) * dpr) : (S + W) * dpr;
    for (let k = 0; k < count; k++) {
      const s = ((dev0 + k + 0.5 - a) / (b - a)) * W;
      if (s >= 0 && s < W) out[k] = brick[Math.floor(s)];
    }
    return out;
  }

  // the image spans device pixels [a, b): Firefox snaps it, Chromium doesn't
  const snapped = mode === 'snapped';
  const a = snapped ? Math.round(S * dpr) : S * dpr;
  const b = snapped ? Math.round((S + W) * dpr) : (S + W) * dpr;
  if (b <= a) return out;
  const scale = n / (b - a);
  // a centre on a boundary: Firefox takes the lower cell; Chromium is noise, see the header
  const tieUpper = !snapped && Math.fround(1 / W) >= 1 / W;
  for (let k = 0; k < count; k++) {
    const u = (dev0 + k + 0.5 - a) * scale; // image column, fractional
    if (u < 0 || u >= n) continue;
    let col = Math.floor(u);
    const r = Math.round(u);
    if (Math.abs(u - r) < 1e-9 * Math.max(1, n)) col = tieUpper ? r : r - 1; // on a boundary, up to float64 noise
    if (col < 0 || col >= n) continue;
    out[k] = rev ? n - 1 - col : col;
  }
  return out;
}

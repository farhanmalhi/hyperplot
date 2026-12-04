/**
 * Device pixel -> heatmap cell for Plotly's regular-grid image (src/engine/heatmapcells.ts)
 * against what real plotly.js 4.3.1 shows in Chromium, Firefox and WebKit.
 * test/fixtures/heatmap-fast was read back from screenshots by
 * bench/gen-fixtures-heatmap-fast.mjs: one-row / one-column heatmaps with distinct
 * cell colours, dpr 1 and 2, fractional first edges, exact ties and reversed axes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { axisCells, heatmapImageMode, plotlyL2p, svgCanvasShift } from '../src/engine/heatmapcells';
import { scaleIsLinear } from '../src/api/chart';

type Px = number | ['tie', number, number] | [number, number, number];
interface Case {
  dpr: number;
  axis: 'x' | 'y';
  n: number;
  rev: boolean;
  /** page CSS px of the graph div along the axis (fractional in some cases) */
  page: number;
  /** page CSS px of the plot edge before any snapping: page + ax._offset */
  origin: number;
  len: number;
  range: [number, number];
  /** regular cells (x0/dx) or irregular explicit edges (bounds) */
  x0?: number;
  dx?: number;
  bounds?: number[];
  start: number;
  size: number;
  fast: boolean;
  d0: number;
  runs: [Px, number][];
}
interface Fixture {
  engine: string;
  userAgent: string;
  cases: Case[];
}

const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures/heatmap-fast');
const load = (e: string) => JSON.parse(readFileSync(join(dir, `${e}.json`), 'utf8')) as Fixture;

/** Plotly's makeBoundArray (x0/dx, or the edges as given), then its l2p */
function edgesPx(c: Case): number[] {
  const l2p = plotlyL2p(c.range, c.len, c.axis === 'y');
  if (c.bounds) return c.bounds.map(l2p);
  const out: number[] = [];
  for (let i = -0.5; i < c.n; i++) out.push(l2p(c.x0! + c.dx! * i));
  return out;
}

/**
 * Our renderer's view of a case: its canvas starts at the page offset rounded to whole CSS px (every
 * engine), the plot edge sits at ax._offset in it, moved by svgCanvasShift where the svg snaps elsewhere.
 */
function compare(fx: Fixture) {
  const mode = heatmapImageMode(fx.userAgent);
  const bad: string[] = [];
  const badDefault: string[] = [];
  let pixels = 0, ties = 0, blends = 0, unknown = 0, fracPixels = 0, defaultPixels = 0;
  for (const c of fx.cases) {
    const e = edgesPx(c);
    // Plotly's image box comes out of the same numbers
    expect(Math.min(e[0], e[c.n])).toBeCloseTo(c.fast ? c.start : Math.max(-0.5 * c.len, c.start), 9);
    const px = c.runs.flatMap(([v, k]) => Array<Px>(k).fill(v));
    const canvas = Math.round(c.page) * c.dpr; // device px of our canvas origin on the page
    const offset = c.origin - c.page + svgCanvasShift(mode, c.page, c.dpr);
    const dev0 = c.d0 - canvas;
    const got = axisCells(e, offset, c.len, c.dpr, dev0, px.length, mode, c.fast ? 'fast' : 'default');
    for (let k = 0; k < px.length; k++) {
      const centre = (dev0 + k + 0.5) / c.dpr;
      // clipped to the plot area; its outermost device pixels may be anti-aliased (the clip isn't snapped)
      if (centre < offset + 1 / c.dpr || centre >= offset + c.len - 1 / c.dpr) continue;
      const m = px[k];
      const g = got[k];
      pixels++;
      if (c.page % 1) fracPixels++;
      if (!c.fast) defaultPixels++;
      let ok: boolean;
      if (typeof m === 'number') ok = g === m;
      else if (m[0] === '?') {
        unknown++; // a blend of more than two cells (cells under a device pixel, smoothed)
        ok = true;
      }
      else if (m[0] === 'tie') {
        ties++;
        ok = g === m[1] || g === m[2];
      } else {
        // a blend the browser made (WebKit's smoothing, anti-aliased image edges): either side, or a
        // cell between them (consecutive palette colours are collinear, so [k, k+2] may be [k+1, k+2])
        blends++;
        ok = g === m[0] || g === m[1] || (m[0] >= 0 && m[1] >= 0 && g > Math.min(m[0], m[1]) && g < Math.max(m[0], m[1]));
      }
      if (!ok) (c.fast ? bad : badDefault).push(`${c.axis}@${c.dpr} n=${c.n} rev=${c.rev} page=${c.page} origin=${c.origin} start=${c.start} size=${c.size} px ${c.d0 + k}: want ${JSON.stringify(m)} got ${g}`);
    }
  }
  return { mode, bad, badDefault, pixels, ties, blends, unknown, fracPixels, defaultPixels };
}

describe('heatmapImageMode', () => {
  it('follows Plotly: Safari / WKWebView / iOS user agents get the bricks image', () => {
    expect(heatmapImageMode('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15')).toBe('bricks');
    expect(heatmapImageMode('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe('bricks');
    expect(heatmapImageMode('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1')).toBe('bricks');
    expect(heatmapImageMode('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:159.0) Gecko/20100101 Firefox/159.0')).toBe('snapped');
    expect(heatmapImageMode('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36')).toBe('nearest');
  });
});

describe('axisCells against real Plotly', () => {
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    it(`${engine}: every device pixel shows the cell Plotly's image shows`, () => {
      const fx = load(engine);
      const r = compare(fx);
      expect(r.mode).toBe({ chromium: 'nearest', firefox: 'snapped', webkit: 'bricks' }[engine]);
      expect(r.pixels).toBeGreaterThan(200000);
      expect(r.fracPixels).toBeGreaterThan(30000); // graph div at fractional page offsets
      expect(r.defaultPixels).toBeGreaterThan(25000); // irregular cells: Plotly's default path
      // the fast image: exact (Chromium ties aside); WebKit has none
      expect(r.bad.slice(0, 10)).toEqual([]);
      // the default image is smoothed by the browser. Chromium and WebKit: one irregular grid of cells under
      // 1.5 px reads as 3-cell blends (6 px). WebKit's filter isn't plain bilinear: with a fractional image
      // start it can also keep the previous brick one device pixel longer (67 more px of ~210k, one cell off)
      const allowed = { chromium: 6, firefox: 0, webkit: 73 }[engine]!;
      expect(r.badDefault.length).toBeLessThanOrEqual(allowed);
    });
  }

  it('Chromium ties are the only pixels it decides by noise, and there are some', () => {
    const r = compare(load('chromium'));
    expect(r.ties).toBeGreaterThan(100);
    expect(compare(load('firefox')).ties).toBe(0);
  });

  it('a pixel centre on a cell boundary', () => {
    // hover-parity's heatmap: 4 cells over 531 px from x = 80, dpr 2: the 3|4 boundary is device pixel 956's centre
    const e531 = [0, 132.75, 265.5, 398.25, 531];
    expect(axisCells(e531, 80, 531, 2, 956, 1, 'nearest')[0]).toBe(2); // float32(1/531) rounds down: lower cell
    expect(axisCells(e531, 80, 531, 2, 956, 1, 'snapped')[0]).toBe(2); // Firefox: lower cell
    const e539 = [0, 134.75, 269.5, 404.25, 539];
    expect(axisCells(e539, 80, 539, 2, 429, 1, 'nearest')[0]).toBe(1); // float32(1/539) rounds up: upper cell
    expect(axisCells(e539, 80, 539, 2, 429, 1, 'snapped')[0]).toBe(0);
  });

  it("Plotly's _islinear test (heatmap/calc.js scaleIsLinear) on the given x / y", () => {
    expect(scaleIsLinear([])).toBe(true); // x0/dx: no array
    expect(scaleIsLinear([5])).toBe(true);
    expect(scaleIsLinear([0, 1, 2, 3])).toBe(true);
    expect(scaleIsLinear([0, 1, 2.009, 3])).toBe(true); // within 1% of the mean step
    expect(scaleIsLinear([0, 1, 2.02, 3])).toBe(false);
    expect(scaleIsLinear([0, 1, 5])).toBe(false); // hover-parity heatmap-uneven
  });

  it('svg vs canvas snapping at a fractional page offset', () => {
    // WebKit: svg to device px, canvas to CSS px; Chromium / Firefox: both to CSS px
    expect(svgCanvasShift('bricks', 16.25, 2)).toBe(0.5); // svg 32.5 -> 33 dev, canvas 16 css = 32 dev
    expect(svgCanvasShift('bricks', 16.5, 2)).toBe(-0.5); // svg 33 dev, canvas 17 css = 34 dev
    expect(svgCanvasShift('bricks', 16.75, 2)).toBe(0);
    expect(svgCanvasShift('bricks', 16.5, 1)).toBe(0);
    expect(svgCanvasShift('nearest', 16.25, 2)).toBe(0);
    expect(svgCanvasShift('snapped', 16.5, 2)).toBe(0);
  });

  it('reversed axes and the bricks clip', () => {
    // 4 cells over [0, 400] px on a 400 px axis, pixels running against the data
    const e = [400, 300, 200, 100, 0];
    const c = axisCells(e, 10, 400, 1, 10, 400, 'nearest');
    expect([c[0], c[99], c[100], c[399]]).toEqual([3, 3, 2, 0]);
    // bricks: an image wider than 2 plot lengths is clipped to [-len/2, 1.5 len]
    const b = axisCells([-1000, 50, 2000], 0, 100, 1, 0, 100, 'nearest', 'default');
    expect([b[0], b[49], b[50], b[99]]).toEqual([0, 0, 1, 1]);
    expect(Array.from(axisCells([500, 600], 0, 100, 1, 0, 100, 'snapped')).every((v) => v === -1)).toBe(true);
  });
});

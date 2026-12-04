// Bar-trace fixtures from real Plotly (plotly.js-dist-min 4.3.1) for packages/hyperplot/test/bar.test.ts.
//
//   node bench/gen-fixtures-bar.mjs
//
// For every figure: newPlot in a 700x450 div, then dump the full trace
// attributes, the full layout's bar settings and axes, gd.calcdata (p, s, b,
// w, x/y, p0/p1/s0/s1, ph0/ph1, pts, _outmost, cd[0].t), trace._extremes, the
// DOM (each bar's path `d` and style) and Plotly.Fx.hover results
// (gd._hoverdata + label texts) at a few targets. `recordFigures` is shared
// with bench/gen-fixtures-histogram.mjs.
//
// JSON can't hold NaN/undefined/typed arrays, so inputs use markers that this
// script and the tests decode: '__NaN__', '__undefined__', '__Infinity__',
// {"__typed": "Float64Array", "data": [...]}, and generated data
// {"__gen": "normals" | "ints" | "range" | "dates", ...} (seeded, see GEN).
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(ROOT, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');

// ---------------------------------------------------------------- generated data
// (copied verbatim into the page and mirrored by the tests' decoder)
export function GEN(spec) {
  let seed = spec.seed | 0;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [];
  const n = spec.n;
  if (spec.__gen === 'normals') {
    const digits = spec.digits === undefined ? 3 : spec.digits;
    const k = Math.pow(10, digits);
    for (let i = 0; i < n; i++) {
      const u = 1 - rnd();
      const v = rnd();
      const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      out.push(Math.round((spec.mean + spec.sd * z) * k) / k);
    }
  } else if (spec.__gen === 'ints') {
    for (let i = 0; i < n; i++) out.push(spec.lo + Math.floor(rnd() * (spec.hi - spec.lo + 1)));
  } else if (spec.__gen === 'range') {
    for (let i = 0; i < n; i++) out.push(spec.start + i * spec.step);
  } else if (spec.__gen === 'dates') {
    // ISO strings: start + a random multiple of `unit` ms up to `span` units
    for (let i = 0; i < n; i++) {
      const ms = spec.start + Math.floor(rnd() * spec.span) * spec.unit;
      out.push(new Date(ms).toISOString().replace('T', ' ').replace(/(\.000)?Z$/, '').replace(/ 00:00:00$/, ''));
    }
  }
  return out;
}

export function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function normals(n, seed, mean = 0, sd = 1, digits = 2) {
  return GEN({ __gen: 'normals', n, seed, mean, sd, digits });
}

// ---------------------------------------------------------------- figures
/** a deterministic spread of plot-area px targets in each hover mode (fx/hover.js cross-trace checks) */
export function sweep(n, modes = ['closest', 'x', 'y']) {
  const out = [];
  for (const hovermode of modes) {
    for (let i = 0; i < n; i++) out.push({ px: [10 + Math.round((i * 520) / (n - 1)), 10 + Math.round((((i * 7) % n) * 250) / (n - 1))], hovermode });
  }
  return out;
}

/**
 * hover targets: {bar: [trace, item, fp, fs]} (fractions across the bar's
 * p0..p1 and s0..s1; px offsets dx/dy optional), {px: [x, y]}; hovermode optional.
 */
const cats = ['a', 'b', 'c', 'd'];
const BAR_FIGURES = [
  {
    name: 'group-v-category',
    data: [
      { type: 'bar', x: cats, y: [3, 5, -2, 4], name: 'A' },
      { type: 'bar', x: cats, y: [2, -1, 6, 3], name: 'B' },
      { type: 'bar', x: ['b', 'c', 'e'], y: [4, 2, 1], name: 'C' },
    ],
    hovers: [...sweep(13), { bar: [1, 2, 0.5, 0.5] }, { bar: [0, 0, 0.5, 0.9], hovermode: 'x' }, { bar: [2, 2, 0.5, 0.5] }, { px: [5, 200] }],
  },
  {
    name: 'group-h-numeric',
    data: [
      { type: 'bar', orientation: 'h', y: [1, 2, 3, 5], x: [4, 7, 1, 3], name: 'h1' },
      { type: 'bar', orientation: 'h', y: [1, 2, 3, 5], x: [-2, 3, 5, 2], name: 'h2' },
    ],
    layout: { bargap: 0.3, bargroupgap: 0.1 },
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [1, 3, 0.2, 0.8] }, { bar: [0, 2, 0.5, 0.5], hovermode: 'y' }],
  },
  {
    name: 'stack-v-mixed',
    data: [
      { type: 'bar', x: [1, 2, 3, 4, 5], y: [2, 3, -1, 4, 2] },
      { type: 'bar', x: [1, 2, 3, 4, 5], y: [1, -2, 3, 2, 5] },
      { type: 'bar', x: [1, 2, 3, 4, 5], y: [3, 1, 2, -3, 1] },
    ],
    layout: { barmode: 'stack' },
    hovers: [...sweep(13), { bar: [1, 1, 0.5, 0.5] }, { bar: [2, 4, 0.5, 0.5] }, { bar: [0, 2, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'stack-h-category',
    data: [
      { type: 'bar', orientation: 'h', y: ['p', 'q', 'r'], x: [5, 2, 3], name: 's1' },
      { type: 'bar', orientation: 'h', y: ['p', 'q', 'r'], x: [1, 4, 2], name: 's2' },
    ],
    layout: { barmode: 'stack' },
    hovers: [{ bar: [1, 0, 0.5, 0.5] }, { bar: [0, 2, 0.5, 0.1], hovermode: 'y' }],
  },
  {
    name: 'relative-v-mixed',
    data: [
      { type: 'bar', x: [1, 2, 3, 4], y: [1, -4, 3, -2] },
      { type: 'bar', x: [1, 2, 3, 4], y: [-2, 3, -1, -1] },
      { type: 'bar', x: [1, 2, 3, 4], y: [3, 2, null, 5] },
    ],
    layout: { barmode: 'relative' },
    hovers: [...sweep(13), { bar: [1, 0, 0.5, 0.5] }, { bar: [1, 1, 0.5, 0.5] }, { bar: [2, 3, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'relative-h',
    data: [
      { type: 'bar', orientation: 'h', y: [0, 1, 2], x: [-3, 2, 1] },
      { type: 'bar', orientation: 'h', y: [0, 1, 2], x: [2, -2, 4] },
    ],
    layout: { barmode: 'relative' },
    hovers: [{ bar: [0, 0, 0.5, 0.5] }, { bar: [1, 1, 0.5, 0.5], hovermode: 'y' }],
  },
  {
    name: 'overlay-v-translucent',
    data: [
      { type: 'bar', x: [1, 2, 3, 4], y: [5, 3, 4, 7], marker: { color: 'rgba(31,119,180,0.5)' } },
      { type: 'bar', x: [1, 2, 3, 4], y: [3, 6, 2, 2], opacity: 0.6 },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [1, 0, 0.5, 0.5] }, { bar: [0, 0, 0.5, 0.9] }, { bar: [0, 3, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'overlay-h-width-array',
    data: [
      { type: 'bar', orientation: 'h', y: [1, 2, 3], x: [3, 1, 2], width: [0.8, 0.4, 1.2] },
      { type: 'bar', orientation: 'h', y: [1, 2, 3], x: [1, 2, 3], width: 0.3 },
    ],
    layout: { barmode: 'overlay' },
    hovers: [...sweep(13), { bar: [0, 2, 0.9, 0.5] }, { bar: [1, 1, 0.5, 0.5] }],
  },
  {
    name: 'base-group',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, 3, 1], base: 1 },
      { type: 'bar', x: [1, 2, 3], y: [-2, 4, 2], base: [0, -1, 2] },
      { type: 'bar', x: [1, 2, 3], y: [1, 1, 1] },
    ],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [1, 0, 0.5, 0.5] }, { bar: [1, 2, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'base-stack-excluded',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, 3, 1] },
      { type: 'bar', x: [1, 2, 3], y: [1, 2, 2] },
      { type: 'bar', x: [1, 2, 3], y: [1, 1, 1], base: [5, 6, 3] },
    ],
    layout: { barmode: 'stack' },
    hovers: [{ bar: [2, 1, 0.5, 0.5] }, { bar: [1, 2, 0.5, 0.5] }],
  },
  {
    name: 'width-offset-arrays',
    data: [
      { type: 'bar', x: [1, 2, 3, 4], y: [3, 2, 4, 1], width: [0.2, 0.4, 0.6, 0.8], offset: [-0.4, -0.2, 0, 0.1] },
      { type: 'bar', x: [1, 2, 3, 4], y: [2, 2, 3, 3], width: 0.25 },
      { type: 'bar', x: [1, 2, 3, 4], y: [1, 3, 2, 2], offset: 0.1 },
      { type: 'bar', x: [1, 2, 3, 4], y: [2, 1, 1, 2] },
    ],
    hovers: [...sweep(13), { bar: [0, 3, 0.5, 0.5] }, { bar: [1, 1, 0.5, 0.5] }, { bar: [2, 2, 0.5, 0.5] }],
  },
  {
    name: 'offsetgroup-group',
    data: [
      { type: 'bar', x: cats, y: [1, 2, 3, 4], offsetgroup: 'A' },
      { type: 'bar', x: cats, y: [2, 1, 2, 1], offsetgroup: 'A' },
      { type: 'bar', x: cats, y: [3, 3, 1, 2], offsetgroup: 'B' },
      { type: 'bar', x: cats, y: [1, 4, 2, 3], offsetgroup: 'C', alignmentgroup: 'g2' },
    ],
    hovers: [{ bar: [2, 1, 0.5, 0.5] }, { bar: [0, 0, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'offsetgroup-relative',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, -1, 3], offsetgroup: 'a' },
      { type: 'bar', x: [1, 2, 3], y: [1, 2, -2], offsetgroup: 'a' },
      { type: 'bar', x: [1, 2, 3], y: [4, 1, 2], offsetgroup: 'b' },
    ],
    layout: { barmode: 'relative' },
    hovers: [{ bar: [1, 0, 0.5, 0.5] }, { bar: [2, 2, 0.5, 0.5] }],
  },
  {
    name: 'alignmentgroup-group',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, 3, 1], alignmentgroup: 'one', offsetgroup: '1' },
      { type: 'bar', x: [1, 2, 3], y: [1, 2, 3], alignmentgroup: 'one', offsetgroup: '2' },
      { type: 'bar', x: [1, 2, 3], y: [3, 1, 2], alignmentgroup: 'two' },
    ],
    hovers: [{ bar: [2, 1, 0.5, 0.5] }],
  },
  {
    name: 'dates-group-v',
    data: [
      { type: 'bar', x: ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-05'], y: [3, 5, 2, 4] },
      { type: 'bar', x: ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-05'], y: [1, 2, 4, 3] },
    ],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [1, 3, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'dates-gantt-h-base',
    data: [
      {
        type: 'bar',
        orientation: 'h',
        y: ['task 1', 'task 2', 'task 3'],
        x: [3 * 86400000, 5 * 86400000, 2.5 * 86400000],
        base: ['2024-03-01', '2024-03-03', '2024-03-07 12:00'],
      },
    ],
    layout: { xaxis: { type: 'date' } },
    hovers: [{ bar: [0, 1, 0.5, 0.5] }],
  },
  {
    name: 'log-size-axis',
    data: [
      { type: 'bar', x: [1, 2, 3, 4], y: [1, 10, 1000, 25000] },
      { type: 'bar', x: [1, 2, 3, 4], y: [5, 0.5, 300, 40] },
    ],
    layout: { yaxis: { type: 'log' } },
    hovers: [{ bar: [0, 2, 0.5, 0.5] }, { bar: [1, 1, 0.5, 0.5] }],
  },
  {
    name: 'gaps',
    data: [
      { type: 'bar', x: [1, 2, null, 4, 5, 6], y: [2, null, 3, 'x', 4, 1] },
      { type: 'bar', x: [1, 2, 3, 4, 5, 6], y: [1, 2, 3, null, 2, '__NaN__'] },
    ],
    layout: { barmode: 'stack' },
    hovers: [{ bar: [0, 4, 0.5, 0.5] }, { bar: [1, 2, 0.5, 0.5] }],
  },
  {
    name: 'barnorm-percent-stack',
    data: [
      { type: 'bar', x: cats, y: [1, 2, 3, 4] },
      { type: 'bar', x: cats, y: [3, 2, 1, 0] },
      { type: 'bar', x: cats, y: [1, 1, 1, 1] },
    ],
    layout: { barmode: 'stack', barnorm: 'percent' },
    hovers: [{ bar: [1, 1, 0.5, 0.5] }],
  },
  {
    name: 'barnorm-fraction-group',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, 6, 1] },
      { type: 'bar', x: [1, 2, 3], y: [2, 2, 3] },
    ],
    layout: { barmode: 'group', barnorm: 'fraction' },
    hovers: [{ bar: [0, 1, 0.5, 0.5] }],
  },
  {
    name: 'barnorm-percent-relative',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, -6, 1] },
      { type: 'bar', x: [1, 2, 3], y: [-2, 2, 3] },
      { type: 'bar', x: [1, 2, 3], y: [4, -1, -2] },
    ],
    layout: { barmode: 'relative', barnorm: 'percent' },
    hovers: [{ bar: [1, 0, 0.5, 0.5] }, { bar: [2, 2, 0.5, 0.5] }],
  },
  {
    name: 'barnorm-overlay-base',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, 6, 1], base: 1 },
      { type: 'bar', x: [1, 2, 3], y: [2, 2, 3] },
    ],
    layout: { barmode: 'stack', barnorm: 'fraction' },
  },
  {
    name: 'line-gapless-styles',
    data: [
      {
        type: 'bar',
        x: [1, 2, 3, 4, 5],
        y: [3, 1, 4, 1, 5],
        marker: { color: ['red', 'rgba(0,128,0,0.4)', '#00f', 'orange', 'purple'], opacity: [1, 0.5, 0.8, 1, 0.3], line: { color: '#222', width: 1.5 } },
      },
      { type: 'bar', x: [1, 2, 3, 4, 5], y: [2, 2, 2, 2, 2], marker: { line: { width: [0, 1, 2, 3, 0.5], color: ['#111', '#222', '#333', '#444', '#555'] } } },
    ],
    layout: { bargap: 0, bargroupgap: 0 },
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [1, 3, 0.5, 0.5] }],
  },
  {
    name: 'x0-dx-and-y0-dy',
    data: [
      { type: 'bar', y: [3, 1, 2], x0: 5, dx: 2 },
      { type: 'bar', x: [1, 2, 4], y0: 1, dy: 0.5 },
    ],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [1, 2, 0.5, 0.5] }],
  },
  {
    name: 'many-thin-bars',
    data: [
      { type: 'bar', x: { __gen: 'range', n: 1500, start: 0, step: 1 }, y: { __gen: 'normals', n: 1500, seed: 11, mean: 10, sd: 4, digits: 2 } },
      { type: 'bar', x: { __gen: 'range', n: 1500, start: 0.5, step: 1 }, y: { __gen: 'normals', n: 1500, seed: 12, mean: 3, sd: 2, digits: 2 } },
    ],
    hovers: [{ bar: [0, 700, 0.5, 0.5] }, { bar: [1, 12, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'zeros-blank',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [0, 2, 0], marker: { line: { width: 2, color: 'black' } } },
      { type: 'bar', x: [1, 2, 3], y: [0, 1, 3] },
    ],
    hovers: [{ bar: [0, 0, 0.5, 0.5] }, { bar: [1, 2, 0.5, 0.5] }],
  },
  {
    name: 'colorscale-marker',
    data: [{ type: 'bar', x: [1, 2, 3, 4, 5], y: [2, 4, 3, 5, 1], marker: { color: [2, 4, 3, 5, 1], colorscale: 'Viridis' } }],
    hovers: [{ bar: [0, 3, 0.5, 0.5] }],
  },
  {
    name: 'text-customdata-ids',
    data: [
      {
        type: 'bar',
        x: ['u', 'v', 'w'],
        y: [5, 3, 4],
        hovertext: ['ht u', '', 'ht w'],
        customdata: [[1, 'one'], [2, 'two'], [3, 'three']],
        ids: ['id-u', 'id-v', 'id-w'],
        hovertemplate: '%{x}: %{y}<extra>%{customdata[1]}</extra>',
      },
      { type: 'bar', x: ['u', 'v', 'w'], y: [1, 2, 3], hovertext: 'same', textposition: 'none', text: ['t1', 't2', 't3'] },
    ],
    hovers: [{ bar: [0, 2, 0.5, 0.5] }, { bar: [1, 1, 0.5, 0.5] }, { bar: [0, 1, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'single-bar',
    data: [{ type: 'bar', x: [7], y: [3] }],
    hovers: [{ bar: [0, 0, 0.5, 0.5] }],
  },
  {
    name: 'legendonly-and-hidden',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [3, 2, 1], visible: 'legendonly' },
      { type: 'bar', x: [1, 2, 3], y: [1, 2, 3], visible: false },
      { type: 'bar', x: [1, 2, 3], y: [2, 2, 2] },
      { type: 'bar', x: [1, 2, 3], y: [4, 1, 2] },
    ],
    hovers: [{ bar: [3, 0, 0.5, 0.5] }],
  },
  {
    name: 'typed-arrays',
    data: [
      { type: 'bar', x: { __typed: 'Float64Array', data: [1, 2, 3, 4] }, y: { __typed: 'Float32Array', data: [1.1, -2.2, 3.3, 0.7] } },
      { type: 'bar', x: { __typed: 'Int32Array', data: [1, 2, 3, 4] }, y: { __typed: 'Float64Array', data: [2, 1, -1, 3] } },
    ],
    layout: { barmode: 'relative' },
    hovers: [{ bar: [0, 1, 0.5, 0.5] }],
  },
  // fx/hover.js cross-trace rules: the x/y-mode winning point and re-search,
  // category filters, hoverinfo 'skip', hoverdistance 0
  {
    name: 'hover-x-overlay-research',
    data: [
      { type: 'bar', x: [1, 2, 3, 4], y: [4, 3, 2, 1] },
      { type: 'bar', x: [1.5, 2.5, 3.5], y: [1, 2, 3] },
    ],
    layout: { barmode: 'overlay', hovermode: 'x' },
    hovers: [{ px: [260, 300] }, { px: [100, 300] }, { px: [180, 50] }, { px: [420, 380] }, { px: [330, 200], hovermode: 'closest' }, { px: [300, 300], hovermode: 'y' }, { px: [260, 300], hovermode: 'x unified' }],
  },
  {
    name: 'hover-y-vertical-research',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [3, -1, 2] },
      { type: 'bar', x: [1, 2, 3], y: [1, 2, 1] },
    ],
    hovers: [{ bar: [0, 0, 0.5, 0.5], hovermode: 'y' }, { bar: [1, 1, 0.5, 0.9], hovermode: 'y' }, { bar: [0, 1, 0.5, 0.5], hovermode: 'y' }, { bar: [1, 0, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'hover-h-stack-research',
    data: [
      { type: 'bar', orientation: 'h', y: [1, 2, 3, 4], x: [2, 5, 1, 3] },
      { type: 'bar', orientation: 'h', y: [1.5, 2, 3.5], x: [3, 1, 4] },
      { type: 'bar', orientation: 'h', y: [1, 2, 3, 4], x: [1, 1, 2, 2] },
    ],
    layout: { barmode: 'stack', hovermode: 'y' },
    hovers: [...sweep(13), { bar: [1, 0, 0.5, 0.5] }, { bar: [2, 3, 0.5, 0.5] }, { px: [80, 120] }, { px: [450, 330] }, { bar: [0, 1, 0.2, 0.5], hovermode: 'x' }],
  },
  {
    name: 'hover-category-x-filters',
    data: [
      { type: 'bar', x: ['a', 'b', 'c'], y: [3, 1, 2] },
      { type: 'bar', x: ['b', 'c', 'd'], y: [2, 4, 1] },
      { type: 'bar', x: ['a', 'd'], y: [1, 3], width: 1.8 },
    ],
    layout: { barmode: 'overlay', hovermode: 'x' },
    hovers: [...sweep(13), { bar: [0, 1, 0.5, 0.5] }, { bar: [2, 0, 0.9, 0.5] }, { bar: [1, 2, 0.2, 0.5] }, { px: [5, 100] }, { px: [690, 380] }],
  },
  {
    name: 'hover-dates-x-research',
    data: [
      { type: 'bar', x: ['2024-01-01', '2024-01-03', '2024-01-05'], y: [3, 5, 2] },
      { type: 'bar', x: ['2024-01-02', '2024-01-03 12:00', '2024-01-06'], y: [1, 2, 4] },
    ],
    layout: { barmode: 'overlay', hovermode: 'x' },
    hovers: [...sweep(13), { bar: [0, 1, 0.5, 0.5] }, { bar: [1, 1, 0.5, 0.5] }, { bar: [1, 2, 0.1, 0.5] }, { px: [300, 100] }],
  },
  {
    name: 'hoverinfo-skip',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [3, 1, 2] },
      { type: 'bar', x: [1, 2, 3], y: [2, 2, 2] },
      { type: 'bar', x: [1, 2, 3], y: [1, 3, 1], hoverinfo: 'skip' },
    ],
    hovers: [{ bar: [2, 1, 0.5, 0.5] }, { bar: [2, 1, 0.5, 0.5], hovermode: 'x' }, { bar: [0, 1, 0.5, 0.5] }],
  },
  {
    name: 'hoverdistance-zero',
    data: [{ type: 'bar', x: [1, 2, 3], y: [3, 1, 2] }],
    layout: { hoverdistance: 0 },
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [0, 1, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'hoverdistance-unlimited',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [3, 1, 2] },
      { type: 'bar', x: [1, 2, 3], y: [1, 2, 1] },
    ],
    layout: { hoverdistance: -1, spikedistance: -1 },
    hovers: [{ px: [250, 30] }, { px: [250, 30], hovermode: 'x' }, { px: [600, 20], hovermode: 'y' }],
  },
  {
    name: 'hoverinfo-array',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [3, 1, 2], hoverinfo: ['x', 'y', 'all'], customdata: [7, 8, 9] },
      { type: 'bar', x: [1, 2, 3], y: [2, 2, 1], hoverinfo: ['name', 'y', 'x+y'], hovertemplate: '%{y}' },
    ],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [1, 0, 0.5, 0.5] }, { bar: [0, 2, 0.5, 0.5], hovermode: 'x' }],
  },
  // typed-array NaN sizes are numbers to Plotly: they poison a stack's running total
  {
    name: 'typed-nan-stack',
    data: [
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: [1, 2, 3] } },
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: ['__NaN__', 5, '__NaN__'] } },
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: [2, 2, 2] } },
    ],
    layout: { barmode: 'stack' },
    hovers: [{ bar: [2, 0, 0.5, 0.5] }, { bar: [1, 1, 0.5, 0.5] }],
  },
  {
    name: 'typed-nan-relative-norm',
    data: [
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: [1, -2, 3] } },
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: ['__NaN__', -5, 4] } },
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: [2, '__NaN__', -2] } },
      { type: 'bar', x: [0, 1, 2], y: [1, 1, '__NaN__'] },
    ],
    layout: { barmode: 'relative', barnorm: 'percent' },
    hovers: [{ bar: [2, 0, 0.5, 0.5] }],
  },
  {
    name: 'typed-nan-group-norm',
    data: [
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: [1, 2, 3] } },
      { type: 'bar', x: { __typed: 'Float64Array', data: [0, 1, 2] }, y: { __typed: 'Float64Array', data: ['__NaN__', 2, 1] } },
    ],
    layout: { barmode: 'group', barnorm: 'fraction' },
  },
  {
    name: 'invalid-colors',
    data: [
      { type: 'bar', x: [1, 2, 3, 4, 5], y: [1, 2, 3, 2, 1], marker: { color: ['red', null, 'notacolor', 'rgba(0,0,255,0.3)', '#0f0'] } },
      { type: 'bar', x: [1, 2, 3, 4, 5], y: [2, 1, 2, 1, 2], marker: { line: { width: 2, color: ['#111', null, 'nope', '#444', '#555'] } } },
    ],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }],
  },
  {
    name: 'single-trace-hoverinfo-reversed',
    data: [{ type: 'bar', x: [10, 20, 40], y: [-1, 4, 2], hoverinfo: 'y+text', text: 'T', textposition: 'none' }],
    layout: { xaxis: { autorange: 'reversed' } },
    hovers: [{ bar: [0, 1, 0.5, 0.5] }, { bar: [0, 0, 0.5, 0.5] }],
  },
  {
    name: 'nolen-first-axis-type',
    data: [
      { type: 'bar', x: ['a', 'b'], y: [] },
      { type: 'bar', x: [1, 2], y: [1, 2] },
    ],
  },
];

// ---------------------------------------------------------------- recorder
/** Record figures with real Plotly into `outDir` (index.json lists them). */
export async function recordFigures(figures, outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) if (f.endsWith('.json')) rmSync(join(outDir, f));

  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent('<div id="gd" style="width:700px;height:450px"></div>');
  await page.addScriptTag({ path: PLOTLY });
  await page.addScriptTag({ content: `window.GEN = ${GEN.toString()};` });

  const index = [];
  for (const fig of figures) {
    const result = await page.evaluate(async (fig) => {
      const decode = (v) => {
        if (v === '__NaN__') return NaN;
        if (v === '__undefined__') return undefined;
        if (v === '__Infinity__') return Infinity;
        if (Array.isArray(v)) return v.map(decode);
        if (v && typeof v === 'object') {
          if (v.__typed) return globalThis[v.__typed].from(v.data.map(decode));
          if (v.__gen) return window.GEN(v);
          const o = {};
          for (const k of Object.keys(v)) o[k] = decode(v[k]);
          return o;
        }
        return v;
      };
      const enc = (v) => {
        if (v === undefined) return '__undefined__';
        if (typeof v === 'number' && !Number.isFinite(v)) return Number.isNaN(v) ? '__NaN__' : v > 0 ? '__Infinity__' : '__-Infinity__';
        if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v, enc);
        if (v && typeof v === 'object') {
          const o = {};
          for (const k of Object.keys(v)) o[k] = enc(v[k]);
          return o;
        }
        return v;
      };
      const gd = document.getElementById('gd');
      Plotly.purge(gd);
      const data = decode(fig.data);
      const layout = decode(fig.layout || {});
      await Plotly.newPlot(gd, data, { width: 700, height: 450, ...layout });
      const fl = gd._fullLayout;
      const axOut = (ax) => ({
        type: ax.type,
        range: ax.range.slice(),
        autorange: ax.autorange,
        _m: ax._m,
        _b: ax._b,
        _offset: ax._offset,
        _length: ax._length,
        _categories: ax._categories ? ax._categories.slice() : [],
        _minDtick: enc(ax._minDtick),
        _forceTick0: enc(ax._forceTick0),
        dtick: ax.dtick,
        tick0: ax.tick0,
        hoverformat: ax.hoverformat,
      });
      const FULL_KEYS = [
        'type', 'visible', 'name', 'orientation', 'base', 'width', 'offset', 'offsetgroup', 'alignmentgroup', '_offsetIndex',
        'opacity', 'showlegend', 'legendgroup', 'hoverinfo', 'hovertemplate', 'hovertext', 'text', 'x0', 'dx', 'y0', 'dy', '_length',
        'xhoverformat', 'yhoverformat', 'xaxis', 'yaxis', 'index', 'uid',
        'histfunc', 'histnorm', 'cumulative', 'xbins', 'ybins', 'nbinsx', 'nbinsy', 'autobinx', 'autobiny', 'bingroup', '_xbingroup', '_ybingroup',
        'xbingroup', 'ybingroup',
      ];
      const big = (a) => a && a.length > 2000;
      const traces = gd._fullData.map((tr, i) => {
        const full = {};
        for (const k of FULL_KEYS) if (k in tr) full[k] = big(tr[k]) ? { len: tr[k].length } : enc(tr[k]);
        if (tr.marker) {
          const m = tr.marker;
          full.marker = {
            color: big(m.color) ? { len: m.color.length } : enc(m.color),
            opacity: enc(m.opacity),
            line: m.line ? { color: enc(m.line.color), width: enc(m.line.width) } : undefined,
            cornerradius: enc(m.cornerradius),
          };
        }
        const cd = gd.calcdata[i];
        const out = { index: i, full, arrayAttrs: tr._arrayAttrs ? tr._arrayAttrs.slice() : [] };
        if (!cd || !cd[0] || tr.visible !== true) return out;
        if (tr.type === 'histogram2d') {
          const c0 = cd[0];
          out.hist2d = {
            z: enc(c0.z),
            x: enc(c0.x),
            y: enc(c0.y),
            xRanges: enc(c0.xRanges),
            yRanges: enc(c0.yRanges),
            zmin: c0.zmin,
            zmax: c0.zmax,
            ptsLen: c0.pts ? c0.pts.map((row) => row.map((p) => p.length)) : null,
            x0: enc(tr.x0 ?? c0.x0),
          };
          out.full.xbins = enc(tr.xbins);
          out.full.ybins = enc(tr.ybins);
        } else {
          const t0 = cd[0].t || {};
          const t = {};
          for (const k of ['barwidth', 'poffset', 'bargroupwidth', 'bardelta', 'offsetindex']) if (k in t0) t[k] = enc(t0[k]);
          out.t = t;
          out.width1 = enc(cd[0].width1);
          const KEYS = ['p', 's', 'b', 'hasB', 'w', 'x', 'y', 'p0', 'p1', 's0', 's1', 'ph0', 'ph1', '_outmost', 'isBlank', 'i'];
          const totalPts = cd.reduce((a, d) => a + (d.pts ? d.pts.length : 0), 0);
          out.items = cd.map((d) => {
            const o = {};
            for (const k of KEYS) if (k in d) o[k] = enc(d[k]);
            if (d.pts) {
              o.ptsLen = d.pts.length;
              if (totalPts <= 3000) o.pts = d.pts.slice();
              else o.ptsSum = d.pts.reduce((a, b) => a + b, 0);
            }
            return o;
          });
          const ext = {};
          for (const [ax, e] of Object.entries(tr._extremes || {})) {
            ext[ax] = { min: e.min.map((m) => ({ val: m.val, pad: m.pad, extrapad: m.extrapad })), max: e.max.map((m) => ({ val: m.val, pad: m.pad, extrapad: m.extrapad })) };
          }
          out.extremes = ext;
        }
        return out;
      });
      // DOM, keyed by the trace index bound to each group
      for (const g of gd.querySelectorAll('.barlayer g.trace')) {
        const cd = g.__data__;
        const ti = cd[0].trace.index;
        const paths = [...g.querySelectorAll('g.point path')];
        traces[ti].dom = {
          d: paths.map((p) => p.getAttribute('d')),
          fill: paths.slice(0, 300).map((p) => p.style.fill),
          stroke: paths.slice(0, 300).map((p) => p.style.stroke),
          strokeWidth: paths.slice(0, 300).map((p) => p.style.strokeWidth),
          opacity: paths.slice(0, 300).map((p) => p.style.opacity),
          traceOpacity: g.style.opacity,
          shapeRendering: g.getAttribute('shape-rendering'),
        };
      }
      // hovers
      const hovers = [];
      const xa = fl.xaxis;
      const ya = fl.yaxis;
      const hoverClean = (p) => {
        const o = {};
        for (const k of Object.keys(p)) {
          if (['data', 'fullData', 'xaxis', 'yaxis'].includes(k)) continue;
          o[k] = Array.isArray(p[k]) && p[k].length > 2000 ? { len: p[k].length, sum: p[k].reduce((a, b) => a + b, 0) } : enc(p[k]);
        }
        return o;
      };
      for (const h of fig.hovers || []) {
        let xpx;
        let ypx;
        if (h.px) [xpx, ypx] = h.px;
        else if (h.bar) {
          const [ti, k, fp, fs] = h.bar;
          const d = gd.calcdata[ti][k];
          const tr = gd.calcdata[ti][0].trace;
          const isH = tr.orientation === 'h';
          const pa = isH ? ya : xa;
          const sa = isH ? xa : ya;
          const ppx = pa.c2p(d.p0 + fp * (d.p1 - d.p0));
          const s0 = sa.c2p(d.s0, true);
          const s1 = sa.c2p(d.s1, true);
          const spx = s0 + fs * (s1 - s0);
          if (isH) [xpx, ypx] = [spx, ppx];
          else [xpx, ypx] = [ppx, spx];
          xpx += h.dx || 0;
          ypx += h.dy || 0;
        }
        Plotly.Fx.unhover(gd);
        await new Promise((r) => setTimeout(r, 60));
        Plotly.Fx.hover(gd, { xpx, ypx, ...(h.hovermode ? { hovermode: h.hovermode } : {}) }, 'xy');
        await new Promise((r) => setTimeout(r, 60));
        const labels = [...gd.querySelectorAll('.hoverlayer g.hovertext')].map((g) => {
          const nums = g.querySelector('text.nums');
          const name = g.querySelector('text.name');
          return {
            nums: nums ? [...nums.querySelectorAll('tspan.line')].map((s) => s.textContent).join('<br>') || nums.textContent : null,
            name: name ? name.textContent : null,
          };
        });
        const axisText = [...gd.querySelectorAll('.hoverlayer g.axistext text')].map((t) => t.textContent);
        hovers.push({ target: h, hovermode: h.hovermode || fl.hovermode, xpx, ypx, hoverdata: (gd._hoverdata || []).map(hoverClean), labels, axisText });
      }
      Plotly.Fx.unhover(gd);
      const rect = gd.getBoundingClientRect();
      return {
        fullLayout: {
          barmode: fl.barmode,
          barnorm: fl.barnorm,
          bargap: fl.bargap,
          bargroupgap: fl.bargroupgap,
          hovermode: fl.hovermode,
          hoverdistance: fl.hoverdistance,
          spikedistance: fl.spikedistance,
          xaxis: axOut(xa),
          yaxis: axOut(ya),
          gdOffset: { left: rect.left, top: rect.top },
        },
        traces,
        hovers,
      };
    }, fig);
    const file = `${fig.name}.json`;
    writeFileSync(join(outDir, file), JSON.stringify({ name: fig.name, input: { data: fig.data, layout: fig.layout || {} }, ...result }) + '\n');
    index.push(file);
    console.log(`${fig.name}: ${result.traces.length} traces, ${result.hovers.length} hovers`);
  }
  writeFileSync(join(outDir, 'index.json'), JSON.stringify(index, null, 1) + '\n');
  await browser.close();
  console.log(`wrote ${index.length} figures to ${outDir}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await recordFigures(BAR_FIGURES, join(ROOT, 'packages/hyperplot/test/fixtures/bar'));
}

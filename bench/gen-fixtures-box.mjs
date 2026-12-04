// Box-trace fixtures from real Plotly (plotly.js-dist-min 4.3.1) for packages/hyperplot/test/box.test.ts.
//
//   node bench/gen-fixtures-box.mjs
//
// For every figure below: newPlot in a 700x450 div, then dump the full trace
// attributes, calcdata statistics (cd items, cd[0].t), trace._extremes, the axes'
// pixel transforms, the DOM (path.box / path.mean `d`, point transforms) and the
// result of Plotly.Fx.hover at a few targets (gd._hoverdata + the label texts).
// Inputs can't hold NaN/undefined/typed arrays in JSON, so they use markers
// that both this script and the test decode: '__NaN__', '__undefined__',
// '__Infinity__' and {"__typed": "Float64Array", "data": [...]}.
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(ROOT, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');
const OUT = join(ROOT, 'packages/hyperplot/test/fixtures/box');

// ---------------------------------------------------------------- data helpers
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normals(n, seed, mean = 0, sd = 1, digits = 3) {
  const r = mulberry32(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const u = 1 - r();
    const v = r();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    out.push(+(mean + sd * z).toFixed(digits));
  }
  return out;
}
const rep = (v, n) => Array.from({ length: n }, () => v);

const base = normals(30, 1, 5, 2);
const withOutliers = [...normals(25, 2, 10, 1.5), 22, -4, 18.5, 30];
const suspected = [...normals(30, 3, 0, 1), 3.1, -3.4, 7.5, -9, 4.2];

// ---------------------------------------------------------------- figures
/**
 * hover targets: {box: [trace, item, stat]} (stat: a calcdata key, px offset optional), {point: [trace, item, k]},
 * {pointI: [trace, input index]}, {px: [x, y]}
 */
const FIGURES = [
  {
    name: 'v-basic-outliers',
    data: [{ type: 'box', y: withOutliers }],
    hovers: [{ box: [0, 0, 'med'] }, { box: [0, 0, 'q3'] }, { point: [0, 0, 0] }, { point: [0, 0, 3] }, { px: [20, 20] }],
  },
  {
    name: 'h-basic',
    data: [{ type: 'box', x: withOutliers, name: 'H' }, { type: 'box', x: base, name: 'G' }],
    hovers: [{ box: [0, 0, 'med'] }, { box: [1, 0, 'q1'] }, { point: [0, 0, 1] }],
  },
  {
    name: 'v-all-jitter',
    data: [{ type: 'box', y: normals(40, 4, 3, 1), boxpoints: 'all', jitter: 0.5, pointpos: -1.8 }],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 0, 5] }, { point: [0, 0, 39] }],
  },
  {
    name: 'v-suspected',
    data: [
      {
        type: 'box',
        y: suspected,
        name: 'susp',
        marker: { outliercolor: 'rgba(219, 64, 82, 0.6)', line: { outliercolor: 'rgba(219, 64, 82, 1.0)', outlierwidth: 2 } },
      },
      { type: 'box', y: suspected, name: 'lineonly', marker: { line: { outliercolor: 'rgb(8, 81, 156)' } } },
    ],
    hovers: [{ point: [0, 0, 0] }, { point: [0, 0, 2] }],
  },
  {
    name: 'v-false-mean',
    data: [{ type: 'box', y: withOutliers, boxpoints: false, boxmean: true, name: 'nopts' }],
    hovers: [{ box: [0, 0, 'mean'] }, { box: [0, 0, 'max'] }],
  },
  {
    name: 'v-mean-sd',
    data: [{ type: 'box', y: base, boxmean: 'sd', boxpoints: 'all', jitter: 0, name: 'sd' }],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 0, 10] }],
  },
  {
    name: 'v-notched',
    data: [
      { type: 'box', y: base, notched: true, notchwidth: 0.4, name: 'n1' },
      { type: 'box', y: normals(12, 5, 6, 3), notched: true, name: 'n2' },
    ],
    hovers: [{ box: [1, 0, 'med'] }],
  },
  {
    name: 'v-notchwidth-only',
    data: [{ type: 'box', y: normals(9, 6, 2, 1), notchwidth: 0.1, whiskerwidth: 1, boxpoints: 'all' }],
  },
  {
    name: 'v-whiskers',
    data: [
      { type: 'box', y: withOutliers, whiskerwidth: 0, name: 'w0' },
      { type: 'box', y: withOutliers, showwhiskers: false, name: 'nowhisk' },
      { type: 'box', y: withOutliers, whiskerwidth: 0.2, line: { width: 1, color: 'rgb(10, 140, 208)' }, fillcolor: 'rgba(255,0,0,0.2)', name: 'styled' },
    ],
    hovers: [{ box: [1, 0, 'med'] }, { box: [2, 0, 'q1'] }],
  },
  {
    name: 'v-width-numeric-x',
    data: [
      { type: 'box', x: [...rep(1, 10), ...rep(2, 10), ...rep(4, 10)], y: normals(30, 7, 0, 1), width: 0.3, name: 'w' },
      { type: 'box', x: [...rep(1, 6), ...rep(3, 6)], y: normals(12, 8, 1, 2), name: 'auto' },
    ],
    hovers: [{ box: [0, 1, 'med'] }, { box: [1, 1, 'q3'] }],
  },
  {
    name: 'v-quartile-methods',
    data: [
      { type: 'box', y: [1, 2, 3, 4, 5, 6, 7], quartilemethod: 'linear', name: 'linear' },
      { type: 'box', y: [1, 2, 3, 4, 5, 6, 7], quartilemethod: 'exclusive', name: 'exclusive' },
      { type: 'box', y: [1, 2, 3, 4, 5, 6, 7], quartilemethod: 'inclusive', name: 'inclusive' },
      { type: 'box', y: [1, 2, 3, 4, 5, 6, 7, 8], quartilemethod: 'exclusive', name: 'excl-even' },
      { type: 'box', y: [3, 1, 4, 1, 5, 9, 2, 6, 5], quartilemethod: 'inclusive', name: 'incl-9' },
      { type: 'box', y: [42], quartilemethod: 'exclusive', name: 'excl-1' },
      { type: 'box', y: [42], name: 'linear-1' },
    ],
    hovers: [{ box: [1, 0, 'med'] }, { box: [6, 0, 'med'] }],
  },
  {
    name: 'v-group-categories',
    layout: { boxmode: 'group' },
    data: [
      { type: 'box', x: [...rep('day 1', 8), ...rep('day 2', 8)], y: normals(16, 9, 1, 1), name: 'kale' },
      { type: 'box', x: [...rep('day 1', 8), ...rep('day 2', 8)], y: normals(16, 10, 2, 1), name: 'radish' },
      { type: 'box', x: [...rep('day 1', 8), ...rep('day 2', 8)], y: normals(16, 11, 0, 2), name: 'carrot', boxpoints: 'all' },
    ],
    hovers: [{ box: [1, 1, 'med'] }, { box: [2, 0, 'q1'] }, { point: [2, 1, 3] }, { box: [1, 0, 'med'], hovermode: 'x' }],
  },
  {
    name: 'v-overlay-categories',
    data: [
      { type: 'box', x: [...rep('A', 10), ...rep('B', 10)], y: normals(20, 12, 0, 1), name: 'one' },
      { type: 'box', x: [...rep('A', 10), ...rep('B', 5)], y: normals(15, 13, 1, 1), name: 'two' },
    ],
    hovers: [{ box: [1, 0, 'med'] }, { box: [0, 1, 'q3'] }],
  },
  {
    name: 'v-numeric-x-multi',
    data: [{ type: 'box', x: [...rep(0, 7), ...rep(1, 7), ...rep(3.5, 7), ...rep(3.5000000001, 2)], y: normals(23, 14, 4, 2), boxpoints: 'suspectedoutliers' }],
    hovers: [{ box: [0, 2, 'med'] }],
  },
  {
    name: 'v-dates',
    data: [
      {
        type: 'box',
        x: [...rep('2024-01-01', 6), ...rep('2024-01-03', 6), ...rep('2024-01-10', 6)],
        y: normals(18, 15, 10, 3),
        boxpoints: 'all',
        name: 'dates',
      },
    ],
    hovers: [{ box: [0, 1, 'med'] }, { point: [0, 2, 0] }],
  },
  {
    name: 'v-gaps',
    data: [
      { type: 'box', y: [1, null, 3, '__NaN__', 5, 'abc', 7, '__undefined__', 9, 11, 40, '12', ''], name: 'gaps' },
      { type: 'box', x: ['a', 'a', null, 'b', 'b', '__undefined__', 'b'], y: [1, 2, 3, 4, '__NaN__', 6, 7], name: 'posgaps' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 0, 0] }],
  },
  {
    name: 'precomp-basic',
    data: [
      {
        type: 'box',
        x: ['A', 'B', 'C'],
        q1: [1, 2, 3],
        median: [2, 3, 4.5],
        q3: [3, 4, 5],
        lowerfence: [0, 1, 2],
        upperfence: [4, 5, 7],
        mean: [2.2, 2.8, 4.4],
        sd: [0.5, 0.7, 0.4],
        notchspan: [0.2, 0.4, 0.3],
        name: 'pre',
      },
    ],
    hovers: [{ box: [0, 1, 'med'] }, { box: [0, 2, 'mean'] }],
  },
  {
    name: 'precomp-samples',
    data: [
      {
        type: 'box',
        q1: [1, 2],
        median: [2, 3],
        q3: [3, 4],
        y: [
          [0, 1, 1.5, 2, 2.5, 3, 3.5, 9],
          [2, 2.5, 3, 3.5, 4, -3],
        ],
        x0: 2,
        dx: 3,
        name: 'samples',
      },
      { type: 'box', q1: [1], median: [2], q3: [3], name: 'stats-only' },
    ],
    hovers: [{ box: [0, 1, 'med'] }, { point: [0, 0, 7] }],
  },
  {
    name: 'precomp-h',
    data: [{ type: 'box', q1: [1, 2, 3], median: [2, 3, 4], q3: [3, 4, 5], y0: 'cat', dy: 1, mean: [2, 3, 4], name: 'hpre' }],
    hovers: [{ box: [0, 1, 'med'] }],
  },
  {
    name: 'precomp-invalid',
    data: [
      { type: 'box', q1: [3, 1, '__NaN__', 1], median: [2, 2, 2, '__NaN__'], q3: [4, 3, 3, '__NaN__'], name: 'invalid' },
    ],
  },
  {
    name: 'sizemode-sd',
    data: [
      { type: 'box', y: base, sizemode: 'sd', sdmultiple: 2, boxpoints: 'all', name: 'sd2' },
      { type: 'box', y: withOutliers, sizemode: 'sd', name: 'sd1' },
    ],
    hovers: [{ box: [0, 0, 'mean'] }, { box: [1, 0, 'mean'] }],
  },
  {
    name: 'offsetgroups',
    layout: { boxmode: 'group' },
    data: [
      { type: 'box', x: [...rep('p', 6), ...rep('q', 6)], y: normals(12, 16, 0, 1), offsetgroup: 'A', name: 'a1' },
      { type: 'box', x: [...rep('p', 6), ...rep('q', 6)], y: normals(12, 17, 0, 1), offsetgroup: 'B', name: 'b1' },
      { type: 'box', x: [...rep('p', 6), ...rep('q', 6)], y: normals(12, 18, 3, 1), offsetgroup: 'A', name: 'a2' },
      { type: 'box', x: [...rep('p', 6), ...rep('q', 6)], y: normals(12, 19, 3, 1), name: 'none' },
    ],
    hovers: [{ box: [1, 0, 'med'] }],
  },
  {
    name: 'h-group-gaps',
    layout: { boxmode: 'group', boxgap: 0.1, boxgroupgap: 0.5 },
    data: [
      { type: 'box', orientation: 'h', y: [...rep('r1', 10), ...rep('r2', 10)], x: normals(20, 20, 0, 1), name: 'left', boxpoints: 'all', jitter: 0.8 },
      { type: 'box', orientation: 'h', y: [...rep('r1', 10), ...rep('r2', 10)], x: normals(20, 21, 1, 1), name: 'right', boxmean: 'sd' },
    ],
    hovers: [{ box: [1, 1, 'med'] }, { point: [0, 0, 4] }, { box: [0, 1, 'q3'], hovermode: 'y' }],
  },
  {
    name: 'big-all-jitter',
    data: [{ type: 'box', y: normals(600, 22, 0, 1), boxpoints: 'all', jitter: 1, pointpos: 0, marker: { size: 3 } }],
    hovers: [{ point: [0, 0, 300] }],
  },
  {
    name: 'degenerate',
    data: [
      { type: 'box', y: [5], boxpoints: 'all', name: 'one' },
      { type: 'box', y: [2, 2, 2, 2, 2, 2], boxpoints: 'all', jitter: 0.7, name: 'same' },
      { type: 'box', y: [1, 1, 1, 1, 9], name: 'iqr0' },
    ],
    hovers: [{ box: [1, 0, 'med'] }],
  },
  {
    name: 'log-value-axis',
    layout: { yaxis: { type: 'log' } },
    data: [{ type: 'box', y: [0.5, 1, 2, 3, 5, 8, 13, 21, 34, 400, -1, 0], boxpoints: 'all', name: 'log' }],
    hovers: [{ box: [0, 0, 'med'] }],
  },
  {
    name: 'x0-and-numeric-names',
    data: [
      { type: 'box', y: normals(10, 23, 0, 1), name: '1' },
      { type: 'box', y: normals(10, 24, 1, 1), name: '2.5' },
      { type: 'box', y: normals(10, 25, 2, 1), x0: 4, name: 'x0four' },
    ],
    hovers: [{ box: [1, 0, 'med'] }],
  },
  {
    name: 'num-positions-linear',
    layout: { xaxis: { type: 'linear' } },
    data: [
      { type: 'box', y: normals(8, 26, 0, 1), name: 'first' },
      { type: 'box', y: normals(8, 27, 1, 1), name: 'second' },
      { type: 'box', y: normals(8, 28, 1, 1), name: 'hidden', visible: 'legendonly' },
      { type: 'box', y: normals(8, 29, 2, 1), name: 'third' },
    ],
    hovers: [{ box: [3, 0, 'med'] }],
  },
  {
    name: 'typed-array',
    data: [{ type: 'box', y: { __typed: 'Float64Array', data: [...normals(20, 30, 1, 1), '__NaN__', 9, '__Infinity__'] }, name: 'typed' }],
    hovers: [{ point: [0, 0, 0] }],
  },
  {
    name: 'reversed-hover',
    layout: { yaxis: { autorange: 'reversed' }, boxmode: 'group' },
    data: [
      { type: 'box', y: withOutliers, boxmean: true, name: 'rev' },
      { type: 'box', y: base, name: 'rev2', pointpos: 2, marker: { size: 12 }, boxpoints: 'outliers' },
    ],
    hovers: [{ box: [0, 0, 'med'] }],
  },
  {
    name: 'h-reversed-points-pad',
    layout: { xaxis: { autorange: 'reversed' } },
    data: [{ type: 'box', x: withOutliers, boxpoints: 'all', pointpos: 1.9, jitter: 0.4, marker: { size: 14 }, name: 'hp' }],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 0, 2] }],
  },
  {
    name: 'hoveron-and-text',
    data: [
      { type: 'box', y: withOutliers, hoveron: 'points', boxpoints: 'all', text: withOutliers.map((v, i) => 'pt ' + i), name: 'ptsonly' },
      { type: 'box', y: base, hoveron: 'boxes', boxpoints: 'all', name: 'boxonly', customdata: base.map((_, i) => i * 10) },
    ],
    hovers: [{ point: [0, 0, 4] }, { point: [1, 0, 4] }, { box: [1, 0, 'med'] }],
  },
  {
    name: 'single-trace-hoverinfo',
    data: [{ type: 'box', y: base, hoverinfo: 'y', name: 'hi' }],
    hovers: [{ box: [0, 0, 'med'] }],
  },
  {
    name: 'hoverformat-and-categories-x',
    data: [
      { type: 'box', x: ['x1', 'x1', 'x1', 'x1', 'x2', 'x2', 'x2'], y: [1.23456, 2.34567, 3.45678, 4.56789, 5, 6, 7], yhoverformat: '.2f', name: 'fmt' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { box: [0, 1, 'max'] }],
  },
  {
    name: 'alignmentgroups',
    layout: { boxmode: 'group' },
    data: [
      { type: 'box', x: [...rep('u', 6), ...rep('v', 6)], y: normals(12, 31, 0, 1), alignmentgroup: 'a', offsetgroup: 'o1', name: 'a-o1' },
      { type: 'box', x: [...rep('u', 6), ...rep('v', 6)], y: normals(12, 32, 1, 1), alignmentgroup: 'a', offsetgroup: 'o2', name: 'a-o2' },
      { type: 'box', x: [...rep('u', 6), ...rep('v', 6)], y: normals(12, 33, 2, 1), alignmentgroup: 'b', offsetgroup: 'o1', name: 'b-o1', boxpoints: 'all' },
      { type: 'box', x: [...rep('u', 6), ...rep('v', 6)], y: normals(12, 34, 3, 1), alignmentgroup: 'b', name: 'b-none' },
    ],
    hovers: [{ box: [1, 1, 'med'] }, { point: [2, 0, 2] }, { box: [3, 0, 'q1'] }],
  },
  {
    name: 'date-values',
    data: [
      {
        type: 'box',
        x: [...rep('first', 7), ...rep('second', 7)],
        y: [
          '2024-03-01', '2024-03-04', '2024-03-05 12:00', '2024-03-07', '2024-03-08', '2024-03-15', '2024-05-01',
          '2024-02-20', '2024-02-21', '2024-02-25', '2024-03-01 06:30', '2024-03-02', '2024-03-03', '2024-03-04',
        ],
        boxmean: 'sd',
        boxpoints: 'all',
        name: 'dv',
      },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { box: [0, 1, 'mean'] }, { point: [0, 0, 6] }],
  },
  {
    name: 'h-dates-group-notched',
    layout: { boxmode: 'group' },
    data: [
      {
        type: 'box',
        orientation: 'h',
        y: [...rep('2023-06-01', 12), ...rep('2023-07-01', 12)],
        x: normals(24, 35, 5, 2),
        notched: true,
        boxmean: 'sd',
        name: 'jun-jul',
      },
      {
        type: 'box',
        orientation: 'h',
        y: [...rep('2023-06-01', 12), ...rep('2023-07-01', 12)],
        x: [...normals(22, 36, 6, 1), 15, -6],
        boxpoints: 'suspectedoutliers',
        jitter: 0.5,
        name: 'susp-h',
      },
    ],
    hovers: [{ box: [0, 1, 'med'] }, { box: [1, 0, 'mean'] }, { point: [1, 1, 1] }, { box: [0, 0, 'q3'], hovermode: 'y' }],
  },
  {
    name: 'marker-styles',
    data: [
      {
        type: 'box',
        y: withOutliers,
        boxpoints: 'all',
        opacity: 0.8,
        fillcolor: 'rgba(30, 200, 120, 0.3)',
        line: { width: 0 },
        marker: { color: 'rgba(10, 20, 200, 0.5)', opacity: 0.6, size: 9, line: { color: '#f00', width: 1.5 } },
        name: 'styled-points',
      },
      { type: 'box', y: base, boxpoints: 'outliers', line: { color: 'rgba(0,0,0,0)' }, marker: { color: '#ffa500' }, name: 'transparent-line' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 0, 3] }, { box: [1, 0, 'med'] }],
  },
  {
    name: 'hovertemplates',
    data: [
      {
        type: 'box',
        y: withOutliers,
        boxpoints: 'all',
        customdata: withOutliers.map((_, i) => i * 3),
        hovertemplate: 'v=%{y:.2f} at %{x} c=%{customdata}<extra>ex %{pointNumber}</extra>',
        name: 'tmpl',
      },
      {
        type: 'box',
        x: [...rep('p', 5), ...rep('q', 5)],
        y: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        boxpoints: 'all',
        hovertemplate: ['first %{y}', 'second %{y}', 'third %{y}', 'fourth %{y}', 'fifth %{y}', 'sixth %{y}', 'seventh %{y}', 'eighth %{y}', 'ninth %{y}', 'tenth %{y}'],
        name: 'arrtmpl',
      },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { pointI: [0, 4] }, { pointI: [1, 0] }, { pointI: [1, 1] }],
  },
  {
    name: 'hovermode-x-overlay',
    layout: { hovermode: 'x' },
    data: [
      { type: 'box', x: [...rep('A', 8), ...rep('B', 8)], y: normals(16, 37, 0, 1), name: 'one', boxpoints: 'all' },
      { type: 'box', x: [...rep('A', 8), ...rep('B', 8)], y: normals(16, 38, 1, 1), name: 'two', boxmean: true },
      { type: 'box', x: [...rep('A', 8), ...rep('B', 8)], y: normals(16, 39, 2, 1), name: 'three', hoverinfo: 'skip' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { box: [1, 1, 'mean'] }, { point: [0, 1, 2] }],
  },
  {
    name: 'group-numeric-width',
    layout: { boxmode: 'group' },
    data: [
      { type: 'box', x: [...rep(1, 8), ...rep(2, 8), ...rep(3, 8)], y: normals(24, 40, 0, 1), width: 0.4, name: 'fixed', boxpoints: 'all', pointpos: 0, jitter: 0.6 },
      { type: 'box', x: [...rep(1, 8), ...rep(2, 8), ...rep(3, 8)], y: normals(24, 41, 1, 1), name: 'sd', sizemode: 'sd', sdmultiple: 1.5 },
      { type: 'box', x: [...rep(1, 8), ...rep(2, 8), ...rep(3, 8)], y: normals(24, 42, 2, 1), name: 'auto', notched: true, boxpoints: false },
    ],
    hovers: [{ box: [1, 1, 'mean'] }, { box: [2, 2, 'med'] }, { point: [0, 0, 3] }, { box: [0, 1, 'med'], hovermode: 'x' }],
  },
  {
    name: 'hoverinfo-variants',
    data: [
      { type: 'box', y: base, hoverinfo: 'none', name: 'none' },
      { type: 'box', y: withOutliers, hoverinfo: 'name+text', boxpoints: 'all', text: 'shared text', name: 'nametext' },
      { type: 'box', y: suspected, hoverinfo: 'x+name', hovertext: suspected.map((v) => 'ht ' + v), name: 'xname' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { box: [1, 0, 'med'] }, { point: [1, 0, 7] }, { box: [2, 0, 'q1'] }, { point: [2, 0, 0] }],
  },
  {
    name: 'precomp-sizemode-sd',
    data: [
      {
        type: 'box',
        x: ['k1', 'k2'],
        q1: [1, 2],
        median: [2, 3],
        q3: [3, 5],
        mean: [2.1, 3.5],
        sd: [0.8, 1.2],
        sizemode: 'sd',
        name: 'pre-sd',
      },
      { type: 'box', x: ['k1', 'k2'], q1: [0.5, 1], median: [1, 2], q3: [2, 3], notchspan: [0.3, 0.6], boxpoints: false, name: 'pre-notch' },
    ],
    hovers: [{ box: [0, 1, 'mean'] }, { box: [1, 0, 'med'] }],
  },
  {
    name: 'log-positions',
    layout: { xaxis: { type: 'log' } },
    data: [
      { type: 'box', x: [...rep(1, 9), ...rep(10, 9), ...rep(100, 9)], y: normals(27, 43, 3, 1), boxpoints: 'all', name: 'logpos' },
    ],
    hovers: [{ box: [0, 1, 'med'] }, { point: [0, 2, 4] }],
  },
  {
    name: 'outliers-jitter',
    data: [
      { type: 'box', y: [...normals(40, 44, 0, 1), 4.5, 4.6, 4.7, -5, -5.1, 9], boxpoints: 'outliers', jitter: 0.5, pointpos: -1, name: 'out-j' },
      {
        type: 'box',
        y: [...normals(40, 45, 0, 1), 3.2, 3.3, -3.4, 7, 7.2, -8],
        boxpoints: 'suspectedoutliers',
        jitter: 0.8,
        quartilemethod: 'exclusive',
        notched: true,
        name: 'susp-j',
      },
    ],
    hovers: [{ point: [0, 0, 1] }, { point: [1, 0, 0] }, { box: [1, 0, 'lf'] }],
  },
  {
    // a label without 'x' in its hoverinfo drops the common label in x mode (createHoverText)
    name: 'common-label-hoverinfo',
    layout: { hovermode: 'x' },
    data: [
      { type: 'box', y: [1, 2, 3, 4, 5], name: 'A' },
      { type: 'box', y: [2, 3, 4, 5, 6], name: 'A', hoverinfo: 'y' },
      { type: 'box', y: [0, 1, 2, 3, 9], name: 'B', hoverinfo: 'x+y' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { box: [1, 0, 'q1'] }, { box: [2, 0, 'med'] }],
  },
  {
    name: 'common-label-hoverinfo-h',
    layout: { hovermode: 'y' },
    data: [
      { type: 'box', x: [1, 2, 3, 4, 5, 6], name: 'P' },
      { type: 'box', x: [2, 3, 4, 5, 6, 7], name: 'P', hoverinfo: 'none' },
      { type: 'box', x: [2, 4, 6, 8, 10], name: 'Q', hoverinfo: 'y+name' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { box: [2, 0, 'q3'] }],
  },
  {
    // createHoverText gets the raw -1: never a common label
    name: 'hoverdistance-neg',
    layout: { hovermode: 'x', hoverdistance: -1 },
    data: [
      { type: 'box', y: [1, 2, 3, 4, 5], name: 'A' },
      { type: 'box', y: [2, 3, 4, 5, 6], name: 'B' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { box: [1, 0, 'max'], hovermode: 'closest' }],
  },
  {
    // array hoverinfo: fx/calc.js gives box k item k; point labels read cd[pt.i]
    name: 'array-hoverinfo',
    data: [
      { type: 'box', x: ['a', 'a', 'a', 'b', 'b', 'b'], y: [1, 2, 3, 4, 5, 6], boxpoints: 'all', jitter: 0, hoverinfo: ['x', 'y+name', 'bogus'], name: 'arr' },
      { type: 'box', y: [1, 2, 3, 4, 5, 20], hoverinfo: ['y', 'name'], name: 'arr2' },
    ],
    hovers: [
      { box: [0, 0, 'med'] },
      { box: [0, 1, 'q1'] },
      { pointI: [0, 0] },
      { pointI: [0, 1] },
      { pointI: [0, 4] },
      { box: [1, 0, 'med'] },
      { point: [1, 0, 0] },
      { box: [0, 0, 'med'], hovermode: 'x' },
      { box: [0, 1, 'med'], hovermode: 'x' },
    ],
  },
  {
    name: 'array-hoverinfo-single',
    data: [{ type: 'box', y: [1, 2, 3, 4, 5, 20], hoverinfo: ['bogus'] }],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 0, 0] }],
  },
  {
    // no position bins: no boxes, but the values still count for the autorange
    name: 'empty-positions',
    data: [
      { type: 'box', x: [null, null, null], y: [1, 2, 30], name: 'nopos' },
      { type: 'box', x: ['__NaN__', '__NaN__'], y: [5, 40], notched: true, name: 'nopos-notched' },
    ],
  },
  {
    // invisible traces count for the axis autotype: trace 0 is the first box without positions
    name: 'invisible-box-axis',
    data: [
      { type: 'box', visible: false, y: [1, 2, 3] },
      { type: 'box', x: [1, 1, 1, 2, 2, 2], y: normals(6, 46, 0, 1) },
      { type: 'box', y: normals(8, 47, 1, 1), name: 'C' },
      { type: 'box', y: normals(8, 48, 2, 1), name: 'D' },
    ],
    hovers: [{ box: [2, 0, 'med'] }],
  },
  {
    // calc-time _m: crossTraceCalc runs with the unreversed default range on a first draw
    name: 'reversed-position-pad-v',
    layout: { xaxis: { autorange: 'reversed' } },
    data: [{ type: 'box', y: [1, 2, 3, 4, 5, 6, 7, 8, 9, 30], boxpoints: 'all', pointpos: -2, jitter: 0.5, marker: { size: 16 }, name: 'rv' }],
    hovers: [{ point: [0, 0, 9] }],
  },
  {
    name: 'reversed-position-pad-h',
    layout: { yaxis: { autorange: 'reversed' } },
    data: [{ type: 'box', x: [1, 2, 3, 4, 5, 6, 7, 8, 9, 30], boxpoints: 'all', pointpos: 1.5, jitter: 0.3, marker: { size: 14 }, name: 'rh' }],
    hovers: [{ point: [0, 0, 9] }],
  },
  {
    // hovertemplate with trace meta and %{fullData.*}: the caller passes meta and an eventData with fullData
    name: 'hovertemplate-meta-fulldata',
    layout: { meta: ['L0'] },
    data: [
      {
        type: 'box',
        y: [1, 2, 3, 4, 5, 6, 7, 8],
        boxpoints: 'all',
        meta: { u: 'M' },
        customdata: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i, -i]),
        text: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => 'tx' + i),
        hovertext: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => 'ht' + i),
        ids: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => 'id' + i),
        hovertemplate: '%{meta.u} %{customdata[1]} %{text} %{hovertext} %{id} %{data.name} %{xaxis.type}<extra>%{fullData.name}</extra>',
        name: 'extras',
      },
    ],
    hovers: [{ pointI: [0, 3] }, { pointI: [0, 0] }],
  },
  {
    // aggNums restarts an overflowed running sum at the next raw value
    name: 'overflow-sd',
    data: [{ type: 'box', y: [-1e300, 1e300, 1.5e300, 1.7e308, -1.7e308, 0], boxmean: 'sd', name: 'huge' }],
  },
  // typed position arrays keep NaN (makeCalcdata hands them through): Plotly's distinctVals sorts a copy with a - b,
  // and the NaN comparisons leave it wherever V8's sort does
  {
    // a leading NaN swallows every position: no boxes at all
    name: 'typed-nan-first',
    data: [{ type: 'box', x: { __typed: 'Float64Array', data: ['__NaN__', 1, 1, 1, 2, 2, 2, 3, 3, 3] }, y: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }],
  },
  {
    // the sort comes out unsorted: [1,2,NaN,3,NaN,0.5,1,2,3]; 0.5 is dropped from the distinct positions
    name: 'typed-nan-unsorted',
    data: [
      { type: 'box', x: { __typed: 'Float64Array', data: [2, '__NaN__', 1, 3, '__NaN__', 0.5, 2, 1, 3] }, y: [4, 5, 6, 7, 8, 9, 10, 11, 12], boxpoints: 'all', name: 'u' },
      { type: 'box', x: { __typed: 'Float64Array', data: [1, 1, 2, 2, 3, 3] }, y: [1, 2, 3, 4, 5, 6], name: 'clean' },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 1, 0] }],
  },
  {
    // NaN last: minDiff starts at 1 (NaN || 1), so dPos is 0.5 instead of 5; horizontal, Float32Array
    name: 'typed-nan-last-h',
    data: [
      { type: 'box', orientation: 'h', y: { __typed: 'Float32Array', data: [10, 20, 30, 10, 20, 30, 10, '__NaN__'] }, x: [1, 2, 3, 4, 5, 6, 7, 8], name: 'f32' },
      { type: 'box', orientation: 'h', y: { __typed: 'Float64Array', data: ['__NaN__', 5, '__NaN__', 1, 3, 1, 5, 3] }, x: [1, 2, 3, 4, 5, 6, 7, 8], name: 'lead' },
    ],
  },
  {
    name: 'typed-nan-precomputed',
    data: [{ type: 'box', x: { __typed: 'Float64Array', data: ['__NaN__', 10, 20] }, q1: [1, 2, 3], median: [2, 3, 4], q3: [3, 4, 5], name: 'pre' }],
  },
  {
    // per-box samples as typed rows: Plotly autotypes the rows without the multicategory rule (linear)
    name: 'precomputed-typed-rows',
    data: [
      {
        type: 'box',
        x: ['a', 'b'],
        y: [{ __typed: 'Float64Array', data: [1, 2, 3, 9] }, { __typed: 'Float64Array', data: [2, 3, 4] }],
        q1: [1, 2],
        median: [2, 3],
        q3: [3, 4],
        boxpoints: 'all',
      },
    ],
  },
  {
    // an explicit axis type outside the enumeration is coerced to '-' and autotyped
    name: 'invalid-axis-type',
    layout: { xaxis: { type: 'foo' }, yaxis: { type: 'Linear' } },
    data: [{ type: 'box', y: [1, 2, 3, 4], name: 'A' }],
  },
  {
    // typed-array specs {dtype, bdata}: data_array attributes decode them (x, y, precomputed stats, customdata)
    name: 'bdata-spec',
    data: [
      { type: 'box', y: { __spec: 'Float64Array', data: [1, 2, 3, 4, 10] }, name: 'f8', boxpoints: 'all' },
      {
        type: 'box',
        x: { __spec: 'Int32Array', data: [1, 1, 1, 2, 2, 2] },
        y: { __spec: 'Float32Array', data: [1, 2, 3, 2, 4, 9] },
        customdata: { __spec: 'Float64Array', data: [10, 20, 30, 40, 50, 60] },
        boxpoints: 'all',
        name: 'i4',
      },
      {
        type: 'box',
        x: ['p', 'q'],
        q1: { __spec: 'Float64Array', data: [1, 2] },
        median: { __spec: 'Float64Array', data: [2, 3] },
        q3: { __spec: 'Float64Array', data: [3, 5] },
        name: 'pre',
      },
    ],
    hovers: [{ box: [0, 0, 'med'] }, { point: [0, 0, 4] }, { point: [1, 0, 1] }],
  },
  {
    // a name-less box sits at position 0: clipped on a log position axis
    name: 'log-nonpositive-pos',
    layout: { xaxis: { type: 'log' } },
    data: [{ type: 'box', y: [1, 2, 3, 4, 5, 9], boxpoints: 'all' }],
    hovers: [{ box: [0, 0, 'med'] }],
  },
  {
    // calc-time range clips nonpositive positions on a log position axis: dPos depends on it
    name: 'log-nonpositive-h-dpos',
    layout: { yaxis: { type: 'log' } },
    data: [
      { type: 'box', orientation: 'h', x: [1, 2, 3, 4, 5] },
      { type: 'box', orientation: 'h', x: [2, 3, 4, 5, 6], y: [1, 1, 1, 1, 1] },
    ],
    hovers: [{ box: [0, 0, 'med'] }],
  },
  {
    // arrayOk strings given as typed-array specs decode like in Plotly
    name: 'bdata-text',
    data: [{ type: 'box', y: [1, 2, 3, 4, 10], boxpoints: 'all', text: { __spec: 'Float64Array', data: [11, 12, 13, 14, 15] }, hovertext: { __spec: 'Float64Array', data: [21, 22, 23, 24, 25] } }],
    hovers: [{ point: [0, 0, 4] }],
  },
  {
    // marker.symbol 'hexagon2' (n = 15) and its numeric / suffixed forms
    name: 'marker-symbol-hexagon2',
    data: [
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 'hexagon2' }, name: 'a' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 15 }, name: 'b' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: '115' }, name: 'c' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 'hexagon2-open-dot' }, name: 'd' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 315 }, name: 'e' },
    ],
  },
  {
    // positions 1 and 2 on a log y axis next to a vertical box (value axis y is the log one)
    name: 'log-nonpositive-h',
    layout: { yaxis: { type: 'log' } },
    data: [
      { type: 'box', orientation: 'h', x: [1, 2, 3, 4, 5, 6], y: [1, 1, 1, 2, 2, 2], name: 'h' },
      { type: 'box', y: [4, 5, 6, 8], name: 'v' },
    ],
  },
  {
    // 'x unified': the category filter keys on the first letter of the hovermode
    name: 'hover-unified-category',
    layout: { hovermode: 'x unified', boxmode: 'group' },
    data: [
      { type: 'box', x: ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'c', 'c', 'c', 'c', 'c', 'c', 'c', 'c'], y: normals(24, 71, 5, 2), boxpoints: 'all', jitter: 1, name: 'one' },
      { type: 'box', x: ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'b', 'c', 'c', 'c', 'c', 'c', 'c', 'c', 'c'], y: normals(24, 72, 6, 2), boxpoints: 'all', jitter: 1, name: 'two' },
    ],
    hovers: [{ px: [64, 180], hovermode: 'x unified' }, { px: [64, 180], hovermode: 'x' }, { px: [330, 150], hovermode: 'x unified' }, { px: [330, 150], hovermode: 'x' }],
  },
  {
    // no usable data: plots.supplyTraceDefaults still coerces opacity and hoverinfo
    name: 'empty-trace-opacity',
    data: [
      { type: 'box', y: [], opacity: 0.5, hoverinfo: 'y' },
      { type: 'box', y: [1, 2, 3, 4], name: 'ok' },
      { type: 'box', y: [], visible: 'legendonly', opacity: 0.25 },
    ],
  },
  {
    name: 'empty-single-opacity',
    data: [{ type: 'box', y: [], opacity: 0.5 }],
  },
  {
    // marker.symbol is enumerated (unknown -> circle), marker.angle keeps 'auto'
    name: 'marker-symbol-angle',
    data: [
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 'foo', angle: 'auto' }, name: 'bad' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 'diamond-open', angle: 30 }, name: 'ok' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: '105', angle: 270 }, name: 'str' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 305, angle: 'foo' }, name: 'num' },
      { type: 'box', y: [1, 2, 3, 4, 9], boxpoints: 'all', marker: { symbol: 'hourglass-dot' }, name: 'nodot' },
    ],
  },
  {
    // a programmatic Fx.hover outside the plot still finds points
    name: 'hover-programmatic-outside',
    layout: { hovermode: 'x' },
    data: [{ type: 'box', y: withOutliers, name: 'p' }],
    hovers: [{ px: [300, 354], programmatic: true }, { px: [300, 20], programmatic: true }],
  },
];

/** traces only checked for their defaults (orientation, _length): their axes can't be drawn here (multicategory) */
const DEFAULTS_ONLY = [
  { type: 'box', x: [[1, 2], [3, 4]], y: [['a', 'b', 'c'], ['d', 'e', 'f']], q1: [1, 2], median: [2, 3], q3: [3, 4] },
  { type: 'box', x: [['a', 'b'], ['c', 'd']], y: [[1, 2, 3], [4, 5, 6]], q1: [1, 2], median: [2, 3], q3: [3, 4] },
  { type: 'box', x: [[1, 2], [3, 4]], y: [[1, 2, 3], [4, 5, 6]], q1: [1, 2], median: [2, 3], q3: [3, 4] },
  { type: 'box', x: [[1, 2, 3], [3, 4, 5], [5, 6, 7]], y: [['2020-01-01', '2020-01-02'], ['2020-01-03', '2020-01-04']], q1: [1, 2, 3], median: [2, 3, 4], q3: [3, 4, 5] },
  { type: 'box', x: [[1, 2], 'z'], y: [['p', 'q'], ['r', 's']], q1: [1, 2], median: [2, 3], q3: [3, 4] },
];

/** figures only checked for the axis types Plotly picks (multicategory axes can't be drawn here) */
const AXIS_ONLY = [
  // 2-D samples without precomputed stats: the value axis is multicategory (Plotly then draws one box)
  { data: [{ type: 'box', y: [[1, 2, 3], [4, 5, 6]] }] },
  { data: [{ type: 'box', orientation: 'h', x: [['a', 'b'], ['c', 'd']] }] },
  // mixed rows: the first row is not an array, so no multicategory
  { data: [{ type: 'box', y: [1, [2, 3], 4, 5] }] },
  // explicit multicategory
  { data: [{ type: 'box', x: [['a', 'a'], ['b', 'c']], y: [1, 2] }], layout: { xaxis: { type: 'multicategory' } } },
  // typed rows of a precomputed box: linear (numeric and category positions)
  { data: [{ type: 'box', x: [1, 2], y: [{ __typed: 'Float64Array', data: [1, 2, 3] }, { __typed: 'Float64Array', data: [2, 3] }], q1: [1, 2], median: [2, 3], q3: [3, 4] }] },
  // typed rows on the position axis of a box with samples: multicategory
  { data: [{ type: 'box', x: [{ __typed: 'Float64Array', data: [1, 2] }, { __typed: 'Float64Array', data: [3, 4] }], y: [1, 2] }] },
  // date strings in Array rows of a precomputed box (flattened, noMultiCategory)
  { data: [{ type: 'box', x: ['p', 'q'], y: [['2020-01-01', '2020-01-05'], ['2020-02-01']], q1: ['2020-01-01', '2020-02-01'], median: ['2020-01-02', '2020-02-02'], q3: ['2020-01-03', '2020-02-03'] }] },
  // invalid explicit types
  { data: [{ type: 'box', y: [1, 2, 3], name: '2020-01-01' }], layout: { xaxis: { type: 'Date' }, yaxis: { type: 7 } } },
];

// ---------------------------------------------------------------- run
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.json')) rmSync(join(OUT, f));

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<div id="gd" style="width:700px;height:450px"></div>');
await page.addScriptTag({ path: PLOTLY });

const index = [];
for (const fig of FIGURES) {
  const result = await page.evaluate(async (fig) => {
    const decode = (v) => {
      if (v === '__NaN__') return NaN;
      if (v === '__undefined__') return undefined;
      if (v === '__Infinity__') return Infinity;
      if (Array.isArray(v)) return v.map(decode);
      if (v && typeof v === 'object') {
        if (v.__typed) return globalThis[v.__typed].from(v.data.map(decode));
        if (v.__spec) {
          const ta = globalThis[v.__spec].from(v.data);
          const dtypes = { Float64Array: 'f8', Float32Array: 'f4', Int32Array: 'i4' };
          let bin = '';
          for (const b of new Uint8Array(ta.buffer)) bin += String.fromCharCode(b);
          return { dtype: dtypes[v.__spec], bdata: btoa(bin) };
        }
        const o = {};
        for (const k of Object.keys(v)) o[k] = decode(v[k]);
        return o;
      }
      return v;
    };
    // numbers that JSON can't hold
    const enc = (v) => {
      if (v === undefined) return '__undefined__';
      if (typeof v === 'number' && !Number.isFinite(v)) return Number.isNaN(v) ? '__NaN__' : v > 0 ? '__Infinity__' : '__-Infinity__';
      if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v, enc);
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
      _tickround: enc(ax._tickround),
      hoverformat: ax.hoverformat,
    });
    const FULL_KEYS = [
      'type', 'visible', 'name', 'orientation', 'boxpoints', 'jitter', 'pointpos', 'boxmean', 'notched', 'notchwidth', 'whiskerwidth',
      'showwhiskers', 'width', 'quartilemethod', 'sizemode', 'sdmultiple', 'fillcolor', 'hoveron', 'hoverinfo', 'x0', 'y0', 'dx', 'dy',
      '_length', '_hasPreCompStats', 'alignmentgroup', 'offsetgroup', '_offsetIndex', 'xhoverformat', 'yhoverformat', 'opacity',
      'hovertemplate', 'zorder', 'xaxis', 'yaxis', 'index', 'uid',
    ];
    const traces = gd._fullData.map((tr, i) => {
      const full = {};
      for (const k of FULL_KEYS) if (k in tr) full[k] = enc(tr[k]);
      full.line = tr.line ? { ...tr.line } : undefined;
      full.marker = tr.marker ? JSON.parse(JSON.stringify(tr.marker)) : undefined;
      full.hasMarker = 'marker' in tr;
      const cd = gd.calcdata[i];
      const t0 = cd[0].t || {};
      const t = {};
      for (const k of ['num', 'dPos', 'bPos', 'bdPos', 'wHover', 'wdPos', 'posLetter', 'valLetter', 'empty', 'labels']) if (k in t0) t[k] = enc(t0[k]);
      const STAT = ['pos', 'x', 'y', 'q1', 'med', 'q3', 'min', 'max', 'mean', 'sd', 'lf', 'uf', 'lo', 'uo', 'ln', 'un', 'orig_p'];
      const items = t0.empty || !cd[0].pts
        ? []
        : cd.map((d) => {
            const o = {};
            for (const k of STAT) if (k in d) o[k] = k === 'x' || k === 'y' ? (Array.isArray(d[k]) ? d[k].length : enc(d[k])) : enc(d[k]);
            o.N = d.pts.length;
            o.pts = d.pts.map((p) => [p.v, p.i]);
            o.pts2 = d.pts2.map((p) => ({ v: p.v, i: p.i, x: enc(p.x), y: enc(p.y), so: !!p.so, mrc: p.mrc }));
            return o;
          });
      const ext = {};
      for (const [ax, e] of Object.entries(tr._extremes || {})) {
        ext[ax] = { min: e.min.map((m) => ({ val: m.val, pad: m.pad, extrapad: m.extrapad })), max: e.max.map((m) => ({ val: m.val, pad: m.pad, extrapad: m.extrapad })) };
      }
      return { index: i, full, t, items, extremes: ext, arrayAttrs: tr._arrayAttrs ? tr._arrayAttrs.slice() : [] };
    });
    // DOM, keyed by the trace index bound to each group
    for (const g of gd.querySelectorAll('g.trace.boxes')) {
      const cd = g.__data__;
      const ti = cd[0].trace.index;
      const pointGroups = [...g.querySelectorAll('g.points')].map((gp) =>
        [...gp.querySelectorAll('path.point')].map((p) => p.getAttribute('transform')),
      );
      const firstPoint = g.querySelector('path.point');
      const styleOf = (el) => (el ? { d: el.getAttribute('d'), fill: el.style.fill, stroke: el.style.stroke, strokeWidth: el.style.strokeWidth, opacity: el.style.opacity } : null);
      const soPoint = [...g.querySelectorAll('path.point')].find((p) => p.__data__ && p.__data__.so);
      const boxEl = g.querySelector('path.box');
      const meanEl = g.querySelector('path.mean');
      traces[ti].dom = {
        box: [...g.querySelectorAll('path.box')].map((p) => p.getAttribute('d')),
        mean: [...g.querySelectorAll('path.mean')].map((p) => p.getAttribute('d')),
        points: pointGroups,
        pointStyle: styleOf(firstPoint),
        soPointStyle: styleOf(soPoint),
        boxStyle: boxEl ? { fill: boxEl.style.fill, stroke: boxEl.style.stroke, strokeWidth: boxEl.style.strokeWidth } : null,
        meanStyle: meanEl ? { stroke: meanEl.style.stroke, strokeWidth: meanEl.style.strokeWidth, dash: meanEl.style.strokeDasharray } : null,
        opacity: g.style.opacity,
      };
    }
    // hovers
    const hovers = [];
    const xa = fl.xaxis;
    const ya = fl.yaxis;
    const hoverClean = (p) => {
      const o = {};
      for (const k of Object.keys(p)) if (!['data', 'fullData', 'xaxis', 'yaxis'].includes(k)) o[k] = enc(p[k]);
      return o;
    };
    for (const h of fig.hovers || []) {
      let xpx;
      let ypx;
      if (h.px) [xpx, ypx] = h.px;
      else if (h.box) {
        const [ti, k, stat] = h.box;
        const cd = gd.calcdata[ti];
        const d = cd[k];
        const t = cd[0].t;
        const tr = cd[0].trace;
        const pa = tr.orientation === 'h' ? ya : xa;
        const va = tr.orientation === 'h' ? xa : ya;
        const ppx = pa.c2p(d.pos + t.bPos + (h.dpos || 0));
        const vpx = va.c2p(d[stat]) + (h.dv || 0);
        if (tr.orientation === 'h') [xpx, ypx] = [vpx, ppx];
        else [xpx, ypx] = [ppx, vpx];
      } else if (h.point) {
        const [ti, k, j] = h.point;
        const p = gd.calcdata[ti][k].pts2[j];
        xpx = xa.c2p(p.x);
        ypx = ya.c2p(p.y);
      } else if (h.pointI) {
        // the drawn point with input index i
        const [ti, i] = h.pointI;
        let p;
        for (const d of gd.calcdata[ti]) for (const q of d.pts2) if (q.i === i) p = q;
        xpx = xa.c2p(p.x);
        ypx = ya.c2p(p.y);
      }
      Plotly.Fx.unhover(gd);
      await new Promise((r) => setTimeout(r, 80));
      Plotly.Fx.hover(gd, { xpx, ypx, ...(h.hovermode ? { hovermode: h.hovermode } : {}) }, 'xy');
      await new Promise((r) => setTimeout(r, 80));
      const labels = [...gd.querySelectorAll('.hoverlayer g.hovertext')].map((g) => {
        const nums = g.querySelector('text.nums');
        const name = g.querySelector('text.name');
        const path = g.querySelector('path');
        return {
          nums: nums ? [...nums.querySelectorAll('tspan.line')].map((s) => s.textContent).join('<br>') || nums.textContent : null,
          name: name ? name.textContent : null,
          fill: path ? path.style.fill : null,
          stroke: path ? path.style.stroke : null,
        };
      });
      hovers.push({ target: h, hovermode: h.hovermode || fl.hovermode, xpx, ypx, hoverdata: (gd._hoverdata || []).map(hoverClean), labels });
    }
    Plotly.Fx.unhover(gd);
    const rect = gd.getBoundingClientRect();
    return {
      fullLayout: {
        boxmode: fl.boxmode,
        boxgap: fl.boxgap,
        boxgroupgap: fl.boxgroupgap,
        _numBoxes: fl._numBoxes,
        hovermode: fl.hovermode,
        hoverdistance: fl.hoverdistance,
        separators: fl.separators,
        plot_bgcolor: fl.plot_bgcolor,
        paper_bgcolor: fl.paper_bgcolor,
        xaxis: axOut(xa),
        yaxis: axOut(ya),
        gdOffset: { left: rect.left, top: rect.top },
      },
      traces,
      hovers,
    };
  }, fig);
  const file = `${fig.name}.json`;
  writeFileSync(join(OUT, file), JSON.stringify({ name: fig.name, input: { data: fig.data, layout: fig.layout || {} }, ...result }, null, 1) + '\n');
  index.push(file);
  console.log(`${fig.name}: ${result.traces.length} traces, ${result.hovers.length} hovers`);
}
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index, null, 1) + '\n');

// defaults-only traces (not in index.json)
const defaultsOnly = [];
for (const trace of DEFAULTS_ONLY) {
  const full = await page.evaluate(async (trace) => {
    const gd = document.getElementById('gd');
    Plotly.purge(gd);
    try {
      await Plotly.newPlot(gd, [trace], { width: 700, height: 450 });
    } catch (e) {
      // drawing may fail on these axes; the defaults are already in gd._fullData
    }
    const t = gd._fullData[0];
    return { visible: t.visible, orientation: t.orientation === undefined ? '__undefined__' : t.orientation, _length: t._length === undefined ? '__undefined__' : t._length };
  }, trace);
  defaultsOnly.push({ input: trace, full });
}
writeFileSync(join(OUT, 'defaults-only.json'), JSON.stringify(defaultsOnly, null, 1) + '\n');
// axis-type-only figures (not in index.json)
const axisOnly = [];
for (const fig of AXIS_ONLY) {
  const types = await page.evaluate(async (fig) => {
    const decode = (v) => {
      if (Array.isArray(v)) return v.map(decode);
      if (v && typeof v === 'object') {
        if (v.__typed) return globalThis[v.__typed].from(v.data);
        const o = {};
        for (const k of Object.keys(v)) o[k] = decode(v[k]);
        return o;
      }
      return v;
    };
    const gd = document.getElementById('gd');
    Plotly.purge(gd);
    try {
      await Plotly.newPlot(gd, decode(fig.data), { width: 700, height: 450, ...decode(fig.layout || {}) });
    } catch (e) {
      // the axis types are already in gd._fullLayout
    }
    const fl = gd._fullLayout;
    return { x: fl.xaxis.type, y: fl.yaxis.type, numBoxes: fl._numBoxes, boxes: gd.calcdata ? gd.calcdata[0].filter((d) => d.t === undefined || !d.t.empty).length : null };
  }, fig);
  axisOnly.push({ input: { data: fig.data, layout: fig.layout || {} }, types });
}
writeFileSync(join(OUT, 'axis-types-only.json'), JSON.stringify(axisOnly, null, 1) + '\n');
await browser.close();
console.log(`wrote ${index.length} figures to ${OUT}`);

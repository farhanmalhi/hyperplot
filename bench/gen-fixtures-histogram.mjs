// Histogram-trace fixtures from real Plotly (plotly.js-dist-min 4.3.1) for
// packages/hyperplot/test/histogram.test.ts.
//
//   node bench/gen-fixtures-histogram.mjs
//
// Same recorder as bench/gen-fixtures-bar.mjs (calcdata incl. ph0/ph1/pts,
// fullData bins and bin groups, extremes, bar paths, hover); histogram2d
// figures record cd[0].z / x / y / xRanges / yRanges instead.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordFigures, sweep } from './gen-fixtures-bar.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const N = (n, seed, mean = 0, sd = 1, digits = 2) => ({ __gen: 'normals', n, seed, mean, sd, digits });
const INTS = (n, seed, lo, hi) => ({ __gen: 'ints', n, seed, lo, hi });
const DAY = 86400000;
const T2023 = Date.UTC(2023, 0, 1);

const FIGURES = [
  {
    name: 'auto-normal',
    data: [{ type: 'histogram', x: N(500, 1, 5, 2) }],
    hovers: [{ bar: [0, 3, 0.5, 0.5] }, { bar: [0, 8, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'auto-integers',
    data: [{ type: 'histogram', x: INTS(300, 2, 0, 20) }],
    hovers: [{ bar: [0, 5, 0.5, 0.5] }],
  },
  {
    name: 'nbins',
    data: [{ type: 'histogram', x: N(400, 3, 0, 1), nbinsx: 7 }],
    hovers: [{ bar: [0, 2, 0.5, 0.5] }],
  },
  {
    name: 'explicit-bins',
    data: [{ type: 'histogram', x: N(400, 4, 0, 1), xbins: { start: -3, end: 3, size: 0.5 } }],
    hovers: [{ bar: [0, 4, 0.5, 0.5] }],
  },
  {
    name: 'explicit-size-only',
    data: [{ type: 'histogram', x: N(300, 5, 10, 3), xbins: { size: 2 } }],
    hovers: [{ bar: [0, 2, 0.5, 0.5] }],
  },
  {
    name: 'horizontal',
    data: [{ type: 'histogram', y: N(300, 6, -2, 1.5) }],
    hovers: [{ bar: [0, 4, 0.5, 0.5] }, { bar: [0, 2, 0.5, 0.5], hovermode: 'y' }],
  },
  {
    name: 'funcs-overlay',
    data: [
      { type: 'histogram', x: INTS(200, 7, 0, 9), y: N(200, 8, 5, 2), histfunc: 'sum', name: 'sum' },
      { type: 'histogram', x: INTS(200, 7, 0, 9), y: N(200, 8, 5, 2), histfunc: 'avg', name: 'avg' },
      { type: 'histogram', x: INTS(200, 7, 0, 9), y: N(200, 8, 5, 2), histfunc: 'min', name: 'min' },
      { type: 'histogram', x: INTS(200, 7, 0, 9), y: N(200, 8, 5, 2), histfunc: 'max', name: 'max' },
      { type: 'histogram', x: INTS(200, 7, 0, 9), y: N(200, 8, 5, 2), name: 'count (y ignored)' },
    ],
    layout: { barmode: 'overlay' },
    hovers: [...sweep(13), { bar: [0, 3, 0.5, 0.5] }, { bar: [3, 5, 0.5, 0.95] }],
  },
  {
    name: 'norms-overlay',
    data: [
      { type: 'histogram', x: N(300, 9, 0, 1), histnorm: 'percent' },
      { type: 'histogram', x: N(300, 10, 1, 1), histnorm: 'probability' },
      { type: 'histogram', x: N(300, 11, 2, 1), histnorm: 'density' },
      { type: 'histogram', x: N(300, 12, 3, 1), histnorm: 'probability density' },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [2, 3, 0.5, 0.5] }],
  },
  {
    name: 'cumulative-variants',
    data: [
      { type: 'histogram', x: N(200, 13, 0, 1), cumulative: { enabled: true } },
      { type: 'histogram', x: N(200, 14, 0, 1), cumulative: { enabled: true, currentbin: 'exclude' } },
      { type: 'histogram', x: N(200, 15, 0, 1), cumulative: { enabled: true, currentbin: 'half' } },
      { type: 'histogram', x: N(200, 16, 0, 1), cumulative: { enabled: true, direction: 'decreasing' } },
      { type: 'histogram', x: N(200, 17, 0, 1), cumulative: { enabled: true, direction: 'decreasing', currentbin: 'exclude' } },
      { type: 'histogram', x: N(200, 18, 0, 1), cumulative: { enabled: true, direction: 'decreasing', currentbin: 'half' } },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [0, 3, 0.5, 0.2] }],
  },
  {
    name: 'cumulative-density-sum',
    data: [
      { type: 'histogram', x: N(200, 19, 0, 1), cumulative: { enabled: true }, histnorm: 'probability density' },
      { type: 'histogram', x: N(200, 20, 0, 1), y: N(200, 21, 3, 1), histfunc: 'sum', histnorm: 'percent', cumulative: { enabled: true, direction: 'decreasing' } },
    ],
    layout: { barmode: 'overlay' },
  },
  {
    name: 'stack-shared-bins',
    data: [
      { type: 'histogram', x: N(300, 22, 0, 1) },
      { type: 'histogram', x: N(300, 23, 2, 3) },
    ],
    layout: { barmode: 'stack' },
    hovers: [...sweep(13), { bar: [1, 6, 0.5, 0.5] }, { bar: [0, 2, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'group-shared-bins',
    data: [
      { type: 'histogram', x: N(300, 24, 0, 1) },
      { type: 'histogram', x: N(150, 25, 0.5, 0.5) },
    ],
    hovers: [...sweep(13), { bar: [1, 3, 0.5, 0.5] }, { bar: [0, 3, 0.5, 0.5], hovermode: 'x' }],
  },
  {
    name: 'bingroup-overlay',
    data: [
      { type: 'histogram', x: N(300, 26, 0, 1), bingroup: 'g' },
      { type: 'histogram', x: N(300, 27, 3, 0.5) },
      { type: 'histogram', x: N(300, 28, 4, 2), bingroup: 'g' },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [1, 3, 0.5, 0.5] }],
  },
  {
    name: 'dates-months',
    data: [{ type: 'histogram', x: { __gen: 'dates', n: 400, seed: 29, start: T2023, span: 900, unit: DAY } }],
    hovers: [{ bar: [0, 5, 0.5, 0.5] }],
  },
  {
    name: 'dates-hours',
    data: [{ type: 'histogram', x: { __gen: 'dates', n: 300, seed: 30, start: T2023, span: 3 * 24 * 60, unit: 60000 } }],
    hovers: [{ bar: [0, 5, 0.5, 0.5] }],
  },
  {
    name: 'dates-size-M3',
    data: [{ type: 'histogram', x: { __gen: 'dates', n: 300, seed: 31, start: T2023, span: 700, unit: DAY }, xbins: { size: 'M3' } }],
    hovers: [{ bar: [0, 2, 0.5, 0.5] }],
  },
  {
    name: 'category',
    data: [
      { type: 'histogram', x: ['b', 'a', 'c', 'a', 'b', 'a', 'd', 'c', 'a', 'b', 'b', 'e'] },
      { type: 'histogram', x: ['c', 'c', 'f', 'a'] },
    ],
    hovers: [...sweep(13), { bar: [0, 1, 0.5, 0.5] }, { bar: [1, 0, 0.5, 0.5] }],
  },
  {
    name: 'large-100k',
    data: [{ type: 'histogram', x: N(100000, 32, 50, 12, 3) }],
    hovers: [{ bar: [0, 40, 0.5, 0.5] }],
  },
  {
    name: 'large-100k-stack-two',
    data: [
      { type: 'histogram', x: N(100000, 33, 0, 1, 4) },
      { type: 'histogram', x: N(50000, 34, 1, 2, 4) },
    ],
    layout: { barmode: 'stack' },
    hovers: [{ bar: [1, 20, 0.5, 0.5] }],
  },
  {
    name: 'large-ints-hash',
    data: [{ type: 'histogram', x: INTS(100000, 50, 0, 20) }],
    hovers: [{ bar: [0, 3, 0.5, 0.5] }],
  },
  {
    name: 'typed-array-input',
    data: [{ type: 'histogram', x: { __typed: 'Float64Array', data: [0.5, 1.25, 1.5, 2.75, 3, 3.1, 3.2, 4.9, 2.2, 1.7, -0.3] }, cumulative: { enabled: true, currentbin: 'half' } }],
    hovers: [{ bar: [0, 2, 0.5, 0.5] }],
  },
  {
    name: 'single-value-overlay',
    data: [
      { type: 'histogram', x: N(200, 35, 0, 1) },
      { type: 'histogram', x: [2, 2, 2, 2] },
      { type: 'histogram', x: [3.5, 3.5] },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [1, 0, 0.5, 0.5] }],
  },
  {
    name: 'single-values-only-overlay',
    data: [
      { type: 'histogram', x: [1, 1, 1] },
      { type: 'histogram', x: [4, 4] },
    ],
    layout: { barmode: 'overlay' },
  },
  {
    name: 'gaps',
    data: [{ type: 'histogram', x: [1, null, 2.5, 'abc', 3, 2, '__NaN__', 1.5, 2.2, 4, null, 3.3] }],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }],
  },
  {
    name: 'trace-start-end',
    data: [
      { type: 'histogram', x: N(300, 36, 2, 2) },
      { type: 'histogram', x: N(300, 37, 2, 2), xbins: { start: 0, end: 4 } },
    ],
    layout: { barmode: 'stack' },
    hovers: [{ bar: [1, 1, 0.5, 0.5] }],
  },
  {
    name: 'barnorm-percent-stack',
    data: [
      { type: 'histogram', x: N(300, 38, 0, 1) },
      { type: 'histogram', x: N(300, 39, 0.5, 1) },
    ],
    layout: { barmode: 'stack', barnorm: 'percent' },
    hovers: [{ bar: [0, 4, 0.5, 0.5] }],
  },
  {
    name: 'int-nbins-large',
    data: [{ type: 'histogram', x: INTS(100, 40, 0, 5), nbinsx: 100 }],
    hovers: [{ bar: [0, 0, 0.5, 0.5] }],
  },
  {
    name: 'log-axis',
    data: [{ type: 'histogram', x: N(200, 41, 100, 30) }],
    layout: { xaxis: { type: 'log' } },
  },
  {
    name: 'horizontal-funcs-group',
    data: [
      { type: 'histogram', y: ['x', 'y', 'x', 'z', 'y', 'x'], x: [1, 2, 3, 4, 5, 6], histfunc: 'sum', orientation: 'h' },
      { type: 'histogram', y: ['x', 'y', 'x', 'z', 'y', 'x'], x: [1, 2, 3, 4, 5, 6], histfunc: 'avg', orientation: 'h' },
    ],
    hovers: [...sweep(13), { bar: [1, 0, 0.5, 0.5] }, { bar: [0, 2, 0.5, 0.5], hovermode: 'y' }],
  },
  {
    name: 'mixed-bar-histogram-overlay',
    data: [
      { type: 'histogram', x: INTS(100, 42, 1, 6), opacity: 0.6 },
      { type: 'bar', x: [1, 2, 3, 4, 5, 6], y: [10, 12, 15, 20, 18, 16], opacity: 0.6 },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [0, 2, 0.5, 0.5] }],
  },
  // fx/hover.js x-mode winning point + re-search across overlaid histograms
  {
    name: 'hover-x-overlay-research',
    data: [
      { type: 'histogram', x: [1, 2, 2, 3, 3, 3, 4, 4, 5] },
      { type: 'histogram', x: [1.5, 2.2, 2.7, 3.1, 3.3, 6.2, 7.5], xbins: { size: 0.7 } },
    ],
    layout: { barmode: 'overlay', hovermode: 'x' },
    hovers: [...sweep(13), { px: [150, 200] }, { px: [250, 300] }, { px: [400, 350] }, { px: [560, 380] }, { px: [150, 200], hovermode: 'closest' }],
  },
  {
    name: 'hidden-hist-bingroup-overlay',
    data: [
      { type: 'histogram', y: [1, 2, 3, 40], visible: false, bingroup: 'g', ybins: { start: 0, end: 50, size: 10 } },
      { type: 'histogram', y: [1, 2, 2, 3, 4], bingroup: 'g' },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [1, 1, 0.5, 0.5], hovermode: 'y' }],
  },
  {
    name: 'hidden-hist-nbins-group',
    data: [
      { type: 'histogram', y: [1, 2, 3, 100], visible: false, nbinsy: 50 },
      { type: 'histogram', y: [1, 2, 2, 3, 4] },
    ],
    layout: { barmode: 'group' },
    hovers: [{ bar: [1, 1, 0.5, 0.5], hovermode: 'y' }],
  },
  {
    name: 'hidden-hist-stack',
    data: [
      { type: 'histogram', y: [1, 2, 3, 4], visible: false },
      { type: 'histogram', y: [1, 2, 2, 3, 4] },
    ],
    layout: { barmode: 'stack' },
    hovers: [{ bar: [1, 1, 0.5, 0.5], hovermode: 'y' }],
  },
  {
    name: 'empty-first-nbins',
    data: [
      { type: 'histogram', x: [], nbinsx: 2 },
      { type: 'histogram', x: [1, 2, 2, 3] },
    ],
    hovers: [{ bar: [1, 1, 0.5, 0.5] }],
  },
  {
    name: 'empty-first-xbins',
    data: [
      { type: 'histogram', x: [], xbins: { start: 0, end: 10, size: 5 } },
      { type: 'histogram', x: [1, 2, 2, 3] },
    ],
    hovers: [{ bar: [1, 1, 0.5, 0.5] }],
  },
  {
    name: 'null-bin-size',
    data: [{ type: 'histogram', x: [1, 2, 2, 3, 3, 3, 4, 4, 5, 7, 9, 12, 13, 15, 18, 22], nbinsx: 4, xbins: { size: null } }],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }],
  },
  {
    name: 'null-bin-start-group',
    data: [
      { type: 'histogram', x: N(200, 51, 0, 1), xbins: { start: null, end: null, size: 0.5 } },
      { type: 'histogram', x: N(200, 52, 1, 1), xbins: { start: -2, end: null } },
    ],
    layout: { barmode: 'stack' },
  },
  {
    name: 'typed-infinity-autobin',
    data: [
      {
        type: 'histogram',
        x: { __typed: 'Float64Array', data: [...Array(300).fill(0), ...Array(300).fill(1000), '__Infinity__', ...Array(300).fill(2000)] },
      },
    ],
    hovers: [{ bar: [0, 1, 0.5, 0.5] }],
  },
  {
    name: 'cumulative-minmax-null',
    data: [
      { type: 'histogram', x: [1, 2, 3, 4], y: ['a', 'b', 'c', 'd'], histfunc: 'min', cumulative: { enabled: true } },
      { type: 'histogram', x: [1, 2, 3, 4, 5, 6], y: ['a', 2, 3, 'b', 5, 'c'], histfunc: 'max', cumulative: { enabled: true } },
      { type: 'histogram', x: [1, 2, 3, 4, 5, 6], y: ['a', 2, 3, 'b', 5, 'c'], histfunc: 'max', cumulative: { enabled: true, currentbin: 'exclude' } },
      { type: 'histogram', x: [1, 2, 3, 4, 5, 6], y: ['a', 2, 3, 'b', 5, 'c'], histfunc: 'min', cumulative: { enabled: true, direction: 'decreasing' } },
      { type: 'histogram', x: [1, 2, 3, 4, 5, 6], y: ['a', 2, 3, 'b', 5, 'c'], histfunc: 'min', cumulative: { enabled: true, direction: 'decreasing', currentbin: 'exclude' } },
      { type: 'histogram', x: [1, 2, 3, 4, 5, 6], y: ['a', 2, 3, 'b', 5, 'c'], histfunc: 'max', cumulative: { enabled: true, currentbin: 'half' } },
      { type: 'histogram', x: [1, 2, 3, 4, 5, 6], y: ['a', 2, 3, 'b', 5, 'c'], histfunc: 'avg', cumulative: { enabled: true } },
    ],
    layout: { barmode: 'overlay' },
  },
  {
    name: 'autobinx-true-stale-bins',
    data: [
      { type: 'histogram', x: N(200, 40, 0, 1), autobinx: true, xbins: { start: 0, end: 1, size: 0.1 } },
      { type: 'histogram', y: N(200, 41, 2, 1), autobiny: true, ybins: { start: 0, end: 1, size: 0.1 }, nbinsy: 5 },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [0, 2, 0.5, 0.5] }],
  },
  {
    name: 'autobinx-false',
    data: [{ type: 'histogram', x: N(200, 42, 0, 1), autobinx: false }],
  },
  {
    name: 'huge-range',
    data: [
      { type: 'histogram', x: [-1e300, 1e300, 0, 5] },
      { type: 'histogram', x: [1e305, -1e305, 3e305, 2], y: [1, 2, 3, 4], histfunc: 'sum' },
    ],
    layout: { barmode: 'overlay' },
  },
  {
    name: 'reversed-bins',
    data: [
      { type: 'histogram', x: N(100, 13, 2, 1), xbins: { start: 5, end: 0, size: 1 } },
      { type: 'histogram', x: N(100, 14, 2, 1) },
    ],
    layout: { barmode: 'overlay' },
    hovers: [{ bar: [1, 2, 0.5, 0.5] }],
  },
  {
    name: 'hist2d-date-months',
    data: [{ type: 'histogram2d', x: ['2024-01-01', '2024-01-03', '2024-02-01', '2024-01-03'], y: ['a', 'b', 'a', 'c'] }],
  },
  {
    name: 'hist2d-count',
    data: [{ type: 'histogram2d', x: N(400, 43, 0, 1), y: N(400, 44, 2, 0.5) }],
  },
  {
    name: 'hist2d-avg-nbins-norm',
    data: [{ type: 'histogram2d', x: N(300, 45, 0, 1), y: N(300, 46, 0, 1), z: N(300, 47, 5, 1), histfunc: 'avg', nbinsx: 6, nbinsy: 5 }],
  },
  {
    name: 'hist2d-density-explicit',
    data: [{ type: 'histogram2d', x: N(300, 48, 0, 1), y: INTS(300, 49, 0, 4), histnorm: 'probability density', xbins: { start: -3, end: 3, size: 1 } }],
  },
  {
    name: 'nolen-first-count-axis',
    data: [
      { type: 'histogram', x: [], y: ['2046-06-16'] },
      { type: 'histogram', y: ['2017-06-23', '2017-06-23 00:00:09'] },
    ],
  },
  {
    name: 'date-axis-invalid-bin-bound',
    data: [{ type: 'histogram', x: ['c1','c2','c3','c4','c5','c1','c2','c3','c4','c5','c1','c2','c3','c4','c5','c1','c2','c3','c4','c5','c1','c2','c3','c4','c5','c1','c2','c3','c4','c5'], nbinsx: 7.5, xbins: { size: 10, start: -360 }, name: 'n1' }],
    layout: { xaxis: { type: 'date' }, bargap: 0.5 },
  },
  {
    name: 'hidden-hoverinfo',
    data: [{ type: 'histogram', x: [] }, { type: 'histogram', x: [1, 2, 2, 3] }],
  },
];

await recordFigures(FIGURES, join(ROOT, 'packages/hyperplot/test/fixtures/histogram'));

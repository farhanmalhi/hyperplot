// Reference fixtures for the multi-point hover modes ('x', 'y', 'x unified',
// 'y unified', plus 'closest' for a few figures), recorded from real
// plotly.js 4.3.1 in Chromium with real mouse input.
//
// For every figure x mode x cursor position it saves:
//  - the plotly_hover payload (points, xvals/yvals, xPixel/yPixel) and gd._hoverdata
//  - every hover label: the internal hover point bound to g.hovertext (d3 __data__:
//    x0..y1, xLabel/yLabel/text/name, colour, distance, anchor, bx/by/ty0, offset...),
//    its DOM (transform, path d + style, text.nums / text.name / rect attributes) and
//    the text boxes as createHoverText measured them (clone at (0,0), client rect
//    relative to the paper)
//  - the common axis label (g.axistext) DOM + its text box and per-tspan widths
//  - the unified hover box (g.legend in the hover layer): DOM, entry data, text widths
//  - the spikelines
// plus the layout defaults Plotly fills in (hovermode, hoverdistance, hoverlabel, spikes).
//
// usage (from bench/): node gen-fixtures-hover.mjs   [ONLY=<figure regex>] [OUT=<dir>] [BROWSER=firefox|webkit]
// writes packages/hyperplot/test/fixtures/hover/<figure>.json and defaults.json
import { launch } from './browser.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// OUT=<dir> writes elsewhere (e.g. a Firefox / WebKit recording for a cross-engine check)
const OUT = process.env.OUT ?? join(here, '..', 'packages', 'hyperplot', 'test', 'fixtures', 'hover');
const PLOTLY = join(here, '..', 'node_modules', '.pnpm', 'plotly.js-dist-min@4.3.1', 'node_modules', 'plotly.js-dist-min', 'plotly.min.js');

const X6 = [1, 2, 3, 4, 5, 6];
const MODES = ['x', 'y', 'x unified', 'y unified'];
const WITH_CLOSEST = [...MODES, 'closest'];

/** cursor: data coordinates on the first axes, plus an optional pixel nudge */
const c = (x, y, dx = 0, dy = 0) => ({ x, y, dx, dy });
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

/**
 * Large traces are stored as a `gen` spec (the fixture keeps the spec, the
 * page gets the data). test/hovermode.test.ts has the same expandTrace.
 */
export function expandTrace(t) {
  if (!t.gen) return t;
  const g = t.gen;
  const out = { ...t };
  delete out.gen;
  if (g.kind === 'random') {
    let s = g.seed >>> 0;
    const rand = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    out.x = new Array(g.n);
    out.y = new Array(g.n);
    for (let i = 0; i < g.n; i++) {
      out.x[i] = Math.round(rand() * g.x[0]) / g.x[1];
      out.y[i] = Math.round(rand() * g.y[0]) / g.y[1];
    }
  } else if (g.kind === 'ramp') {
    out.x = range(g.n, (i) => i * 1e-3);
    out.y = range(g.n, (i) => ((i * 7919) % 1000) / 100);
  } else if (g.kind === 'svg') {
    out.x = range(g.n, (i) => i / 30);
    out.y = range(g.n, (i) => ((i * 31) % 100) / 10);
  }
  return out;
}

const TREE_DATA = [
  { type: 'scattergl', mode: 'markers', name: 'cloud', gen: { kind: 'random', n: 150000, seed: 7, x: [1e6, 1e4], y: [1e5, 1e4] } },
  { type: 'scattergl', mode: 'lines', name: 'ramp', gen: { kind: 'ramp', n: 100000 } },
  { type: 'scatter', mode: 'markers', name: 'svg', gen: { kind: 'svg', n: 3000 } },
];
const GT_A = { type: 'scatter', mode: 'lines', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'a', legendgroup: 'A', legendgrouptitle: { text: 'Group A', font: { size: 20, color: '#aa0000', family: 'Courier New' } } };
const GT_B = { type: 'scattergl', mode: 'markers', x: X6, y: [2, 3, 4, 5, 6, 7], name: 'b', legendgroup: 'B', legendgrouptitle: { text: 'Group B' } };

const figures = [
  {
    name: 'two-lines',
    modes: WITH_CLOSEST,
    data: [
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [3, 1, 4, 1, 5, 9], name: 'alpha' },
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [2, 2.5, 3, 3.5, 4, 4.5], name: 'beta' },
    ],
    cursors: [c(3, 4), c(3.15, 2), c(6, 9), c(1, 3), c(4.2, 1.2)],
  },
  {
    name: 'diff-grids',
    data: [
      { type: 'scattergl', mode: 'markers', x: [0, 2, 4, 6, 8, 10], y: [1, 3, 2, 5, 4, 6], name: 'even' },
      { type: 'scattergl', mode: 'lines', x: [1, 2.8, 5, 7.2, 9], y: [2, 1, 4, 3, 5], name: 'odd' },
      { type: 'scattergl', mode: 'lines+markers', x: [0, 2.5, 5, 7.5, 10], y: [0.5, 2.5, 3.5, 4.5, 5.5], name: 'quarter' },
    ],
    cursors: [c(2, 3), c(2.6, 2.5), c(5.05, 3.6), c(9.6, 5.5), c(0.2, 0.6)],
  },
  {
    name: 'gaps',
    data: [
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [1, null, 3, null, 5, 6], name: 'gappy' },
      { type: 'scattergl', mode: 'lines+markers', x: X6, y: [2, 3, null, 5, 4, 3], name: 'other' },
    ],
    cursors: [c(2, 3), c(3, 2), c(4, 5), c(1.1, 1.5)],
  },
  {
    name: 'bubble-sizes',
    data: [
      { type: 'scatter', mode: 'markers', x: [1, 2, 3, 4, 5], y: [1, 2, 3, 4, 5], marker: { size: 0 }, name: 'size0' },
      { type: 'scatter', mode: 'markers', x: [1.2, 2.2, 3.2, 4.2], y: [2, 3, 4, 5], marker: { size: [0, 14, 30, -4] }, name: 'arr' },
      { type: 'scatter', mode: 'markers', x: [1.4, 2.4, 3.4, 4.4], y: [3, 4, 5, 6], marker: { size: [20, 40, 80, 30], sizemode: 'area', sizeref: 2, sizemin: 5 }, name: 'area' },
      { type: 'scatter', mode: 'markers', x: [1.6, 2.6, 3.6], y: [4, 5, 6], marker: { size: [10, null, 'a'], sizemin: 3 }, name: 'junk' },
    ],
    cursors: [c(2.05, 2.5), c(2.3, 3.2), c(3.5, 5), c(1.5, 4.1)],
  },
  {
    // numeric epoch ms on a date axis: Plotly shifts them by the local timezone offset (dateTime2ms);
    // record with TZ=Europe/Berlin (the test sets the same TZ)
    name: 'dates-ms',
    layout: { xaxis: { type: 'date' } },
    data: [
      { type: 'scattergl', mode: 'lines+markers', x: [1704067200000, 1704153600000, 1704240000000, 1704326400000], y: [3, 5, 4, 6], name: 'ms' },
      { type: 'scatter', mode: 'lines+markers', x: ['2024-01-01 12:00', '2024-01-02 12:00', '2024-01-03 12:00'], y: [4, 3, 5], name: 'iso' },
    ],
    cursors: [c('2024-01-02', 4), c('2024-01-02 18:00', 4.5), c('2024-01-03 03:00', 5)],
  },
  {
    name: 'marker-sizes',
    data: [
      { type: 'scatter', mode: 'markers', x: [1, 2, 3, 4], y: [1, 2, 3, 4], marker: { size: 24 }, name: 'big svg' },
      { type: 'scattergl', mode: 'markers', x: [1.15, 2.15, 3.15, 4.15], y: [2, 3, 4, 5], marker: { size: 6 }, name: 'small gl' },
      { type: 'scatter', mode: 'lines', x: [1.3, 2.3, 3.3, 4.3], y: [3, 1, 2, 1], name: 'line svg' },
    ],
    cursors: [c(2.05, 2.5), c(2.2, 3), c(3.1, 2), c(3.3, 2.1)],
  },
  {
    name: 'heatmap-scatter',
    modes: WITH_CLOSEST,
    data: [
      { type: 'heatmap', z: [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]] },
      { type: 'scatter', mode: 'markers', x: [0.2, 1.4, 2.6], y: [0.5, 1.2, 1.8], name: 'pts' },
    ],
    cursors: [c(1.4, 1.2), c(2.9, 0.1), c(0.3, 0.3)],
  },
  {
    name: 'heatmap',
    data: [{ type: 'heatmap', z: [[1, 2, 3], [4, null, 6]], x: [10, 20, 30], y: [0, 1] }],
    cursors: [c(20, 0), c(20, 1), c(30, 1)],
  },
  {
    name: 'dates',
    data: [
      { type: 'scattergl', mode: 'lines+markers', x: ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05'], y: [10, 12, 9, 14, 11], name: 'daily' },
      { type: 'scattergl', mode: 'lines', x: ['2026-01-01 12:00', '2026-01-02 12:00', '2026-01-03 12:00', '2026-01-04 12:00'], y: [11, 10, 13, 12], name: 'noon' },
    ],
    cursors: [c('2026-01-02', 12), c('2026-01-03 10:00', 11), c('2026-01-05', 11)],
  },
  {
    name: 'category',
    data: [
      { type: 'scatter', mode: 'markers', x: ['A', 'B', 'C', 'D'], y: [1, 3, 2, 4], name: 'abcd' },
      { type: 'scatter', mode: 'lines+markers', x: ['B', 'D', 'E'], y: [2, 3, 1], name: 'bde' },
    ],
    cursors: [c('B', 2.5), c('C', 2), c('E', 1), c('B', 2.5, 15, 0)],
  },
  {
    name: 'log-y',
    layout: { yaxis: { type: 'log' } },
    data: [
      { type: 'scattergl', mode: 'lines+markers', x: X6, y: [1, 10, 100, 1000, 1e4, 1e5], name: 'decades' },
      { type: 'scattergl', mode: 'markers', x: X6, y: [3, 30, 20, 2000, 500, 9e4], name: 'noisy' },
    ],
    cursors: [c(3, 100), c(4.1, 1500), c(6, 9e4)],
  },
  {
    name: 'stack',
    data: Array.from({ length: 12 }, (_, i) => ({
      type: i % 2 ? 'scattergl' : 'scatter',
      mode: ['lines', 'markers', 'lines+markers'][i % 3],
      x: X6,
      y: X6.map((x) => 5 + i * 0.06 + (x % 2) * 0.01),
      name: `s${i}`,
    })),
    cursors: [c(3, 5.3), c(6, 5.6), c(1, 5)],
  },
  {
    name: 'crowded',
    layout: { height: 320 },
    data: Array.from({ length: 30 }, (_, i) => ({ type: 'scattergl', mode: 'lines', x: X6, y: X6.map((x) => i + x * 0.01), name: `c${i}` })),
    cursors: [c(3, 15), c(5, 2)],
  },
  {
    name: 'names-text',
    data: [
      { type: 'scatter', mode: 'markers', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'a very long trace name indeed', text: ['t1', 't2', 't3', 't4', 't5', 't6'] },
      { type: 'scatter', mode: 'markers', x: X6, y: [2, 3, 4, 5, 6, 7], name: 'n2', hovertext: 'same for all', hoverinfo: 'y+text' },
      { type: 'scatter', mode: 'markers', x: X6, y: [3, 4, 5, 6, 7, 8], name: 'n3', hoverinfo: 'x+name' },
      { type: 'scatter', mode: 'markers', x: X6, y: [4, 5, 6, 7, 8, 9], name: 'n4', hoverinfo: 'none' },
      { type: 'scatter', mode: 'markers', x: X6, y: [5, 6, 7, 8, 9, 10], name: 'n5', hoverinfo: 'skip' },
    ],
    cursors: [c(3, 4), c(5, 7)],
  },
  {
    name: 'names-common',
    data: [
      { type: 'scattergl', mode: 'markers', x: X6, y: [1, 2, 3, 4, 5, 6], name: '<b>bold</b> name', text: ['p<br>one', 'p two', 'p three', 'p four', 'p five', 'p six'] },
      { type: 'scattergl', mode: 'markers', x: X6, y: [2, 2.5, 3.5, 4.5, 5.5, 7], name: '', hoverinfo: 'x+y' },
      { type: 'scattergl', mode: 'markers', x: X6, y: [3, 3.5, 4, 5, 6, 8], name: 'third', hoverinfo: 'x+y+name' },
    ],
    cursors: [c(3, 3.5), c(1, 1)],
  },
  {
    name: 'templates',
    data: [
      { type: 'scatter', mode: 'markers', x: X6, y: [1.5, 2.25, 3, 3.75, 4.5, 5.25], name: 'tmpl', hovertemplate: 'y=%{y:.2f}<extra>%{fullData.name}</extra>' },
      { type: 'scattergl', mode: 'markers', x: [1.1, 2.1, 3.1, 4.1, 5.1, 6.1], y: [2, 3, 4, 5, 6, 7], name: 'other', hovertemplate: '%{xother}: %{y}' },
      { type: 'scattergl', mode: 'lines', x: X6, y: [4, 3, 2, 1, 2, 3], name: 'plain' },
    ],
    cursors: [c(2, 2.25), c(4.1, 5)],
  },
  {
    name: 'reversed-y',
    layout: { yaxis: { autorange: 'reversed' } },
    data: [
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'r0' },
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [1, 2.2, 3, 4.4, 5, 6.6], name: 'r1' },
      { type: 'scattergl', mode: 'markers', x: X6, y: [1, 2.4, 3.05, 4.8, 5, 7.2], name: 'r2' },
    ],
    cursors: [c(1, 1), c(3, 3), c(5, 5)],
  },
  {
    name: 'colors',
    modes: WITH_CLOSEST,
    data: [
      { type: 'scattergl', mode: 'markers', x: X6, y: [1, 2, 3, 4, 5, 6], marker: { color: 'rgba(214,39,40,0.15)', size: 14 }, name: 'faint' },
      { type: 'scatter', mode: 'markers', x: X6, y: [2, 3, 4, 5, 6, 7], marker: { color: [1, 2, 3, 4, 5, 6], colorscale: 'Viridis', size: 10 }, name: 'scaled' },
      { type: 'scatter', mode: 'lines', x: X6, y: [3, 4, 5, 6, 7, 8], line: { color: '#2ca02c' }, name: 'green line' },
      { type: 'scattergl', mode: 'lines+markers', x: X6, y: [4, 5, 6, 7, 8, 9], marker: { color: 'rgba(0,0,255,0.6)' }, line: { color: '#9467bd', width: 3 }, name: 'mixed' },
    ],
    cursors: [c(3, 4.5), c(5, 6)],
  },
  {
    name: 'edges',
    modes: WITH_CLOSEST,
    layout: { margin: { l: 12, r: 12, t: 12, b: 30 } },
    data: [
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'rising and rising' },
      { type: 'scattergl', mode: 'lines+markers', x: X6, y: [6, 5, 4, 3, 2, 1], name: 'falling' },
    ],
    cursors: [c(6, 6), c(1, 1), c(1, 6), c(6, 1), c(3.5, 3.5)],
  },
  {
    name: 'hoverdistance-small',
    layout: { hoverdistance: 5 },
    data: [
      { type: 'scatter', mode: 'markers', x: X6, y: [3, 1, 4, 1, 5, 9], name: 'p' },
      { type: 'scattergl', mode: 'lines', x: X6, y: [2, 2.5, 3, 3.5, 4, 4.5], name: 'q' },
    ],
    cursors: [c(3, 4, 4, 0), c(3, 4, 8, 0), c(3, 4, 0, 6)],
  },
  {
    name: 'hoverdistance-inf',
    layout: { hoverdistance: -1 },
    data: [
      { type: 'scatter', mode: 'markers', x: X6, y: [3, 1, 4, 1, 5, 9], name: 'p' },
      { type: 'scattergl', mode: 'lines', x: [1.5, 3.5, 5.5], y: [2, 3, 4], name: 'q' },
    ],
    cursors: [c(2.5, 6), c(4.6, 2)],
  },
  {
    name: 'legendgroup',
    data: [
      { type: 'scatter', mode: 'lines', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'g1 a', legendgroup: 'g1' },
      { type: 'scatter', mode: 'markers', x: X6, y: [2, 3, 4, 5, 6, 7], name: 'g1 b', legendgroup: 'g1' },
      { type: 'scattergl', mode: 'lines+markers', x: X6, y: [3, 4, 5, 6, 7, 8], name: 'g2 a', legendgroup: 'g2' },
      { type: 'scattergl', mode: 'lines', x: X6, y: [0, 1, 2, 3, 4, 5], name: 'solo' },
    ],
    cursors: [c(3, 4)],
  },
  {
    name: 'hoversort',
    layout: { hoversort: 'value descending' },
    data: [
      { type: 'scatter', mode: 'lines', x: X6, y: [1, 5, 3, 4, 5, 6], name: 'one' },
      { type: 'scatter', mode: 'lines', x: X6, y: [2, 3, 6, 5, 6, 7], name: 'two' },
      { type: 'scattergl', mode: 'lines', x: X6, y: [3, 4, 2, 6, 7, 8], name: 'three' },
    ],
    cursors: [c(3, 4), c(2, 3)],
  },
  {
    name: 'dark',
    layout: { paper_bgcolor: '#111111', plot_bgcolor: '#222222', font: { color: '#eeeeee' } },
    data: [
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [3, 1, 4, 1, 5, 9], name: 'alpha' },
      { type: 'scattergl', mode: 'lines+markers', x: X6, y: [2, 2.5, 3, 3.5, 4, 4.5], name: 'beta' },
    ],
    cursors: [c(3, 4), c(5, 4.5)],
  },
  {
    name: 'single',
    modes: WITH_CLOSEST,
    data: [{ type: 'scattergl', mode: 'lines+markers', x: X6, y: [3, 1, 4, 1, 5, 9] }],
    cursors: [c(4, 1), c(6, 9)],
  },
  {
    name: 'y-data',
    data: [
      { type: 'scatter', mode: 'lines+markers', x: [3, 1, 4, 1, 5, 9], y: X6, name: 'h one' },
      { type: 'scattergl', mode: 'lines+markers', x: [2, 2.5, 3, 3.5, 4, 4.5], y: X6, name: 'h two' },
      { type: 'scattergl', mode: 'markers', x: [5, 6, 7, 8, 9, 9.5], y: [1.2, 2.2, 3.2, 4.2, 5.2, 6.2], name: 'h three' },
    ],
    cursors: [c(4, 3), c(2.5, 2), c(9, 6), c(3.5, 4.1)],
  },
  {
    name: 'gl-unsorted',
    data: [
      { type: 'scattergl', mode: 'markers', x: [5, 1, 3, 3, 2, 6, 4], y: [1, 2, 3, 4, 5, 6, 7], name: 'shuffled' },
      { type: 'scatter', mode: 'markers', x: [3, 1, 3, 5], y: [2, 2, 5, 3], name: 'dupes' },
    ],
    cursors: [c(3, 3.5), c(3, 5), c(5.5, 2)],
  },
  {
    name: 'axis-sides',
    layout: { xaxis: { side: 'top' }, yaxis: { side: 'right' }, showlegend: false },
    data: [
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [3, 1, 4, 1, 5, 9], name: 'top/right a' },
      { type: 'scattergl', mode: 'lines+markers', x: X6, y: [2, 2.5, 3, 3.5, 4, 4.5], name: 'b' },
    ],
    cursors: [c(3, 4), c(1, 3), c(6, 9)],
  },
  {
    name: 'align-colors',
    layout: { showlegend: false },
    data: [
      { type: 'scatter', mode: 'markers', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'right aligned', hoverlabel: { align: 'right', bgcolor: '#ffee00', bordercolor: '#0000ff', font: { size: 16, family: 'Courier New', color: '#aa0000' } } },
      { type: 'scatter', mode: 'markers', x: X6, y: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5], name: 'left, no arrow', text: ['line one<br>line two', 'b', 'c', 'd', 'e', 'f'], hoverlabel: { align: 'left', showarrow: false } },
      { type: 'scattergl', mode: 'markers', x: X6, y: [2, 3, 4, 5, 6, 7], name: 'n', hoverlabel: { namelength: 1 } },
    ],
    cursors: [c(1, 1.5), c(3, 3.5), c(6, 6.5)],
  },
  {
    name: 'unified-groups',
    layout: { hoverlabel: { align: 'right' } },
    data: [
      { type: 'scatter', mode: 'lines', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'a1', legendgroup: 'A', legendgrouptitle: { text: 'Group A' } },
      { type: 'scattergl', mode: 'markers', x: X6, y: [2, 3, 4, 5, 6, 7], name: 'b1', legendgroup: 'B', legendgrouptitle: { text: 'Group B' }, legendrank: 1 },
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [3, 4, 5, 6, 7, 8], name: 'a2', legendgroup: 'A', marker: { color: ['red', 'green', 'blue', 'orange', 'purple', 'black'], size: 9 } },
      { type: 'scatter', mode: 'markers', x: X6, y: [0, 1, 2, 3, 4, 5], name: 'solo', marker: { color: [1, 2, 3, 4, 5, 6], colorscale: 'Viridis', symbol: 'diamond' } },
    ],
    cursors: [c(3, 4), c(5.5, 6)],
  },
  // round 1 fixes: SVG gaps with dense neighbours (scatter calc drops a point missing x or y)
  {
    name: 'dense-gaps',
    modes: WITH_CLOSEST,
    data: [
      { type: 'scatter', mode: 'markers', x: range(121, (i) => +(i * 0.05).toFixed(2)), y: range(121, (i) => (i === 60 ? null : +Math.sin(i * 0.05).toFixed(4))), name: 'y gap' },
      { type: 'scatter', mode: 'lines+markers', x: range(121, (i) => (i === 30 ? null : +(i * 0.05).toFixed(2))), y: range(121, (i) => +(0.5 + i * 0.02).toFixed(2)), name: 'x gap' },
      { type: 'scattergl', mode: 'markers', x: range(121, (i) => +(i * 0.05).toFixed(2)), y: range(121, (i) => (i === 80 ? null : +Math.cos(i * 0.05).toFixed(4))), name: 'gl y gap' },
    ],
    cursors: [c(3, 0.2), c(4, -0.6), c(1.5, 1.1), c(2, 0.9)],
  },
  // heatmap given by brick edges on log axes: the label is the calc-space mean of the edges
  {
    name: 'log-heatmap',
    modes: WITH_CLOSEST,
    layout: { xaxis: { type: 'log' } },
    data: [
      { type: 'heatmap', z: [[1, 2], [3, 4]], x: [1, 10, 100], y: [0, 1, 2] },
      { type: 'scatter', mode: 'markers', x: [2, 20, 50], y: [0.5, 1.5, 1.2], name: 'pts' },
    ],
    cursors: [c(3, 0.5), c(30, 1.5), c(50, 1.21), c(1.5, 1.9)],
  },
  {
    name: 'log-heatmap-smooth',
    layout: { yaxis: { type: 'log' } },
    data: [{ type: 'heatmap', z: [[1, 2, 3], [4, 5, 6]], x: [0, 1, 2, 3], y: [1, 10, 1000], zsmooth: 'best' }],
    cursors: [c(0.5, 3), c(2.5, 300)],
  },
  // values <= 0 on log axes: kept by calc, clipped to the plot edge
  {
    name: 'log-nonpos',
    modes: WITH_CLOSEST,
    layout: { xaxis: { type: 'log' }, yaxis: { type: 'log' } },
    data: [
      { type: 'scatter', mode: 'lines+markers', x: [0.1, 1, 10, 100, -5, 1000], y: [1, 0, 10, -3, 100, 1000], name: 'negs' },
      { type: 'scattergl', mode: 'markers', x: [0.3, 3, 30, 300, 0], y: [5, 50, 0.5, 500, 20], name: 'gl' },
    ],
    cursors: [c(1, 5), c(100, 2), c(1000, 100), c(300, 100), c(3, 20)],
  },
  // a visible: false trace still counts in searchData (rotateLabels in hovermode y)
  {
    name: 'hidden',
    modes: WITH_CLOSEST,
    data: [
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [1, 2, 3, 4, 5, 6], name: 'shown' },
      { type: 'scatter', mode: 'lines+markers', x: X6, y: [6, 5, 4, 3, 2, 1], name: 'hidden', visible: false },
    ],
    cursors: [c(3, 3), c(5, 2)],
  },
  // huge magnitudes are data, not gaps
  {
    name: 'huge',
    data: [
      { type: 'scatter', mode: 'lines+markers', x: [-1e300, -1e299, 0, 5e299, 1e300], y: [1e-300, 3e-300, 2e-300, 5e-301, 4e-300], name: 'huge' },
      { type: 'scattergl', mode: 'markers', x: [-5e299, 2e299, 7e299], y: [2e-300, 1e-300, 3e-300], name: 'huge gl' },
    ],
    cursors: [c(-5e299, 2e-300), c(1e300, 4e-300), c(5e299, 5e-301)],
  },
  // group title fonts from the second unified hover on: the last aliased trace's font
  { name: 'gtfont', modes: ['x unified', 'y unified'], data: [GT_A, GT_B], cursors: [c(3, 3.5), c(4, 4.5), c(2, 2.5)] },
  { name: 'gtfont-swap', modes: ['x unified', 'y unified'], data: [GT_B, GT_A], cursors: [c(3, 3.5), c(4, 4.5), c(2, 2.5)] },
  // scattergl traces of 1e5+ points: point-cluster tree box and range order
  { name: 'gl-tree', data: TREE_DATA, cursors: [c(50, 5), c(99, 9.9), c(0.5, 0.1), c(25.3, 7.7), c(73.21, 2.2)] },
  { name: 'gl-tree-inf', modes: ['x', 'closest'], layout: { hoverdistance: -1 }, data: TREE_DATA, cursors: [c(50, 5), c(10, 1)] },
];

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
await page.setContent('<!doctype html><html><head><style>body{margin:0}</style></head><body><div id="gd" style="width:700px;height:450px"></div></body></html>');
await page.addScriptTag({ path: PLOTLY });

// ------------------------------------------------------------------ in-page helpers
await page.evaluate(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const LABEL_KEYS = [
    'anchor', 'bx', 'by', 'ty0', 'txwidth', 'tx2width', 'offset', 'pos', 'posref', 'crossPos', 'del',
    'x0', 'x1', 'y0', 'y1', 'xLabel', 'yLabel', 'zLabel', 'text', 'name', 'nameOverride', 'color', 'bgcolor', 'borderColor',
    'fontFamily', 'fontSize', 'fontColor', 'textAlign', 'nameLength', 'hoverinfo', 'hovertemplate', 'idealAlign',
    'distance', 'spikeDistance', 'index', 'xLabelVal', 'yLabelVal', 'zLabelVal', 'xVal', 'yVal', 'mc', 'mlc', 'mlw', 'mrc', '_distinct',
  ];
  const plain = (v) => {
    if (v === undefined) return undefined;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
    if (Array.isArray(v) && v.every((e) => e === null || ['number', 'string', 'boolean'].includes(typeof e))) return v.map((e) => (typeof e === 'number' && !Number.isFinite(e) ? String(e) : e));
    return undefined;
  };
  const pick = (d) => {
    const out = {};
    for (const k of LABEL_KEYS) {
      if (!(k in d)) continue;
      const v = plain(d[k]);
      if (v !== undefined) out[k] = v;
      else if (d[k] === undefined) out[k] = { undefined: true };
    }
    if (d.trace) out.trace = { index: d.trace.index, type: d.trace.type };
    if (d.xa) out.xa = d.xa._id;
    if (d.ya) out.ya = d.ya._id;
    return out;
  };
  const attrs = (el, names) => {
    if (!el) return null;
    const o = {};
    for (const n of names) {
      const v = el.getAttribute(n);
      if (v !== null) o[n] = v;
    }
    return o;
  };
  const TEXT_ATTRS = ['class', 'x', 'y', 'text-anchor', 'style', 'data-unformatted', 'data-notex', 'transform', 'clip-path'];
  const textInfo = (t) => {
    if (!t) return null;
    const o = attrs(t, TEXT_ATTRS);
    o.textContent = t.textContent;
    o.lines = t.querySelectorAll('tspan.line').length;
    o.tspans = [...t.querySelectorAll('tspan')].map((s) => attrs(s, ['class', 'x', 'y', 'dy', 'style']));
    return o;
  };
  const gd = () => document.getElementById('gd');
  const paperRect = () => gd()._fullLayout._paper.node().getBoundingClientRect();
  /** createHoverText's getHoverTextBBox: the text alone at (0,0), relative to the paper */
  const measure = (t) => {
    if (!t) return null;
    const layer = gd()._fullLayout._hoverlayer.node();
    const g = document.createElementNS(NS, 'g');
    layer.appendChild(g);
    const cl = t.cloneNode(true);
    cl.removeAttribute('transform');
    cl.removeAttribute('clip-path');
    cl.setAttribute('x', '0');
    cl.setAttribute('y', '0');
    for (const s of cl.querySelectorAll('tspan.line')) {
      s.setAttribute('x', '0');
      s.setAttribute('y', '0');
    }
    g.appendChild(cl);
    const r = cl.getBoundingClientRect();
    const o = paperRect();
    g.remove();
    return { width: r.width, height: r.height, top: r.top - o.top, left: r.left - o.left };
  };
  /** Drawing.tester width of a string in the text element's font (common label lines) */
  const plainWidth = (str, like) => {
    const layer = gd()._fullLayout._hoverlayer.node();
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('style', like.getAttribute('style') || '');
    t.textContent = str;
    layer.appendChild(t);
    const w = t.getBoundingClientRect().width;
    t.remove();
    return w;
  };
  const layersInfo = (layers) => {
    if (!layers) return null;
    const o = attrs(layers, ['class', 'style', 'transform']);
    o.children = [...layers.children].map((g) => ({
      ...attrs(g, ['class', 'transform']),
      paths: [...g.querySelectorAll('path')].map((p) => attrs(p, ['class', 'd', 'style', 'transform'])),
    }));
    return o;
  };

  window.__hp = {
    async plot(fig, mode) {
      const layout = { width: 700, height: 450, ...(fig.layout || {}) };
      if (mode !== undefined) layout.hovermode = mode;
      await Plotly.newPlot(gd(), JSON.parse(JSON.stringify(fig.data)), layout);
      window.__ev = [];
      window.__added = [];
      gd().on('plotly_hover', (e) => window.__ev.push(e));
      if (window.__obs) window.__obs.disconnect();
      window.__obs = new MutationObserver((recs) => {
        for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && n.getAttribute('class') === 'hovertext' && !window.__added.includes(n)) window.__added.push(n);
      });
      window.__obs.observe(gd()._fullLayout._hoverlayer.node(), { childList: true });
      const fl = gd()._fullLayout;
      const ax = (a) => ({
        _id: a._id, type: a.type, range: a.range, _rl: a._rl, autorange: a.autorange, _offset: a._offset, _length: a._length, _m: a._m, _b: a._b,
        _mainLinePosition: a._mainLinePosition, side: a.side, color: a.color, showspikes: a.showspikes, spikemode: a.spikemode, spikesnap: a.spikesnap,
        spikecolor: a.spikecolor, spikethickness: a.spikethickness, spikedash: a.spikedash, hoverformat: a.hoverformat,
        _categories: a._categories && a._categories.length ? a._categories.slice() : undefined,
        unifiedhovertitle: a.unifiedhovertitle,
      });
      return {
        layout: {
          width: fl.width, height: fl.height, _size: fl._size, hovermode: fl.hovermode, hoverdistance: fl.hoverdistance, spikedistance: fl.spikedistance,
          hoversort: fl.hoversort, hoverlabel: JSON.parse(JSON.stringify(fl.hoverlabel)), paper_bgcolor: fl.paper_bgcolor, plot_bgcolor: fl.plot_bgcolor,
          font: fl.font, showlegend: fl.showlegend, legend: fl.legend ? { bgcolor: fl.legend.bgcolor, bordercolor: fl.legend.bordercolor, traceorder: fl.legend.traceorder, font: fl.legend.font } : null,
          _uid: fl._uid, xaxis: ax(fl.xaxis), yaxis: ax(fl.yaxis),
        },
        traces: gd()._fullData.map((t, ti) => ({
          mrc: t.type === 'scatter' && gd().calcdata[ti] ? gd().calcdata[ti].map((d) => (d.mrc === undefined ? null : d.mrc)) : undefined,
          index: t.index, type: t.type, mode: t.mode, name: t.name, uid: t.uid, visible: t.visible, hoverinfo: t.hoverinfo, hovertemplate: t.hovertemplate,
          opacity: t.opacity, legendgroup: t.legendgroup, showlegend: t.showlegend, _length: t._length,
          marker: t.marker ? { color: Array.isArray(t.marker.color) ? t.marker.color.slice() : t.marker.color, size: Array.isArray(t.marker.size) ? t.marker.size.slice() : t.marker.size, sizeref: t.marker.sizeref, sizemin: t.marker.sizemin, sizemode: t.marker.sizemode, symbol: t.marker.symbol, opacity: t.marker.opacity, line: t.marker.line && { color: t.marker.line.color, width: t.marker.line.width } } : undefined,
          line: t.line ? { color: t.line.color, width: t.line.width, dash: t.line.dash } : undefined,
          hoverlabel: t.hoverlabel ? JSON.parse(JSON.stringify(t.hoverlabel)) : undefined,
          fillcolor: t.fillcolor, zsmooth: t.zsmooth, hoverongaps: t.hoverongaps,
        })),
      };
    },
    target(cur) {
      const fl = gd()._fullLayout;
      const r = gd().getBoundingClientRect();
      const px = fl.xaxis._offset + fl.xaxis.l2p(fl.xaxis.d2l(cur.x)) + (cur.dx || 0);
      const py = fl.yaxis._offset + fl.yaxis.l2p(fl.yaxis.d2l(cur.y)) + (cur.dy || 0);
      return { x: Math.round(r.left + px), y: Math.round(r.top + py) };
    },
    snap() {
      const g = gd();
      const fl = g._fullLayout;
      const layer = fl._hoverlayer.node();
      const ev = window.__ev.splice(0);
      const e = ev[ev.length - 1];
      const r = g.getBoundingClientRect();
      const gLeft = g.offsetLeft + g.clientLeft;
      const gTop = g.offsetTop + g.clientTop;
      const pt = (p) => {
        const o = { curveNumber: p.curveNumber, pointNumber: p.pointNumber, pointIndex: p.pointIndex, x: p.x, y: p.y, xPixel: p.xPixel, yPixel: p.yPixel };
        for (const k of ['z', 'text', 'hovertext', 'customdata', 'marker.color', 'marker.size', 'pointNumbers']) if (k in p) o[k] = plain(p[k]) ?? null;
        if (p.bbox) o.bbox = { x0: p.bbox.x0 - gLeft, x1: p.bbox.x1 - gLeft, y0: p.bbox.y0 - gTop, y1: p.bbox.y1 - gTop };
        return o;
      };
      const out = {
        events: ev.length,
        event: e ? { points: e.points.map(pt), xvals: e.xvals, yvals: e.yvals, xPixel: e.xPixel, yPixel: e.yPixel, xaxes: e.xaxes.map((a) => a._id), yaxes: e.yaxes.map((a) => a._id) } : null,
        hoverdata: g._hoverdata ? g._hoverdata.map(pt) : null,
        // every label createHoverText made, in hoverData order (removed / deleted ones too)
        allLabels: window.__added.splice(0).map((n) => ({ ...pick(n.__data__), attached: n.isConnected })),
        order: [...layer.children].map((n) => n.getAttribute('class') || n.nodeName),
        labels: [...layer.querySelectorAll('g.hovertext')].map((lg) => {
          const nums = lg.querySelector('text.nums');
          const name = lg.querySelector('text.name');
          return {
            data: pick(lg.__data__),
            transform: lg.getAttribute('transform'),
            path: attrs(lg.querySelector('path'), ['d', 'style']),
            nums: textInfo(nums),
            name: textInfo(name),
            rect: attrs(lg.querySelector('rect'), ['x', 'y', 'width', 'height', 'style']),
            measure: { nums: measure(nums), name: measure(name) },
          };
        }),
        common: null,
        unified: null,
        spikes: [...layer.querySelectorAll('.spikeline')].map((l) => ({ tag: l.nodeName, ...attrs(l, ['class', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'fill', 'stroke-width', 'stroke', 'stroke-dasharray']) })),
      };
      const axt = layer.querySelector('g.axistext');
      if (axt) {
        const t = axt.querySelector('text');
        out.common = {
          transform: axt.getAttribute('transform'),
          path: attrs(axt.querySelector('path'), ['d', 'style']),
          text: textInfo(t),
          measure: measure(t),
          tspanWidths: [...t.querySelectorAll('tspan')].map((s) => plainWidth(s.textContent, t)),
        };
        const clip = t.getAttribute('clip-path');
        if (clip) {
          const id = /#([^)'"]+)/.exec(clip)?.[1];
          const cp = id && document.getElementById(id);
          out.common.clipPath = cp ? attrs(cp.querySelector('path'), ['d']) : null;
        }
      }
      const leg = layer.querySelector('g.legend');
      if (leg) {
        const lr = leg.getBoundingClientRect();
        const sb = leg.querySelector('g.scrollbox');
        const title = sb && sb.querySelector('text.legendtitletext');
        const clipAttr = sb && sb.getAttribute('clip-path');
        const clipId = clipAttr && /#([^)'"]+)/.exec(clipAttr)?.[1];
        const clipEl = clipId && document.getElementById(clipId);
        out.unified = {
          transform: leg.getAttribute('transform'),
          class: leg.getAttribute('class'),
          bbox: { width: lr.width, height: lr.height },
          bg: attrs(leg.querySelector('rect.bg'), ['class', 'shape-rendering', 'x', 'y', 'width', 'height', 'style']),
          scrollbox: attrs(sb, ['class', 'transform', 'clip-path']),
          clipRect: clipEl ? attrs(clipEl.querySelector('rect'), ['x', 'y', 'width', 'height']) : null,
          scrollbar: attrs(leg.querySelector('rect.scrollbar'), ['class', 'x', 'y', 'width', 'height', 'rx', 'ry', 'style']),
          title: textInfo(title),
          titleWidth: title ? measure(title).width : null,
          groups: [...leg.querySelectorAll('g.groups')].map((gr) => ({
            transform: gr.getAttribute('transform'),
            traces: [...gr.querySelectorAll('g.traces')].map((tg) => {
              const t = tg.querySelector('text.legendtext');
              return {
                transform: tg.getAttribute('transform'),
                style: tg.getAttribute('style'),
                text: textInfo(t),
                width: t ? measure(t).width : null,
                layers: layersInfo(tg.querySelector('g.layers')),
                data: pick((tg.__data__ || [])[0] || {}),
              };
            }),
          })),
          gradients: [...fl._defs.node().querySelectorAll('linearGradient')].map((lg) => ({ id: lg.id, ...attrs(lg, ['x1', 'x2', 'y1', 'y2']), stops: [...lg.querySelectorAll('stop')].map((s) => attrs(s, ['offset', 'stop-color', 'stop-opacity'])) })),
        };
      }
      return out;
    },
  };
});

mkdirSync(OUT, { recursive: true });
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;

for (const fig of figures) {
  if (only && !only.test(fig.name)) continue;
  const result = { figure: { name: fig.name, data: fig.data, layout: fig.layout ?? {}, cursors: fig.cursors }, modes: {} };
  for (const mode of fig.modes ?? MODES) {
    const info = await page.evaluate(([f, m]) => window.__hp.plot(f, m), [{ ...fig, data: fig.data.map(expandTrace) }, mode]);
    const snaps = [];
    for (const cur of fig.cursors) {
      // leave the plot first so every hover starts from a clean hover layer
      await page.mouse.move(2, 2);
      await page.waitForTimeout(80);
      await page.evaluate(() => { window.__ev.splice(0); window.__added.splice(0); });
      const p = await page.evaluate((cc) => window.__hp.target(cc), cur);
      await page.mouse.move(p.x, p.y);
      await page.waitForTimeout(140);
      const s = await page.evaluate(() => window.__hp.snap());
      snaps.push({ cursor: cur, client: p, ...s });
    }
    result.modes[mode] = { info, snaps };
  }
  writeFileSync(join(OUT, `${fig.name}.json`), JSON.stringify(result, null, 1));
  const counts = Object.entries(result.modes).map(([m, r]) => `${m}:${r.snaps.map((s) => s.hoverdata?.length ?? 0).join('/')}`);
  console.log(fig.name.padEnd(20), counts.join('  '));
}

// ------------------------------------------------------------------ layout defaults
if (!only || only.test('defaults')) {
  const one = [{ type: 'scatter', x: [1, 2], y: [1, 2] }];
  const two = [{ type: 'scatter', x: [1, 2], y: [1, 2] }, { type: 'scattergl', x: [1, 2], y: [2, 1] }];
  const cases = [
    ['empty', one, {}],
    ['x', one, { hovermode: 'x' }],
    ['y', one, { hovermode: 'y' }],
    ['closest', one, { hovermode: 'closest' }],
    ['false', one, { hovermode: false }],
    ['bogus', one, { hovermode: 'bogus' }],
    ['compare-old', one, { hovermode: 'compare' }],
    ['x unified one trace', one, { hovermode: 'x unified' }],
    ['x unified two traces', two, { hovermode: 'x unified' }],
    ['y unified two traces', two, { hovermode: 'y unified' }],
    ['x unified no legend', two, { hovermode: 'x unified', showlegend: false }],
    ['x unified legend colors', two, { hovermode: 'x unified', legend: { bgcolor: 'rgba(255,0,0,0.5)', bordercolor: '#00f', font: { size: 15, family: 'Courier New', color: '#123456' } } }],
    ['x unified dark paper', one, { hovermode: 'x unified', paper_bgcolor: '#222', font: { color: '#ddd', size: 14 } }],
    ['x unified hoverlabel', two, { hovermode: 'x unified', hoverlabel: { bgcolor: '#eee', bordercolor: '#f00', font: { size: 10 } } }],
    ['x unified spikes off', one, { hovermode: 'x unified', xaxis: { showspikes: false } }],
    ['x unified spikecolor', one, { hovermode: 'x unified', xaxis: { spikecolor: 'red' }, yaxis: { spikethickness: 4 } }],
    ['x spikesnap only', one, { hovermode: 'x', xaxis: { spikesnap: 'cursor' } }],
    ['hoverdistance -1', one, { hoverdistance: -1 }],
    ['hoverdistance 0', one, { hoverdistance: 0 }],
    ['hoverdistance 3.5', one, { hoverdistance: 3.5 }],
    ['hoverdistance -5', one, { hoverdistance: -5 }],
    ['hoverdistance with false', one, { hovermode: false, hoverdistance: 5 }],
    ['spikedistance 7', one, { spikedistance: 7 }],
    ['hoversort not unified', one, { hovermode: 'x', hoversort: 'value ascending' }],
    ['hoversort unified', one, { hovermode: 'y unified', hoversort: 'value ascending' }],
    ['hoversort bad', one, { hovermode: 'x unified', hoversort: 'nope' }],
    ['axis color', one, { hovermode: 'x unified', xaxis: { color: '#0a0' } }],
  ];
  const out = {};
  for (const [name, data, layout] of cases) {
    out[name] = await page.evaluate(async ([d, l]) => {
      const g = document.getElementById('gd');
      await Plotly.newPlot(g, d, { width: 700, height: 450, ...l });
      const fl = g._fullLayout;
      const spike = (a) => ({ showspikes: a.showspikes, spikemode: a.spikemode, spikesnap: a.spikesnap, spikecolor: a.spikecolor, spikethickness: a.spikethickness, spikedash: a.spikedash, color: a.color });
      return {
        layout: l,
        hovermode: fl.hovermode, hoverdistance: fl.hoverdistance, spikedistance: fl.spikedistance, hoversort: fl.hoversort,
        hoverlabel: JSON.parse(JSON.stringify(fl.hoverlabel)), legend: fl.legend ? { bgcolor: fl.legend.bgcolor, bordercolor: fl.legend.bordercolor, font: fl.legend.font } : null,
        xaxis: spike(fl.xaxis), yaxis: spike(fl.yaxis), hasLegend: !!fl.legend, showlegend: fl.showlegend,
        traceHoverlabel: g._fullData.map((t) => JSON.parse(JSON.stringify(t.hoverlabel))),
      };
    }, [data, layout]);
  }
  writeFileSync(join(OUT, 'defaults.json'), JSON.stringify(out, null, 1));
  console.log('defaults', Object.keys(out).length, 'cases');
}

await browser.close();

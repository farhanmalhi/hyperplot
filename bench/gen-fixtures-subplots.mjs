// Reference fixtures for packages/hyperplot/src/layout/subplots.ts, taken from
// real plotly.js 4.3.1 (gd._fullLayout after Plotly.newPlot). Each fixture
// holds the figure (data + layout, copied before plotting) and what Plotly
// computed: the subplot lists, every axis' defaults, positions, ranges, line
// positions and shifts, match / constraint groups, the grid, every trace's
// _extremes (fed back to our autorange in the unit tests) and the axis-line
// paths Plotly drew for each subplot.
//
//   node bench/gen-fixtures-subplots.mjs
//
// Writes packages/hyperplot/test/fixtures/subplots/<name>.json. No dev server needed.
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(root, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');
const OUT = join(root, 'packages/hyperplot/test/fixtures/subplots');

const pts = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const xs = (n, a = 0, step = 1) => pts(n, (i) => a + i * step);

/** @type {{ name: string, description: string, data: object[], layout: object, config?: object }[]} */
const FIGURES = [
  {
    name: 'grid-2x2-manual-domains',
    description: '2x2 independent subplots from explicit domains and anchors (make_subplots style)',
    data: [
      { x: xs(5), y: [1, 3, 2, 5, 4] },
      { x: xs(5, 10), y: [10, 30, 20, 50, 40], xaxis: 'x2', yaxis: 'y2' },
      { x: xs(5, -5), y: [0.1, 0.3, 0.2, 0.5, 0.4], xaxis: 'x3', yaxis: 'y3' },
      { x: xs(5, 100, 10), y: [-1, -3, -2, -5, -4], xaxis: 'x4', yaxis: 'y4' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45] },
      yaxis: { domain: [0.575, 1] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2' },
      yaxis2: { domain: [0.575, 1], anchor: 'x2' },
      xaxis3: { domain: [0, 0.45], anchor: 'y3' },
      yaxis3: { domain: [0, 0.425], anchor: 'x3' },
      xaxis4: { domain: [0.55, 1], anchor: 'y4' },
      yaxis4: { domain: [0, 0.425], anchor: 'x4' },
    },
  },
  {
    name: 'matches-shared-x',
    description: 'two stacked subplots, xaxis2 matches x: one autorange over both rows',
    data: [
      { x: xs(6), y: [1, 4, 2, 6, 3, 5] },
      { x: xs(6, 3, 2), y: [5, 1, 4, 2, 6, 3], xaxis: 'x2', yaxis: 'y2', mode: 'lines' },
    ],
    layout: {
      showlegend: false,
      yaxis: { domain: [0.55, 1] },
      xaxis2: { matches: 'x', anchor: 'y2' },
      yaxis2: { domain: [0, 0.45], anchor: 'x2' },
    },
  },
  {
    name: 'shared-y-columns',
    description: 'two columns sharing one y axis (subplots xy and x2y)',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4, 10), y: [8, 6, 7, 5], xaxis: 'x2', mode: 'markers', marker: { size: 12 } },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1] },
    },
  },
  {
    name: 'grid-coupled',
    description: 'layout.grid 2x2 coupled: one x per column, one y per row',
    data: [
      { x: [1, 2, 3], y: [2, 1, 3] },
      { x: [1, 2, 3], y: [20, 10, 30], xaxis: 'x2' },
      { x: [10, 20, 30], y: [2, 1, 3], yaxis: 'y2' },
      { x: [10, 20, 30], y: [20, 10, 30], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: { showlegend: false, grid: { rows: 2, columns: 2, pattern: 'coupled' } },
  },
  {
    name: 'grid-independent-bottom-to-top',
    description: 'layout.grid 2x3 independent, roworder bottom to top',
    data: pts(6, (i) => ({
      x: [0, 1, 2],
      y: [i, i + 2, i + 1],
      ...(i ? { xaxis: `x${i + 1}`, yaxis: `y${i + 1}` } : {}),
    })),
    layout: { showlegend: false, grid: { rows: 2, columns: 3, pattern: 'independent', roworder: 'bottom to top' } },
  },
  {
    name: 'grid-subplots-array-edges',
    description: 'layout.grid with a subplots array, gaps, a domain and axes at the grid edges (free anchors)',
    data: [
      { x: [1, 2, 3], y: [3, 1, 2] },
      { x: [4, 5, 6], y: [3, 1, 2], xaxis: 'x2' },
      { x: [1, 2, 3], y: [30, 10, 20], yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      grid: {
        subplots: [['xy', 'x2y'], ['xy2', '']],
        xgap: 0.15,
        ygap: 0.25,
        xside: 'bottom',
        yside: 'left',
        domain: { x: [0.05, 0.95], y: [0, 0.9] },
      },
    },
  },
  {
    name: 'grid-xaxes-yaxes-top-right',
    description: 'layout.grid from xaxes/yaxes lists with xside "top plot" and yside "right plot"',
    data: [
      { x: [1, 2, 3], y: [1, 2, 3], yaxis: 'y2' },
      { x: [1, 2, 3], y: [3, 2, 1], xaxis: 'x2', yaxis: 'y2' },
      { x: [1, 2, 3], y: [2, 2, 3], xaxis: 'x2' },
    ],
    layout: { showlegend: false, grid: { xaxes: ['x', 'x2'], yaxes: ['y2', 'y'], xside: 'top plot', yside: 'right plot' } },
  },
  {
    name: 'inset-domain',
    description: 'an inset subplot placed through domains inside the main one',
    data: [
      { x: xs(20), y: pts(20, (i) => Math.sin(i / 3) * 10) },
      { x: xs(5, 2), y: [3, 1, 4, 1, 5], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      xaxis2: { domain: [0.6, 0.95], anchor: 'y2' },
      yaxis2: { domain: [0.6, 0.95], anchor: 'x2' },
    },
  },
  {
    name: 'dual-y-overlaying',
    description: 'second y axis overlaying y on the right, with lines, ticks and a mirrored x',
    data: [
      { x: xs(8), y: pts(8, (i) => i * i) },
      { x: xs(8), y: pts(8, (i) => 100 - i * 7), yaxis: 'y2', mode: 'markers' },
    ],
    layout: {
      showlegend: false,
      xaxis: { showline: true, mirror: true, ticks: 'outside' },
      yaxis: { showline: true, ticks: 'inside' },
      yaxis2: { overlaying: 'y', side: 'right', showline: true, linewidth: 2, ticks: 'outside' },
    },
  },
  {
    name: 'multi-y-free-position',
    description: 'four y axes: overlaying, anchor free with position on both sides, x domain narrowed',
    data: [
      { x: xs(5), y: [1, 2, 3, 2, 1] },
      { x: xs(5), y: [10, 30, 20, 40, 50], yaxis: 'y2' },
      { x: xs(5), y: [400, 300, 200, 300, 100], yaxis: 'y3' },
      { x: xs(5), y: [7, 7.5, 8, 7.2, 7.9], yaxis: 'y4' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0.2, 0.8] },
      yaxis: { showline: true },
      yaxis2: { overlaying: 'y', side: 'right', showline: true },
      yaxis3: { overlaying: 'y', anchor: 'free', position: 0.1, showline: true, linewidth: 3 },
      yaxis4: { overlaying: 'y', anchor: 'free', side: 'right', position: 0.92, showline: true, ticks: 'outside' },
    },
  },
  {
    name: 'autoshift-right',
    description: 'free y axes with autoshift / shift on the right (shift depends on measured axis depth)',
    data: [
      { x: xs(5), y: [1, 2, 3, 2, 1] },
      { x: xs(5), y: [10, 30, 20, 40, 50], yaxis: 'y2' },
      { x: xs(5), y: [400, 300, 200, 300, 100], yaxis: 'y3' },
      { x: xs(5), y: [7000, 7500, 8000, 7200, 7900], yaxis: 'y4' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.7] },
      yaxis2: { overlaying: 'y', side: 'right', anchor: 'x' },
      yaxis3: { overlaying: 'y', side: 'right', anchor: 'free', autoshift: true, showline: true },
      yaxis4: { overlaying: 'y', side: 'right', anchor: 'free', autoshift: true, shift: 10, showline: true, ticks: 'inside' },
    },
  },
  {
    name: 'scaleanchor-range',
    description: 'yaxis scaleanchor x (1:1), constrain range: the wider range grows',
    data: [{ x: [0, 10], y: [0, 2], mode: 'markers' }],
    layout: { showlegend: false, yaxis: { scaleanchor: 'x' } },
  },
  {
    name: 'scaleanchor-domain-left',
    description: 'yaxis scaleanchor x with xaxis constrain domain toward the left',
    data: [{ x: [0, 4], y: [0, 4] }],
    layout: { showlegend: false, yaxis: { scaleanchor: 'x' }, xaxis: { constrain: 'domain', constraintoward: 'left' } },
  },
  {
    name: 'scaleanchor-domain-ratio-y',
    description: 'xaxis scaleanchor y with scaleratio 2, yaxis constrain domain toward the top, fixed ranges',
    data: [{ x: [0, 1, 2], y: [0, 5, 10] }],
    layout: {
      showlegend: false,
      xaxis: { scaleanchor: 'y', scaleratio: 2, range: [0, 2] },
      yaxis: { constrain: 'domain', constraintoward: 'top', range: [0, 10] },
    },
  },
  {
    name: 'scaleanchor-chain-subplots',
    description: 'chained constraints across subplots: x2 scaleanchor x, y scaleanchor x, y2 matches y',
    data: [
      { x: [0, 5], y: [0, 1] },
      { x: [0, 2], y: [0, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2', scaleanchor: 'x' },
      yaxis: { scaleanchor: 'x', scaleratio: 0.5 },
      yaxis2: { anchor: 'x2', matches: 'y' },
    },
  },
  {
    name: 'scaleanchor-domain-autorange',
    description: 'constrain domain on autoranged axes with marker padding (domain shrink re-pads the range)',
    data: [{ x: [0, 1, 2, 3], y: [0, 1, 0.5, 2], mode: 'markers', marker: { size: 20 } }],
    layout: { showlegend: false, yaxis: { scaleanchor: 'x', constrain: 'domain' }, xaxis: { constrain: 'domain' } },
  },
  {
    name: 'mixed-axis-types',
    description: 'date x, log y2 (overlaying), category x3 in a second row',
    data: [
      { x: ['2024-01-01', '2024-02-15', '2024-04-01', '2024-06-30'], y: [3, 1, 4, 1] },
      { x: ['2024-01-01', '2024-02-15', '2024-04-01', '2024-06-30'], y: [1, 10, 1000, 100000], yaxis: 'y2', mode: 'markers' },
      { x: ['b', 'a', 'c', 'a', 'd'], y: [1, 2, 3, 4, 5], xaxis: 'x3', yaxis: 'y3', mode: 'markers' },
    ],
    layout: {
      showlegend: false,
      yaxis: { domain: [0.55, 1] },
      yaxis2: { type: 'log', overlaying: 'y', side: 'right' },
      xaxis3: { anchor: 'y3' },
      yaxis3: { domain: [0, 0.4], anchor: 'x3' },
    },
  },
  {
    name: 'matches-autorange-several-traces',
    description: '2x2 grid, all x axes match x and y2 matches y; several traces with markers on each',
    data: [
      { x: [0, 1, 2], y: [0, 1, 2], mode: 'markers', marker: { size: 10 } },
      { x: [1, 3], y: [5, 4] },
      { x: [-2, 0, 2], y: [3, 1, 2], xaxis: 'x2', yaxis: 'y2', mode: 'markers', marker: { size: 4 } },
      { x: [0, 8], y: [10, 0], xaxis: 'x2', yaxis: 'y2', mode: 'lines' },
      { x: [2, 4], y: [100, 300], xaxis: 'x3', yaxis: 'y3' },
      { x: [3, 6], y: [-5, 5], xaxis: 'x4', yaxis: 'y4', mode: 'markers', marker: { size: 16 } },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 2, columns: 2, pattern: 'independent' },
      xaxis2: { matches: 'x' },
      xaxis3: { matches: 'x' },
      xaxis4: { matches: 'x' },
      yaxis2: { matches: 'y' },
    },
  },
  {
    name: 'matches-explicit-range',
    description: 'xaxis2 matches x and sets the range: the range and autorange false propagate to x',
    data: [
      { x: [0, 10], y: [0, 1] },
      { x: [0, 3], y: [1, 0], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2', matches: 'x', range: [2, 4] },
      yaxis2: { anchor: 'x2', matches: 'y' },
    },
  },
  {
    name: 'axes-without-traces',
    description: 'layout-only axes are ignored, an invisible trace still makes its subplot, matches to a missing axis',
    data: [
      { x: [1, 2, 3], y: [1, 3, 2] },
      { x: [1, 2, 3], y: [10, 30, 20], xaxis: 'x3', yaxis: 'y3', visible: false },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45], matches: 'x5' },
      xaxis2: { domain: [0.2, 0.3], title: { text: 'unused' } },
      yaxis2: { overlaying: 'y', side: 'right' },
      xaxis3: { domain: [0.55, 1], anchor: 'y3' },
      yaxis3: { anchor: 'x3', rangemode: 'tozero' },
    },
  },
  {
    name: 'empty-data-layout-axes',
    description: 'no traces: one subplot from the lowest-numbered layout axes (x2y3)',
    data: [],
    layout: { xaxis2: { domain: [0.1, 0.9] }, yaxis3: { domain: [0.2, 0.8], rangemode: 'tozero' }, xaxis4: {} },
  },
  {
    name: 'reversed-tozero-overlay',
    description: 'autorange reversed on y, rangemode tozero on the overlaying y2, nonnegative x2 on top',
    data: [
      { x: [2, 4, 6], y: [5, 7, 6] },
      { x: [2, 4, 6], y: [3, 4, 3.5], yaxis: 'y2' },
      { x: [-3, -1, 5], y: [5, 6, 7], xaxis: 'x2', mode: 'lines' },
    ],
    layout: {
      showlegend: false,
      yaxis: { autorange: 'reversed' },
      yaxis2: { overlaying: 'y', side: 'right', rangemode: 'tozero' },
      xaxis2: { overlaying: 'x', side: 'top', rangemode: 'nonnegative' },
    },
  },
  {
    name: 'mirror-all-shared',
    description: 'shared x across two rows with mirror allticks / all and margin.pad',
    data: [
      { x: xs(5), y: [1, 2, 1, 2, 1] },
      { x: xs(5), y: [5, 3, 4, 2, 1], yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      margin: { pad: 5 },
      xaxis: { showline: true, mirror: 'allticks', ticks: 'outside', linewidth: 2 },
      yaxis: { domain: [0, 0.45], showline: true, mirror: 'all' },
      yaxis2: { domain: [0.55, 1], showline: true, mirror: 'ticks', ticks: 'outside', linecolor: 'red' },
    },
  },
  {
    name: 'free-x-axes',
    description: 'free x axes: x2 overlaying x on top at a position, x3 at the bottom with an odd line width',
    data: [
      { x: xs(5), y: [1, 2, 3, 4, 5] },
      { x: xs(5, 100, 50), y: [1, 2, 3, 4, 5], xaxis: 'x2' },
      { x: xs(5, -1, 0.5), y: [1, 2, 3, 4, 5], xaxis: 'x3' },
    ],
    layout: {
      showlegend: false,
      yaxis: { domain: [0.2, 0.85], showline: true, linewidth: 1.6 },
      xaxis: { showline: true },
      xaxis2: { overlaying: 'x', anchor: 'free', side: 'top', position: 0.95, showline: true, linewidth: 2 },
      xaxis3: { overlaying: 'x', anchor: 'free', position: 0.05, showline: true, linewidth: 3, ticks: 'outside', mirror: true },
    },
  },
  {
    name: 'domainpad',
    description: 'domainpad (plotly 4.3) on x and y axes of two subplots; the overlaying axis inherits it',
    data: [
      { x: xs(5), y: [1, 3, 2, 5, 4] },
      { x: xs(5), y: [10, 30, 20, 50, 40], xaxis: 'x2', yaxis: 'y2' },
      { x: xs(5), y: [9, 7, 8, 6, 7], xaxis: 'x2', yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45], domainpad: { left: 10, right: 30 } },
      yaxis: { domainpad: { top: 20, bottom: 5 } },
      xaxis2: { domain: [0.55, 1], anchor: 'y2', domainpad: { left: 400 } },
      yaxis2: { anchor: 'x2', domainpad: { top: 40 } },
      yaxis3: { overlaying: 'y2', side: 'right', anchor: 'x2' },
    },
  },
  {
    name: 'heatmap-subplot',
    description: 'heatmap on x2y2 (outside ticks by default, tight autorange) next to a scatter',
    data: [
      { x: [1, 2, 3], y: [1, 3, 2] },
      { z: [[1, 2, 3], [3, 2, 1]], type: 'heatmap', xaxis: 'x2', yaxis: 'y2', showscale: false },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2' },
      yaxis2: { anchor: 'x2' },
    },
  },
  {
    name: 'bar-histogram-box-types',
    description: 'bar (category x, no x grid), histogram on x2y2 (linear count axis), box without x on x3y3 (names)',
    data: [
      { x: ['a', 'b', 'c'], y: [3, 1, 2], type: 'bar' },
      { x: [1, 2, 2, 3, 3, 3], type: 'histogram', xaxis: 'x2', yaxis: 'y2' },
      { y: [1, 2, 3, 4, 10], type: 'box', name: 'first', xaxis: 'x3', yaxis: 'y3' },
      { y: [2, 3, 4, 5, 6], type: 'box', name: 'second', xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: { showlegend: false, grid: { rows: 1, columns: 3, pattern: 'independent' } },
  },
  {
    name: 'hidden-and-invalid-overlays',
    description: 'yaxis2 visible false overlaying y; y3 overlaying the overlaying y2 is refused; x anchored to y2',
    data: [
      { x: [1, 2, 3], y: [1, 2, 3], yaxis: 'y2' },
      { x: [1, 2, 3], y: [4, 6, 5], xaxis: 'x2' },
      { x: [1, 2, 3], y: [9, 8, 7], yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      xaxis: { anchor: 'y2', showline: true, domain: [0, 0.6] },
      xaxis2: { domain: [0.65, 1] },
      yaxis: { showline: true },
      yaxis2: { overlaying: 'y', visible: false, showline: true },
      yaxis3: { overlaying: 'y2', side: 'right', domain: [0.5, 1] },
    },
  },
  {
    name: 'scaleanchor-same-letter',
    description: 'scale-matched x axes (x2 scaleanchor x, ratio 3) with constrain domain on x2',
    data: [
      { x: [0, 6], y: [0, 1] },
      { x: [0, 1], y: [0, 1], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.5] },
      xaxis2: { domain: [0.6, 1], anchor: 'y2', scaleanchor: 'x', scaleratio: 3, constrain: 'domain', constraintoward: 'right' },
      yaxis2: { anchor: 'x2' },
    },
  },
  {
    name: 'matches-category',
    description: 'matched category axes share one category list and range',
    data: [
      { x: ['a', 'b'], y: [1, 2] },
      { x: ['c', 'a', 'd'], y: [2, 1, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      yaxis: { domain: [0.55, 1] },
      xaxis2: { matches: 'x', anchor: 'y2' },
      yaxis2: { domain: [0, 0.45], anchor: 'x2' },
    },
  },
  {
    name: 'component-axis-refs',
    description: 'layout.images add axes: x2 alone (subplot x2y from finalizeSubplots), x3 with y3 (subplot x3y3); a legendonly trace is left out of autorange',
    data: [
      { x: [1, 2, 3], y: [1, 3, 2] },
      { x: [0, 100], y: [0, 100], visible: 'legendonly' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1] },
      xaxis3: { domain: [0.55, 1], anchor: 'y3' },
      yaxis3: { domain: [0.6, 1], anchor: 'x3' },
      images: [
        { xref: 'x2', yref: 'paper', x: 0, y: 1, sizex: 1, sizey: 1 },
        { xref: 'x3', yref: 'y3', x: 0, y: 1, sizex: 1, sizey: 1 },
      ],
    },
  },
  {
    name: 'pie-only',
    description: 'no cartesian trace and no axis references: no cartesian axes at all',
    data: [{ type: 'pie', values: [1, 2, 3] }],
    layout: { showlegend: false, xaxis: { domain: [0.2, 0.8] } },
  },
  {
    name: 'shift-without-autoshift',
    description: 'free y axis with a fixed shift and no autoshift, next to an autoshifted one on the left',
    data: [
      { x: xs(5), y: [1, 2, 3, 2, 1] },
      { x: xs(5), y: [10, 30, 20, 40, 50], yaxis: 'y2' },
      { x: xs(5), y: [5, 4, 3, 2, 1], yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0.25, 0.85] },
      yaxis2: { overlaying: 'y', anchor: 'free', side: 'right', position: 0.9, shift: 20, showline: true },
      yaxis3: { overlaying: 'y', anchor: 'free', side: 'left', autoshift: true, showline: true, linewidth: 2 },
    },
  },
  {
    name: 'funnel-image-defaults',
    description: 'horizontal funnel (hidden x, reversed y by default) and an image (constrain domain, square pixels, reversed y)',
    data: [
      { type: 'funnel', y: ['a', 'b', 'c'], x: [30, 20, 10] },
      { type: 'image', z: [[[255, 0, 0], [0, 255, 0], [0, 0, 255]], [[0, 0, 0], [128, 128, 128], [255, 255, 255]]], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2' },
      yaxis2: { anchor: 'x2' },
    },
  },
  {
    name: 'matches-legend-push',
    description: 'matched x axes with a shown legend: the legend pushes the right margin after calc, so x2 pads convert with its calc-time length',
    data: [
      { x: [1, 2, 3, 4], y: [3, 1, 4, 2] },
      { x: [5, 6, 7, 9], y: [3, 1, 4, 2], xaxis: 'x2', yaxis: 'y2', marker: { size: 20 } },
    ],
    layout: {
      xaxis: { domain: [0, 0.45] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2', matches: 'x' },
      yaxis2: { anchor: 'x2' },
    },
  },
  {
    name: 'range-cleaning',
    description: 'range_defaults / cleanRange: invalid partial ranges autorange, a bad end filled from the good one, numeric strings, equal ends split',
    data: [
      { x: [1, 2, 3, 4], y: [3, 1, 4, 2] },
      { x: [1, 2, 3], y: [5, 6, 7], xaxis: 'x2', yaxis: 'y2' },
      { type: 'funnel', y: ['a', 'b'], x: [3, 2], xaxis: 'x3', yaxis: 'y3' },
      { x: [1, 2, 3], y: [5, 6, 7], xaxis: 'x4', yaxis: 'y4' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 1, columns: 4, pattern: 'independent' },
      xaxis: { range: [1, 5], autorange: 'min' },
      yaxis: { range: [2, 'abc'], autorange: false },
      xaxis2: { range: ['abc', 5], autorange: false },
      yaxis2: { range: ['1', '5'] },
      xaxis3: { range: [null, 4], autorange: true },
      yaxis3: { range: [null, null] },
      xaxis4: { range: [null, 5], autorange: false },
      yaxis4: { range: [7, 7], autorange: false },
    },
  },
  {
    name: 'cliponaxis-types',
    description: '_hasClipOnAxisFalse only from traces whose module coerces cliponaxis (scatter markers / text, bar text), never scattergl, heatmap, lines-only or invisible traces',
    data: [
      { type: 'scattergl', x: [1, 2], y: [1, 2], mode: 'markers', cliponaxis: false },
      { x: [1, 2], y: [1, 2], mode: 'lines', cliponaxis: false, xaxis: 'x2', yaxis: 'y2' },
      { type: 'heatmap', z: [[1, 2], [3, 4]], showscale: false, cliponaxis: false, xaxis: 'x3', yaxis: 'y3' },
      { x: [1, 2], y: [1, 2], mode: 'markers', visible: false, cliponaxis: false, xaxis: 'x4', yaxis: 'y4' },
      { x: [1, 2], y: [1, 2], mode: 'markers', cliponaxis: false, xaxis: 'x5', yaxis: 'y5' },
      { type: 'bar', x: [1, 2], y: [1, 2], cliponaxis: false, xaxis: 'x6', yaxis: 'y6' },
      { type: 'bar', x: [1, 2], y: [1, 2], textposition: 'none', cliponaxis: false, xaxis: 'x7', yaxis: 'y7' },
      { x: xs(25), y: xs(25), cliponaxis: false, xaxis: 'x8', yaxis: 'y8' },
    ],
    layout: { showlegend: false, grid: { rows: 2, columns: 4, pattern: 'independent' } },
  },
  {
    name: 'clean-trace-ids',
    description: 'cleanData: trace axis ids through cleanId (x1 -> x, x01 -> x, y02 -> y2; a y id given as x2 is dropped)',
    data: [
      { x: [1, 2], y: [1, 2], xaxis: 'x1', yaxis: 'x2' },
      { x: [1, 2], y: [3, 4], xaxis: 'x01', yaxis: 'y02' },
      { x: [1, 2], y: [3, 4], xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: { showlegend: false },
  },
  {
    name: 'clean-layout-legacy',
    description: 'cleanLayout: xaxis1 -> xaxis, overlaying / anchor y1 / x1 -> y / x, autorange tozero -> rangemode tozero, islog -> type log',
    data: [
      { x: [1, 2, 3], y: [1, 2, 3], xaxis: 'x1', yaxis: 'y1' },
      { x: [1, 2, 3], y: [5, 6, 9], yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      xaxis1: { domain: [0.1, 0.9] },
      yaxis: { islog: true },
      yaxis2: { overlaying: 'y1', side: 'right', anchor: 'x1', autorange: 'tozero' },
    },
  },
  {
    name: 'autoshift-no-overlay',
    description: 'a lone autoshift y axis (nothing to overlay): every axis without overlaying becomes a shift pusher',
    data: [{ x: [1, 2, 3, 4], y: [3, 1, 4, 2] }],
    layout: { showlegend: false, yaxis: { anchor: 'free', autoshift: true, showline: true } },
  },
  {
    name: 'trace-input-quirks',
    description: 'x0 ignored on a trace with an empty x array (autotype skips it); box precomputed stats orientation from the data dimensions (x only: v, y only: h, neither + y0: h)',
    data: [
      { x: [], y: [], x0: 'a' },
      { x: ['2020-01-01', '2020-01-03'], y: [1, 2] },
      { type: 'box', x: ['a', 'b'], q1: [1, 2], median: [2, 3], q3: [3, 4], xaxis: 'x2', yaxis: 'y2' },
      { type: 'box', y: ['c', 'd'], q1: [1, 2], median: [2, 3], q3: [3, 4], xaxis: 'x3', yaxis: 'y3' },
      { type: 'box', q1: [1], median: [2], q3: [3], y0: 'q', xaxis: 'x4', yaxis: 'y4' },
    ],
    layout: { showlegend: false, grid: { rows: 1, columns: 4, pattern: 'independent' } },
  },
  {
    name: 'constrain-domain-extreme',
    description: 'scaleanchor with constrain domain at extreme magnitudes: the domain collapses, cleanRange splits the zero-span range and _m is 0 (not NaN)',
    data: [
      { x: ['1900-01-01', '2100-12-31'], y: [1e-10, 3e-10] },
      { x: [-1e-12, 1e-12], y: [1e12, 1e12 + 1], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: { showlegend: false, grid: { rows: 2, columns: 1, pattern: 'independent' }, yaxis2: { scaleanchor: 'x2', constrain: 'domain' } },
  },
  // fix round 2
  {
    name: 'matches-rangemode-uncoerced',
    description: 'rangemode on a match-group axis that never coerced it (autorange false) is not propagated: x2 (range + tozero) and y (range + tozero) leave the group normal',
    data: [
      { x: [5, 6, 7, 8], y: [3, 4, 5, 6] },
      { x: [6, 7], y: [2, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 2, columns: 1, pattern: 'independent' },
      xaxis: { autorange: true },
      xaxis2: { matches: 'x', range: [2, 10], rangemode: 'tozero' },
      yaxis: { range: [0, 10], rangemode: 'tozero' },
      yaxis2: { matches: 'y', autorange: true },
    },
  },
  {
    name: 'matches-rangemode-nonbase',
    description: 'a fixed base axis has no rangemode (its nonnegative is never coerced); the autoranged matching axis brings autorange and tozero to the group; an invalid rangemode is normal',
    data: [
      { x: [5, 6, 7, 8], y: [3, 4, 5, 6] },
      { x: [6, 7], y: [2, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 2, columns: 1, pattern: 'independent' },
      xaxis: { range: [0, 10], rangemode: 'nonnegative' },
      xaxis2: { matches: 'x', autorange: true, rangemode: 'tozero' },
      yaxis: { rangemode: 'bogus' },
    },
  },
  {
    name: 'missing-matched-alias',
    description: "matches 'x1' names a 'missing' axis that aliases xaxis: Plotly rebuilds xaxis with its traces (a bar: no grid on x) and the group autoranges over both traces",
    data: [
      { type: 'bar', x: [1, 2], y: [1, 2] },
      { x: [3, 4], y: [3, 4], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: { showlegend: false, grid: { rows: 2, columns: 1, pattern: 'independent' }, xaxis2: { matches: 'x1' } },
  },
  {
    name: 'line-grid-coerce2',
    description: 'coerce2 defaults: invalid gridcolor / widths still turn grids and zero lines on (bar position axes), ticklen 0 gives no ticks (no mirror), invalid linecolor shows the line, numeric-string widths',
    data: [
      { type: 'bar', x: [1, 2, 3], y: [2, 1, 3] },
      { type: 'bar', x: [1, 2, 3], y: [2, 1, 3], xaxis: 'x2', yaxis: 'y2' },
      { type: 'bar', x: [1, 2, 3], y: [2, 1, 3], xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 1, columns: 3, pattern: 'independent' },
      xaxis: { gridcolor: 'notacolor', ticklen: 0, mirror: true },
      yaxis: { linecolor: 'notacolor' },
      xaxis2: { gridwidth: -1, zerolinewidth: -2 },
      yaxis2: { showline: true, linewidth: '2', ticklen: '3', mirror: true },
      xaxis3: { griddash: 5, gridwidth: 0, zerolinewidth: 0 },
      yaxis3: { tickwidth: '0', tickcolor: 'bogus', ticks: 'sideways', gridwidth: '2' },
    },
  },
  {
    name: 'orientation-empty-arrays',
    description: 'histogram x [] / y [1,2,3] is vertical (the coerced [] counts); a bar with an empty y has no orientation (invisible before coercing it): both put noGrid on x',
    data: [
      { type: 'histogram', x: [], y: [1, 2, 3] },
      { type: 'bar', x: [1, 2], y: [], xaxis: 'x2', yaxis: 'y2' },
      { x: [1, 2], y: [1, 2], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: { showlegend: false, grid: { rows: 1, columns: 2, pattern: 'independent' } },
  },
  {
    name: 'autotype-skipped-inputs',
    description: 'autotype skips arrays the trace module never coerced: heatmap x without z, heatmap x / y with an empty z, x0 / y0 of a scatter without arrays; a heatmap x0 with a 2-D z counts (date)',
    data: [
      { type: 'heatmap', x: ['a', 'b'], showscale: false },
      { x: [1, 2], y: [1, 2] },
      { x0: 'a', y0: 'b', xaxis: 'x2', yaxis: 'y2' },
      { type: 'heatmap', z: [], x: ['a', 'b'], y: ['c', 'd'], xaxis: 'x3', yaxis: 'y3', showscale: false },
      { type: 'heatmap', z: [[1, 2], [3, 4]], x0: '2020-01-01', dx: 86400000, y0: 5, xaxis: 'x4', yaxis: 'y4', showscale: false },
    ],
    layout: { showlegend: false, grid: { rows: 1, columns: 4, pattern: 'independent' } },
  },
  {
    name: 'date-range-numbers',
    description: 'fixed date ranges go through cleanDate: numbers are epoch ms in local time (2015 is not the year), ms strings fall back to the default range; autoranged axes ignore them (timezone-sensitive: compared only in the recorded timezone)',
    data: [
      { x: ['2014-01-01', '2021-01-10'], y: [1, 2] },
      { x: ['2014-01-01', '2021-01-10'], y: [1, 2], xaxis: 'x2', yaxis: 'y2' },
      { x: ['2014-01-01', '2021-01-10'], y: [1, 2], xaxis: 'x3', yaxis: 'y3' },
      { x: ['2014-01-01', '2021-01-10'], y: [1, 2], xaxis: 'x4', yaxis: 'y4' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 2, columns: 2, pattern: 'independent' },
      xaxis: { range: [2015, 2020] },
      xaxis2: { range: ['1420070400000', '1577836800000'] },
      xaxis3: { range: [2015, 2020], autorange: true },
      xaxis4: { range: [1420070400000, 1577836800000] },
    },
  },
  {
    name: 'matches-chain-missing-type',
    description: "a chain of matches through missing axes records the matching axis' INPUT type: xaxis5 (matched only by the missing xaxis3) is linear, not the date type xaxis3 would inherit from xaxis2",
    data: [
      { x: ['2020-03-05', '2021-06-01'], y: [1, 2], xaxis: 'x2' },
      { x: [10, 20], y: [1, 2] },
    ],
    layout: { showlegend: false, xaxis2: { matches: 'x3' }, xaxis3: { matches: 'x5' } },
  },
  {
    name: 'matches-missing-explicit-types',
    description: "a missing axis takes the explicit type of the axis matching it ('log'), but '-' (and a chain hop) stays linear",
    data: [
      { x: [1, 10, 100], y: [1, 2, 3] },
      { x: [1, 10, 100], y: [1, 2, 3], xaxis: 'x2', yaxis: 'y2' },
      { x: [1, 10, 100], y: [1, 2, 3], xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 1, columns: 3, pattern: 'independent' },
      xaxis: { type: 'log', matches: 'x4' },
      xaxis2: { type: '-', matches: 'x5' },
      xaxis3: { matches: 'x6' },
    },
  },
  {
    name: 'date-autorange-no-extremes',
    description: 'a date axis that autoranges with no visible extremes: Plotly keeps the numeric ms range, _cleanRange rejects it and resets to 2000-2001 (linear / log keep theirs)',
    data: [
      { x: [1, 2], y: [3, 4] },
      { x: [1, 2], y: [3, 4], xaxis: 'x2', visible: 'legendonly' },
      { x: [1, 2], y: [3, 4], xaxis: 'x3', visible: 'legendonly' },
    ],
    layout: {
      showlegend: false,
      xaxis2: { type: 'date', range: ['2020-01-01', '2021-01-01'], autorange: true },
      xaxis3: { type: 'linear', range: [5, 9], autorange: true },
    },
  },
  {
    name: 'rangemode-tozero-zero-height',
    description: 'a zero-height domain cannot autorange: the range resets to the default, and rangemode tozero / nonnegative still sets its start to 0',
    data: [{ x: [1, 2], y: [3, 4] }],
    layout: { showlegend: false, grid: { rows: 2, columns: 1, ygap: 1 }, yaxis: { rangemode: 'tozero' } },
  },
  {
    name: 'date-autorange-subsecond',
    description: 'autoranged date ranges are date strings (0.1 ms resolution) before the axis is scaled',
    data: [{ x: [1, 2], y: [3, 4] }],
    layout: { showlegend: false, xaxis: { type: 'date' } },
  },
  {
    name: 'matches-category-seeds',
    description: "matched category axes share one list seeded (in axis order) with every group axis' categoryarray before the data adds names",
    data: [
      { x: ['a', 'b'], y: [1, 2] },
      { x: ['b', 'c', 'd'], y: [1, 2, 3], xaxis: 'x2', yaxis: 'y2' },
      { x: ['e'], y: [1], xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 3, columns: 1, pattern: 'independent' },
      xaxis: { categoryorder: 'array', categoryarray: ['d', 'c'] },
      xaxis2: { matches: 'x', categoryorder: 'array', categoryarray: ['zz'] },
      xaxis3: { matches: 'x2' },
    },
  },
  {
    name: 'matches-category-sorted',
    description: "matched category axes with 'category ascending' / 'descending': each axis' _initialCategories are the sorted names of its own traces, concatenated in axis order",
    data: [
      { x: ['b', 'a'], y: [1, 2] },
      { x: ['d', 'c'], y: [1, 2], xaxis: 'x2', yaxis: 'y2' },
      { x: ['f', 'e', 'g'], y: [1, 2, 3], xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 3, columns: 1, pattern: 'independent' },
      xaxis: { categoryorder: 'category ascending' },
      xaxis2: { matches: 'x' },
      xaxis3: { matches: 'x', categoryorder: 'category descending' },
    },
  },
  {
    name: 'redraw-domain-noneorall-free',
    redraw: true,
    description: "yaxis2 with anchor 'free' and autoshift redraws: the invalid domain [0.8, 0.2] is rewritten by noneOrAll and the second pass ends at [0, 0.2]",
    data: [{ x: [1, 2], y: [1, 2] }, { x: [1, 2], y: [1, 2], yaxis: 'y2' }],
    layout: { showlegend: false, grid: { rows: 2, columns: 1, ygap: 0 }, yaxis2: { domain: [0.8, 0.2], anchor: 'free', position: 0.1, autoshift: true } },
  },
  {
    name: 'redraw-input-writeback',
    redraw: true,
    description: "an axis with shift redraws (automargin): the second pass sees the first pass' autorange write-back (axIn.range / autorange), so the match group's rangemode tozero reaches the autoranged axis",
    data: [
      { type: 'bar', x: [1, 2, 3, 4], y: [-2, -3, 15, -1], yaxis: 'y2' },
      { x: [1, 2, 3, 4], y: [1, 2, 3, 4] },
      { type: 'histogram', x: [1, 2, 2, 3, 3, 3], xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      yaxis2: { matches: 'y', range: [-1, 1], rangemode: 'tozero' },
      yaxis: { autorange: true },
      yaxis3: { position: 0.1, shift: -5 },
    },
  },
  // S0
  {
    name: 'partial-range',
    description: 'range with one null end (and autorange not explicitly true): Plotly turns it into autorange min / max; hyperplot flags it',
    data: [
      { x: [1, 2, 3, 4], y: [3, 1, 4, 2] },
      { x: [1, 2, 3], y: [5, 6, 7], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 1, columns: 2, pattern: 'independent' },
      xaxis: { range: [null, 6] },
      yaxis: { range: [0, null] },
      xaxis2: { range: [0, null], autorange: true },
      yaxis2: { range: [null, 9], autorange: 'reversed' },
    },
  },
  {
    name: 'clean-ids',
    description: 'cleanLayout / cleanData ids together: xaxis1, anchor / overlaying x1 / y01, trace ids x01 / y1 / y02',
    data: [
      { x: [1, 2, 3], y: [1, 2, 3], xaxis: 'x01', yaxis: 'y1' },
      { x: [1, 2, 3], y: [3, 2, 1], xaxis: 'x1', yaxis: 'y02' },
    ],
    layout: {
      showlegend: false,
      xaxis1: { domain: [0, 0.8] },
      yaxis2: { overlaying: 'y01', anchor: 'x1', side: 'right' },
    },
  },
  {
    name: 'invalid-overlay-sync',
    description: "an overlaying that names an axis that does not exist (or itself) is dropped from the axis but Plotly's tickmode default still resolves to sync, against the axis itself; a category axis defaults to auto",
    data: [
      { x: [1, 2, 3], y: [1, 2, 3] },
      { x: [1, 2, 3], y: [3, 2, 1], yaxis: 'y2' },
      { x: ['a', 'b', 'c'], y: [3, 2, 1], xaxis: 'x3', yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      yaxis2: { overlaying: 'y9', side: 'right' },
      xaxis3: { overlaying: 'x', type: 'category' },
      yaxis3: { overlaying: 'y3', side: 'right' },
    },
  },
  {
    name: 'dual-y-tickmode-auto',
    description: 'tickmode defaults: dtick -> linear, tickvals -> array, tickmode array without tickvals -> auto, an explicit tickmode wins, overlaying + dtick stays linear, overlaying alone is sync',
    data: [
      { x: [1, 2, 3], y: [1, 2, 3] },
      { x: [1, 2, 3], y: [3, 2, 1], yaxis: 'y2' },
      { x: [1, 2, 3], y: [3, 2, 1], yaxis: 'y3' },
      { x: [1, 2, 3], y: [3, 2, 1], yaxis: 'y4' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.8], tickmode: 'array' },
      yaxis: { dtick: 1 },
      yaxis2: { overlaying: 'y', side: 'right', dtick: 0.5 },
      yaxis3: { overlaying: 'y', side: 'right', position: 0.9, anchor: 'free', tickvals: [1, 2, 3], tickmode: 'auto' },
      yaxis4: { overlaying: 'y', side: 'left', anchor: 'free', position: 0.05, tickmode: 'bogus' },
    },
  },
  {
    name: 'zero-span-constrained',
    description: 'a zero-span range and a constrained domain: _m / _b stay finite (cleanRange splits the equal ends, setScale clamps)',
    data: [
      { x: [5, 5], y: [3, 3] },
      { x: [1, 1], y: [2, 2], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 1, columns: 2, pattern: 'independent' },
      yaxis: { scaleanchor: 'x', constrain: 'domain' },
      xaxis2: { range: [2, 2], autorange: false },
      yaxis2: { range: [4, 4], autorange: false, scaleanchor: 'x2', constrain: 'domain' },
    },
  },
];

const AXIS_KEYS = [
  '_id', '_name', '_attr', 'type', 'visible', 'domain', 'domainpad', '_offset', '_length', '_m', '_b', '_padStart', '_padEnd',
  'range', 'autorange', 'rangemode', 'side', 'anchor', 'overlaying', 'position', 'shift', 'autoshift', 'automargin', 'layer',
  'mirror', 'showline', 'tickmode', 'ticks', 'ticklen', 'tickwidth', 'showgrid', 'gridwidth', 'zeroline', 'zerolinewidth', 'linewidth', 'linecolor', '_lw', 'matches', 'scaleanchor', 'scaleratio',
  'constrain', 'constraintoward', 'fixedrange', 'categoryorder', 'categoryarray', '_categories', '_mainLinePosition',
  '_mainMirrorPosition', '_linepositions', '_mainSubplot', '_counterAxes', '_subplotsWith', '_traceIndices', '_counterDomainMin',
  '_counterDomainMax', '_inputDomain', '_inputRange', '_shift', '_fullDepth', '_depth', '_shiftPusher', 'uirevision',
];

async function extract(page, fig) {
  return page.evaluate(
    async ({ fig, AXIS_KEYS }) => {
      const gd = document.getElementById('gd');
      Plotly.purge(gd);
      await Plotly.newPlot(gd, fig.data, fig.layout, fig.config || {});
      const fl = gd._fullLayout;
      const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
      const axisNames = Object.keys(fl).filter((k) => /^[xy]axis\d*$/.test(k));
      const axes = {};
      for (const name of axisNames) {
        const ax = fl[name];
        const o = {};
        for (const k of AXIS_KEYS) if (k in ax && ax[k] !== undefined) o[k] = plain(ax[k]);
        // major ticks (x position and label) for the syncTicks work: absent on hidden axes
        if (Array.isArray(ax._vals)) o._vals = ax._vals.filter((v) => v.minor !== true).map((v) => ({ x: plain(v.x), text: plain(v.text) }));
        o.rangeL = ax.range.map((v) => ax.r2l(v));
        o._mainAxis = ax._mainAxis ? ax._mainAxis._id : null;
        o._anchorAxis = ax._anchorAxis ? ax._anchorAxis._id : null;
        o._matchGroup = ax._matchGroup ? plain(ax._matchGroup) : null;
        o._constraintGroup = ax._constraintGroup ? plain(ax._constraintGroup) : null;
        axes[name] = o;
      }
      const plots = {};
      for (const id of fl._subplots.cartesian) {
        const p = fl._plots[id];
        if (!p) continue;
        const attr = (sel, a) => (sel && sel.node && sel.node() ? sel.node().getAttribute(a) : null);
        const style = (sel, s) => (sel && sel.node && sel.node() ? sel.node().style[s] : null);
        plots[id] = {
          xaxis: p.xaxis._id,
          yaxis: p.yaxis._id,
          mainplot: p.mainplot || null,
          _hasClipOnAxisFalse: !!p._hasClipOnAxisFalse,
          overlays: (p.overlays || []).map((o) => o.id),
          xlines: attr(p.xlines, 'd'),
          ylines: attr(p.ylines, 'd'),
          xlinesWidth: style(p.xlines, 'strokeWidth'),
          ylinesWidth: style(p.ylines, 'strokeWidth'),
          clip: p.clipRect ? { width: +p.clipRect.attr('width'), height: +p.clipRect.attr('height') } : null,
          translate: attr(p.plot, 'transform'),
        };
      }
      let grid = null;
      if (fl.grid) {
        grid = {};
        for (const k of ['rows', 'columns', 'pattern', 'roworder', 'xgap', 'ygap', 'domain', 'xside', 'yside', 'subplots', 'xaxes', 'yaxes', '_domains', '_axisMap', '_anchors', '_hasSubplotGrid']) {
          if (k in fl.grid && fl.grid[k] !== undefined) grid[k] = plain(fl.grid[k]);
        }
      }
      return {
        width: fl.width,
        height: fl.height,
        _size: plain(fl._size),
        margin: plain(fl.margin),
        _subplots: { cartesian: fl._subplots.cartesian.slice(), xaxis: fl._subplots.xaxis.slice(), yaxis: fl._subplots.yaxis.slice() },
        _plots: plots,
        axes,
        _axisMatchGroups: plain(fl._axisMatchGroups),
        _axisConstraintGroups: plain(fl._axisConstraintGroups),
        grid,
        traces: gd._fullData.map((t) => ({
          type: t.type,
          visible: t.visible,
          xaxis: t.xaxis,
          yaxis: t.yaxis,
          _extremes: plain(t._extremes || {}),
        })),
        layoutAfter: plain(Object.fromEntries(axisNames.map((n) => [n, gd.layout[n] ? { type: gd.layout[n].type, autorange: gd.layout[n].autorange, range: gd.layout[n].range } : null]))),
      };
    },
    { fig, AXIS_KEYS },
  );
}

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<div id="gd" style="width:700px;height:450px"></div>');
await page.addScriptTag({ path: PLOTLY });
const version = await page.evaluate(() => Plotly.version);
// date ranges given as numbers are read in the local timezone (Lib.cleanDate)
const timezone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.json')) rmSync(join(OUT, f));
for (const fig of FIGURES) {
  const input = JSON.parse(JSON.stringify({ data: fig.data, layout: fig.layout, config: fig.config || {} }));
  const plotly = await extract(page, JSON.parse(JSON.stringify(fig)));
  const out = { name: fig.name, description: fig.description, ...(fig.redraw ? { redraw: true } : {}), plotlyVersion: version, timezone, measured: { width: 700, height: 450 }, input, plotly };
  writeFileSync(join(OUT, `${fig.name}.json`), JSON.stringify(out, null, 1) + '\n');
  console.log(`${fig.name}: ${plotly._subplots.cartesian.join(' ')}`);
}
await browser.close();
console.log(`wrote ${FIGURES.length} fixtures to ${OUT}`);

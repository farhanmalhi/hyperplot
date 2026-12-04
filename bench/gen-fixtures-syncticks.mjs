// Reference fixtures for packages/hyperplot/src/layout/syncticks.ts and initial.ts,
// taken from real plotly.js 4.3.1 (gd._fullLayout after Plotly.newPlot / Plotly.react).
// Each fixture holds the figure and, per axis, what Plotly computed for ticks
// (tickmode, the tick parameters, the full `_vals` array with x / text / minor /
// noTick, `_m` / `_b`, range) and the initial-state fields (`_rangeInitial0/1`,
// `_autorangeInitial`, `_showSpikeInitial`, fullLayout `_cartesianSpikesEnabled`),
// plus the same initial fields after an optional Plotly.react (relink check).
//
//   node bench/gen-fixtures-syncticks.mjs
//
// Writes packages/hyperplot/test/fixtures/syncticks/<name>.json. No dev server needed.
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(root, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');
const OUT = join(root, 'packages/hyperplot/test/fixtures/syncticks');

const xs = (n, a = 0, step = 1) => Array.from({ length: n }, (_, i) => a + i * step);
const D = (s) => s; // readability for date strings

/** @type {{ name: string, description: string, data: object[], layout: object, config?: object, reactLayout?: object }[]} */
const FIGURES = [
  {
    name: 'dual-y-default',
    description: 'yaxis2 overlaying y on the right: tickmode defaults to sync, y2 ticks sit where y ticks are',
    data: [
      { x: xs(6), y: [1, 4, 2, 6, 3, 5] },
      { x: xs(6), y: [100, 4000, 250, 100, 3000, 5000], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis2: { overlaying: 'y', side: 'right' } },
  },
  {
    name: 'dual-y-fixed-ranges',
    description: 'fixed ranges (also the initial-range record): y [0, 5], y2 [-3.3, 17.7]',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [5, 6, 7, 8], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis: { range: [0, 5] }, yaxis2: { overlaying: 'y', side: 'right', range: [-3.3, 17.7] } },
    reactLayout: { showlegend: false, yaxis: { range: [1, 2] }, yaxis2: { overlaying: 'y', side: 'right', range: [0, 1] } },
  },
  {
    name: 'dual-y-reversed',
    description: 'the base axis is reversed and the follower is not: positions mirror',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [10, 30, 20, 40], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis: { autorange: 'reversed' }, yaxis2: { overlaying: 'y', side: 'right' } },
  },
  {
    name: 'dual-x-top',
    description: 'xaxis2 overlaying x on top, narrower range',
    data: [
      { x: xs(5), y: [1, 2, 3, 2, 1] },
      { x: [0.001, 0.002, 0.003], y: [1, 2, 3], xaxis: 'x2' },
    ],
    layout: { showlegend: false, xaxis2: { overlaying: 'x', side: 'top' } },
  },
  {
    name: 'three-y',
    description: 'y2 and y3 both overlay y (free position); both sync to y',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [10, 20, 30, 40], yaxis: 'y2' },
      { x: xs(4), y: [0.1, 0.5, 0.2, 0.9], yaxis: 'y3' },
    ],
    layout: {
      showlegend: false,
      xaxis: { domain: [0.1, 0.8] },
      yaxis2: { overlaying: 'y', side: 'right' },
      yaxis3: { overlaying: 'y', side: 'right', anchor: 'free', position: 0.95 },
    },
  },
  {
    name: 'exponent-first',
    description: 'follower with huge values and showexponent first / exponentformat e: first / last flags matter',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [1e6, 3e6, 2e7, 4e7], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis2: { overlaying: 'y', side: 'right', exponentformat: 'e', showexponent: 'first' } },
  },
  {
    name: 'exponent-last-si',
    description: 'follower in SI format with showexponent last',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [1e6, 3e6, 2e7, 4e7], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis2: { overlaying: 'y', side: 'right', exponentformat: 'SI', showexponent: 'last' } },
  },
  {
    name: 'base-log',
    description: 'log base axis, linear follower: positions come from the log base ticks',
    data: [
      { x: xs(4), y: [1, 10, 100, 1000] },
      { x: xs(4), y: [5, 6, 7, 8], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis: { type: 'log' }, yaxis2: { overlaying: 'y', side: 'right' } },
  },
  {
    name: 'base-date',
    description: 'date base axis, linear follower',
    data: [
      { x: [D('2024-01-01'), D('2024-02-01'), D('2024-03-01')], y: [1, 2, 3] },
      { x: [D('2024-01-01'), D('2024-02-01'), D('2024-03-01')], y: [10, 20, 15], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis2: { overlaying: 'y', side: 'right' } },
  },
  {
    name: 'base-minor-ticks',
    description: 'base axis with minor ticks: the follower gets them as minor ticks with empty text',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [10, 20, 30, 40], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis: { minor: { ticks: 'outside', showgrid: true } }, yaxis2: { overlaying: 'y', side: 'right' } },
  },
  {
    name: 'follower-prefix-format',
    description: 'follower with a tickformat and separatethousands',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [1000, 25000, 4000, 123456], yaxis: 'y2' },
    ],
    layout: { showlegend: false, yaxis2: { overlaying: 'y', side: 'right', tickformat: ',.1f', separatethousands: true } },
  },
  {
    name: 'plain-autorange',
    description: 'no overlay, autoranged axes: no initial range stored, spikes initial recorded',
    data: [{ x: xs(5), y: [1, 3, 2, 5, 4] }],
    layout: { showlegend: false },
    reactLayout: { showlegend: false, xaxis: { range: [1, 3] } },
  },
  {
    name: 'spikes-mixed',
    description: 'showspikes on one axis: _showSpikeInitial per axis and _cartesianSpikesEnabled off',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4), y: [10, 20, 30, 40], yaxis: 'y2' },
    ],
    layout: { showlegend: false, xaxis: { showspikes: true }, yaxis2: { overlaying: 'y', side: 'right', showspikes: true } },
    reactLayout: { showlegend: false, xaxis: { showspikes: false }, yaxis2: { overlaying: 'y', side: 'right' } },
  },
  {
    name: 'spikes-all',
    description: 'showspikes on every axis: _cartesianSpikesEnabled on',
    data: [{ x: xs(4), y: [1, 2, 3, 4] }],
    layout: { showlegend: false, xaxis: { showspikes: true }, yaxis: { showspikes: true } },
  },
  {
    name: 'partial-ranges',
    description: 'one-ended ranges: autorange min / max, and the initial range keeps only the fixed end',
    data: [
      { x: xs(5), y: [1, 3, 2, 5, 4] },
      { x: xs(5), y: [5, 3, 4, 1, 2], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 1, columns: 2, pattern: 'independent' },
      xaxis: { range: [null, 6] },
      yaxis: { range: [0, null] },
      xaxis2: { range: [0, null], autorange: 'reversed' },
      yaxis2: { range: [-1, 9], autorange: false },
    },
  },
  {
    name: 'grid-2x2-ranges',
    description: 'four independent subplots, some with fixed ranges',
    data: [
      { x: xs(3), y: [1, 2, 3] },
      { x: xs(3), y: [1, 2, 3], xaxis: 'x2', yaxis: 'y2' },
      { x: xs(3), y: [1, 2, 3], xaxis: 'x3', yaxis: 'y3' },
      { x: xs(3), y: [1, 2, 3], xaxis: 'x4', yaxis: 'y4' },
    ],
    layout: {
      showlegend: false,
      grid: { rows: 2, columns: 2, pattern: 'independent' },
      xaxis2: { range: [0, 10] },
      yaxis3: { range: [-5, 5] },
      xaxis4: { range: [3, 4] },
      yaxis4: { range: [1, 2] },
    },
    reactLayout: {
      showlegend: false,
      grid: { rows: 2, columns: 2, pattern: 'independent' },
      xaxis2: { range: [0, 20] },
      yaxis3: { range: [-5, 5] },
    },
  },
];

const INITIAL_KEYS = ['_rangeInitial0', '_rangeInitial1', '_autorangeInitial', '_showSpikeInitial'];
const TICK_KEYS = [
  'type', 'tickmode', 'nticks', 'dtick', 'tick0', '_roughDTick', '_tickround', '_tickexponent', 'tickformat', 'hoverformat', 'exponentformat', 'showexponent',
  'minexponent', 'separatethousands', '_separators', 'tickprefix', 'ticksuffix', 'showtickprefix', 'showticksuffix', 'overlaying', 'autorange', 'showspikes', '_length', '_m', '_b',
];

async function extract(page, fig) {
  return page.evaluate(
    async ({ fig, INITIAL_KEYS, TICK_KEYS }) => {
      const gd = document.getElementById('gd');
      Plotly.purge(gd);
      await Plotly.newPlot(gd, fig.data, fig.layout, fig.config || {});
      const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
      const initialOf = (fl) => {
        const out = { axes: {}, _cartesianSpikesEnabled: fl._cartesianSpikesEnabled ?? null };
        for (const id of fl._subplots.xaxis.concat(fl._subplots.yaxis)) {
          const ax = gd._fullLayout[id.charAt(0) + 'axis' + id.slice(1)];
          const o = { range: plain(ax.range), autorange: plain(ax.autorange) };
          for (const k of INITIAL_KEYS) if (ax[k] !== undefined) o[k] = plain(ax[k]);
          out.axes[id] = o;
        }
        return out;
      };
      const fl = gd._fullLayout;
      const axes = {};
      for (const id of fl._subplots.xaxis.concat(fl._subplots.yaxis)) {
        const ax = gd._fullLayout[id.charAt(0) + 'axis' + id.slice(1)];
        const o = { _id: ax._id, _letter: ax._id.charAt(0), range: plain(ax.range), rangeL: ax.range.map((v) => ax.r2l(v)), _mainAxis: ax._mainAxis ? ax._mainAxis._id : null };
        for (const k of TICK_KEYS) if (ax[k] !== undefined) o[k] = plain(ax[k]);
        o._vals = (ax._vals || []).map((v) => {
          const t = { x: plain(v.x), text: plain(v.text) };
          if (v.minor) t.minor = true;
          if (v.noTick) t.noTick = true;
          return t;
        });
        axes[id] = o;
      }
      const result = {
        width: fl.width,
        height: fl.height,
        _size: plain(fl._size),
        _subplots: { cartesian: fl._subplots.cartesian.slice(), xaxis: fl._subplots.xaxis.slice(), yaxis: fl._subplots.yaxis.slice() },
        axes,
        initial: initialOf(fl),
        traces: gd._fullData.map((t) => ({ type: t.type, visible: t.visible, xaxis: t.xaxis, yaxis: t.yaxis, _extremes: plain(t._extremes || {}) })),
        depths: Object.fromEntries(Object.keys(fl).filter((k) => /^[xy]axis\d*$/.test(k)).map((k) => [k, fl[k]._fullDepth ?? 0])),
      };
      if (fig.reactLayout) {
        await Plotly.react(gd, fig.data, fig.reactLayout, fig.config || {});
        result.afterReact = initialOf(gd._fullLayout);
      }
      return result;
    },
    { fig, INITIAL_KEYS, TICK_KEYS },
  );
}

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<div id="gd" style="width:700px;height:450px"></div>');
await page.addScriptTag({ path: PLOTLY });
const version = await page.evaluate(() => Plotly.version);
const timezone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.json')) rmSync(join(OUT, f));
for (const fig of FIGURES) {
  const input = JSON.parse(JSON.stringify({ data: fig.data, layout: fig.layout, config: fig.config || {}, reactLayout: fig.reactLayout }));
  const plotly = await extract(page, JSON.parse(JSON.stringify(fig)));
  const out = { name: fig.name, description: fig.description, plotlyVersion: version, timezone, measured: { width: 700, height: 450 }, input, plotly };
  writeFileSync(join(OUT, `${fig.name}.json`), JSON.stringify(out, null, 1) + '\n');
  console.log(`${fig.name}: ${plotly._subplots.cartesian.join(' ')}`);
}
await browser.close();
console.log(`wrote ${FIGURES.length} fixtures to ${OUT}`);

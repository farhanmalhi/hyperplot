// Paint-order fixtures from real plotly.js 4.3.1 for src/engine/order.ts and
// src/engine/layers.ts (tests test/draworder.test.ts, test/layers.test.ts).
//
//   node bench/gen-fixtures-draworder.mjs
//
// Per figure: the SVG paint order (`.cartesianlayer .trace` in document order,
// mapped to curveNumber through __data__[0].trace.index), the GL order (each
// subplot's `_scene.draw` wrapped, then Plotly.redraw; the subplot ids in call
// order mapped to the scattergl traces of that subplot), the full-data summary
// paintOrder needs (type, visible, xaxis, yaxis, _length), the subplot lists and
// the plot rectangles. No dev server needed; two runs write identical files.
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(root, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');
const OUT = join(root, 'packages/hyperplot/test/fixtures/draworder');

const xs = (n, a = 0, step = 1) => Array.from({ length: n }, (_, i) => a + i * step);
const sc = (extra = {}, n = 5) => ({ type: 'scatter', x: xs(n), y: xs(n).map((i) => ((i * 7) % 5) + 1), ...extra });
const gl = (extra = {}, n = 5) => ({ type: 'scattergl', x: xs(n), y: xs(n).map((i) => ((i * 3) % 5) + 1), mode: 'lines+markers', ...extra });
const hm = (extra = {}) => ({ type: 'heatmap', z: [[1, 2, 3], [3, 1, 2], [2, 3, 1]], ...extra });
const bar = (extra = {}) => ({ type: 'bar', x: [0, 1, 2, 3], y: [2, 4, 1, 3], ...extra });
const box = (extra = {}) => ({ type: 'box', y: [1, 2, 3, 4, 9], ...extra });

const FIGURES = [
  { name: 'single-scatter-heatmap', description: 'heatmap with a higher index than a scatter trace paints below it', data: [sc(), hm()], layout: { showlegend: false } },
  { name: 'single-gl-then-scatter', description: 'a scattergl trace paints above a later scatter trace', data: [gl(), sc()], layout: { showlegend: false } },
  { name: 'single-layer-classes', description: 'scatter, box, bar, heatmap in one subplot: layer classes decide, then index', data: [sc(), box({ x0: 1 }), bar(), hm(), sc({ mode: 'markers' })], layout: { showlegend: false } },
  {
    name: 'overlay-mix',
    description: 'main subplot xy with scatter/bar/heatmap, overlays xy2 and xy3 with heatmap, scatter and scattergl',
    data: [
      sc({ xaxis: 'x', yaxis: 'y2' }),
      hm(),
      gl({ yaxis: 'y3' }),
      bar(),
      hm({ yaxis: 'y2' }),
      sc(),
      sc({ yaxis: 'y3' }),
      gl({ yaxis: 'y2' }),
    ],
    layout: { showlegend: false, yaxis2: { overlaying: 'y', side: 'right' }, yaxis3: { overlaying: 'y', side: 'left', position: 0.05, anchor: 'free' } },
  },
  {
    name: 'sp-gl-first-appearance',
    description: 'GL subplots draw in order of the first visible non-empty scattergl trace, each subplot drawing all its traces',
    data: [gl({ xaxis: 'x2', yaxis: 'y2' }), gl(), gl({ xaxis: 'x2', yaxis: 'y2' }), sc({ xaxis: 'x3', yaxis: 'y3' }), gl({ xaxis: 'x3', yaxis: 'y3' }), gl()],
    layout: {
      showlegend: false,
      xaxis: { domain: [0, 0.3] },
      xaxis2: { domain: [0.35, 0.65], anchor: 'y2' },
      yaxis2: { anchor: 'x2' },
      xaxis3: { domain: [0.7, 1], anchor: 'y3' },
      yaxis3: { anchor: 'x3' },
    },
  },
  {
    name: 'grid-2x2-mixed',
    description: '2x2 grid, one subplot per cell, scatter/heatmap/scattergl mix, a legendonly trace and a visible false trace',
    data: [
      sc(),
      hm({ xaxis: 'x2', yaxis: 'y2' }),
      gl({ xaxis: 'x3', yaxis: 'y3' }),
      sc({ xaxis: 'x4', yaxis: 'y4' }),
      sc({ xaxis: 'x2', yaxis: 'y2', visible: 'legendonly' }),
      gl({ visible: false }),
      sc({ xaxis: 'x3', yaxis: 'y3' }),
      hm({ xaxis: 'x4', yaxis: 'y4' }),
    ],
    layout: { showlegend: false, grid: { rows: 2, columns: 2, pattern: 'independent' } },
  },
  {
    name: 'inset-scatter',
    description: 'an inset subplot (domain inside the main one) with SVG-pass traces in both',
    data: [sc(), sc({ xaxis: 'x2', yaxis: 'y2' }), hm({ xaxis: 'x2', yaxis: 'y2' })],
    layout: { showlegend: false, xaxis2: { domain: [0.6, 0.95], anchor: 'y2' }, yaxis2: { domain: [0.6, 0.95], anchor: 'x2' } },
  },
  {
    name: 'inset-gl-over-empty-main',
    description: 'an inset whose lower (main) subplot has only a scattergl trace',
    data: [gl(), sc({ xaxis: 'x2', yaxis: 'y2' })],
    layout: { showlegend: false, xaxis2: { domain: [0.6, 0.95], anchor: 'y2' }, yaxis2: { domain: [0.6, 0.95], anchor: 'x2' } },
  },
  {
    name: 'empty-gl-trace',
    description: 'a scattergl trace with no points does not take a GL slot; a later one on another subplot does',
    data: [gl({ x: [], y: [] }), gl({ xaxis: 'x2', yaxis: 'y2' }), gl()],
    layout: { showlegend: false, xaxis: { domain: [0, 0.45] }, xaxis2: { domain: [0.55, 1], anchor: 'y2' }, yaxis2: { anchor: 'x2' } },
  },
  {
    name: 'secondary-y-two-subplots',
    description: 'xy plus xy2 overlay: scatter on both, heatmap on y2 under scattergl on y',
    data: [gl(), hm({ yaxis: 'y2' }), sc({ yaxis: 'y2' }), sc()],
    layout: { showlegend: false, yaxis2: { overlaying: 'y', side: 'right' } },
  },
  {
    name: 'shared-y-columns',
    description: 'subplots xy and x2y share one y axis',
    data: [sc({ xaxis: 'x2' }), sc(), gl({ xaxis: 'x2' }), hm()],
    layout: { showlegend: false, xaxis: { domain: [0, 0.45] }, xaxis2: { domain: [0.55, 1] } },
  },
];

async function extract(page, fig) {
  return page.evaluate(
    async ({ fig }) => {
      const gd = document.getElementById('gd');
      Plotly.purge(gd);
      await Plotly.newPlot(gd, fig.data, fig.layout, {});
      const fl = gd._fullLayout;
      // GL: wrap each scene.draw, then redraw (redrawReglTraces runs at the end of a plot)
      const glCalls = [];
      for (const sp of fl._subplots.cartesian) {
        const scene = fl._plots[sp]._scene;
        if (!scene) continue;
        const draw = scene.draw;
        scene.draw = function () {
          glCalls.push(sp);
          return draw.apply(this, arguments);
        };
      }
      await Plotly.redraw(gd);
      const fl2 = gd._fullLayout;
      const axId = (a) => (a && typeof a === 'object' ? a._id : a);
      const fd = gd._fullData.map((t) => ({ index: t.index, type: t.type, visible: t.visible === undefined ? null : t.visible, xaxis: axId(t.xaxis), yaxis: axId(t.yaxis), _length: t._length === undefined ? null : t._length }));
      const svgOrder = [];
      for (const el of document.querySelectorAll('.cartesianlayer g.trace, .cartesianlayer g.hm')) {
        const d = el.__data__;
        const trace = d && d[0] && d[0].trace;
        if (trace && !svgOrder.includes(trace.index)) svgOrder.push(trace.index);
      }
      const glOrder = [];
      for (const sp of glCalls) fd.forEach((t, i) => { if (t.type === 'scattergl' && t.visible === true && t.xaxis + t.yaxis === sp) glOrder.push(i); });
      const plots = {};
      for (const id of fl2._subplots.cartesian) {
        const p = fl2._plots[id];
        plots[id] = { xaxis: p.xaxis._id, yaxis: p.yaxis._id, mainplot: p.mainplot || null, overlays: p.overlays.map((o) => o.id), rect: { x: p.xaxis._offset, y: p.yaxis._offset, w: p.xaxis._length, h: p.yaxis._length } };
      }
      return { _subplots: { cartesian: fl2._subplots.cartesian.slice() }, _size: { l: fl2._size.l, t: fl2._size.t, w: fl2._size.w, h: fl2._size.h }, plots, fd, svgOrder, glCalls, glOrder, order: svgOrder.concat(glOrder) };
    },
    { fig },
  );
}

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<div id="gd" style="width:700px;height:450px"></div>');
await page.addScriptTag({ path: PLOTLY });
const version = await page.evaluate(() => Plotly.version);
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.json')) rmSync(join(OUT, f));
for (const fig of FIGURES) {
  const input = JSON.parse(JSON.stringify({ data: fig.data, layout: fig.layout }));
  const plotly = await extract(page, JSON.parse(JSON.stringify(fig)));
  const out = { name: fig.name, description: fig.description, plotlyVersion: version, measured: { width: 700, height: 450 }, input, plotly };
  writeFileSync(join(OUT, `${fig.name}.json`), JSON.stringify(out, null, 1) + '\n');
  console.log(`${fig.name}: ${plotly.order.join(',')}  (svg ${plotly.svgOrder.join(',')} | gl ${plotly.glOrder.join(',')})`);
}
await browser.close();
console.log(`wrote ${FIGURES.length} fixtures to ${OUT}`);

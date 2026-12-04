// Reference fixtures for packages/hyperplot/src/interact/hoversubplots.ts,
// taken from real plotly.js 4.3.1: real mouse moves over a subplot's maindrag
// for each hovermode and hoversubplots value, and what Plotly did: the
// plotly_hover event (xaxes / yaxes ids, xvals / yvals, xPixel / yPixel and
// the points), gd._hoverdata, and every sortHoverData call's input and
// output (captured through the distanceSort comparator).
//
//   node bench/gen-fixtures-subplot-hover.mjs
//
// Writes packages/hyperplot/test/fixtures/subplot-hover/<figure>.json. No dev server needed.
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(root, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');
const OUT = join(root, 'packages/hyperplot/test/fixtures/subplot-hover');

const pts = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const xs = (n, a = 0, step = 1) => pts(n, (i) => a + i * step);

const MODES = ['closest', 'x', 'y', 'x unified', 'y unified'];
const SUBPLOTS_SETTINGS = ['single', 'overlaying', 'axis'];
const base = { showlegend: false, hoverdistance: 40 };

/** probes: [subplot, fx, fy] fractions of that subplot's maindrag */
const FIGURES = [
  {
    name: 'grid-2x2',
    description: 'four independent subplots: hovering one never lists the others',
    data: [
      { x: xs(9), y: [1, 3, 2, 5, 4, 6, 3, 2, 4] },
      { x: xs(9, 10), y: [10, 30, 20, 50, 40, 55, 30, 25, 45], xaxis: 'x2', yaxis: 'y2' },
      { x: xs(9, -5), y: [0.1, 0.3, 0.2, 0.5, 0.4, 0.2, 0.1, 0.6, 0.3], xaxis: 'x3', yaxis: 'y3' },
      { x: xs(9, 100, 10), y: [-1, -3, -2, -5, -4, -3, -6, -1, -2], xaxis: 'x4', yaxis: 'y4' },
    ],
    layout: {
      ...base,
      xaxis: { domain: [0, 0.45] },
      yaxis: { domain: [0.575, 1] },
      xaxis2: { domain: [0.55, 1], anchor: 'y2' },
      yaxis2: { domain: [0.575, 1], anchor: 'x2' },
      xaxis3: { domain: [0, 0.45], anchor: 'y3' },
      yaxis3: { domain: [0, 0.425], anchor: 'x3' },
      xaxis4: { domain: [0.55, 1], anchor: 'y4' },
      yaxis4: { domain: [0, 0.425], anchor: 'x4' },
    },
    probes: [['xy', 0.4, 0.5], ['x4y4', 0.6, 0.3]],
  },
  {
    name: 'shared-x-rows',
    description: 'two rows on one x axis (subplots xy and xy2): hoversubplots axis lists both in x modes',
    data: [
      { x: xs(10), y: [1, 4, 2, 6, 3, 5, 2, 4, 1, 3] },
      { x: xs(10), y: [5, 1, 4, 2, 6, 3, 5, 1, 2, 6], yaxis: 'y2', mode: 'markers' },
      { x: xs(10, 0.5), y: [2, 3, 2, 4, 3, 5, 4, 3, 2, 4], yaxis: 'y2' },
    ],
    layout: { ...base, yaxis: { domain: [0.55, 1] }, yaxis2: { domain: [0, 0.45] } },
    probes: [['xy', 0.45, 0.5], ['xy2', 0.45, 0.6], ['xy', 0.8, 0.3]],
  },
  {
    name: 'shared-y-columns',
    description: 'two columns on one y axis (subplots xy and x2y): hoversubplots axis lists both in y modes',
    data: [
      { x: xs(8), y: [1, 2, 3, 4, 5, 6, 7, 8] },
      { x: xs(8, 10), y: [8, 6, 7, 5, 4, 2, 3, 1], xaxis: 'x2', mode: 'markers', marker: { size: 12 } },
    ],
    layout: { ...base, xaxis: { domain: [0, 0.45] }, xaxis2: { domain: [0.55, 1] } },
    probes: [['xy', 0.5, 0.4], ['x2y', 0.3, 0.7]],
  },
  {
    name: 'overlay-dual-y',
    description: 'yaxis2 overlays y: the overlay subplot is appended to the list (xaxes [x, x]) unless single',
    data: [
      { x: xs(8), y: pts(8, (i) => i * i) },
      { x: xs(8, 0.3), y: pts(8, (i) => 100 - i * 7), yaxis: 'y2', mode: 'markers' },
    ],
    layout: { ...base, yaxis2: { overlaying: 'y', side: 'right' } },
    probes: [['xy', 0.5, 0.5], ['xy', 0.2, 0.8]],
  },
  {
    name: 'overlay-xy-and-row',
    description: 'overlays on a stacked pair: x2 / y2 overlay the top row, the bottom row shares x',
    data: [
      { x: xs(8), y: [1, 3, 2, 4, 3, 5, 4, 6] },
      { x: xs(8), y: [10, 30, 20, 40, 30, 50, 40, 60], xaxis: 'x2', yaxis: 'y2', mode: 'markers' },
      { x: xs(8), y: [4, 2, 5, 1, 4, 2, 5, 3], yaxis: 'y3' },
    ],
    layout: {
      ...base,
      yaxis: { domain: [0.55, 1] },
      yaxis3: { domain: [0, 0.45] },
      xaxis2: { overlaying: 'x', side: 'top' },
      yaxis2: { overlaying: 'y', side: 'right' },
    },
    probes: [['xy', 0.4, 0.5], ['xy3', 0.4, 0.5]],
  },
  {
    name: 'heatmap-below-scatter',
    description: 'heatmap (trace 0) on xy, scatter (trace 1) on the overlay xy2: heatmap/scatter precedence follows trace order',
    data: [
      { type: 'heatmap', z: [[1, 2, 3, 4], [4, 3, 2, 1], [2, 4, 1, 3], [3, 1, 4, 2]] },
      { x: [0, 1, 2, 3], y: [0.5, 1.5, 2.5, 1.5], yaxis: 'y2', mode: 'markers', marker: { size: 14 } },
    ],
    layout: { ...base, yaxis2: { overlaying: 'y', side: 'right' } },
    probes: [['xy', 0.5, 0.5], ['xy', 0.8, 0.8], ['xy', 0.17, 0.4]],
  },
  {
    name: 'scatter-below-heatmap',
    description: 'scatter (trace 0) on xy, heatmap (trace 1) on the overlay xy2',
    data: [
      { x: [0, 1, 2, 3], y: [0.5, 1.5, 2.5, 1.5], mode: 'markers', marker: { size: 14 } },
      { type: 'heatmap', z: [[1, 2, 3, 4], [4, 3, 2, 1], [2, 4, 1, 3], [3, 1, 4, 2]], yaxis: 'y2' },
    ],
    layout: { ...base, yaxis2: { overlaying: 'y', side: 'right' } },
    probes: [['xy', 0.5, 0.5], ['xy', 0.8, 0.8], ['xy', 0.17, 0.4]],
  },
  {
    name: 'log-axes-columns',
    description: 'log x and y axes on two stacked subplots sharing x (calc values are 10 ** linearised)',
    data: [
      { x: [1, 10, 100, 1000], y: [1, 10, 100, 1000] },
      { x: [1, 10, 100, 1000], y: [1000, 100, 10, 1], yaxis: 'y2', mode: 'markers' },
    ],
    layout: { ...base, xaxis: { type: 'log' }, yaxis: { type: 'log', domain: [0.55, 1] }, yaxis2: { type: 'log', domain: [0, 0.45] } },
    probes: [['xy', 0.5, 0.5], ['xy2', 0.33, 0.7]],
  },
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
await page.setContent('<style>html,body{margin:0;padding:0}</style><div id="gd" style="width:700px;height:450px"></div>');
await page.addScriptTag({ path: PLOTLY });
const version = await page.evaluate(() => Plotly.version);

// capture every sortHoverData call: its two sorts use distanceSort (the only comparator for which cmp({distance:3},{distance:1}) is 2)
await page.evaluate(() => {
  const orig = Array.prototype.sort;
  window.__sorts = null;
  const snap = (p) => ({ curve: p.trace.index, index: p.index, distance: p.distance, xaxis: p.xa._id, yaxis: p.ya._id, type: p.trace.type });
  Array.prototype.sort = function (cmp) {
    if (window.__sorts && typeof cmp === 'function') {
      let isDistance = false;
      try {
        isDistance = cmp({ distance: 3 }, { distance: 1 }) === 2;
      } catch (e) {
        isDistance = false;
      }
      if (isDistance) {
        const pre = this.map(snap);
        const r = orig.call(this, cmp);
        window.__sorts.push({ pre, post: this.map(snap) });
        return r;
      }
    }
    return orig.apply(this, arguments);
  };
});

async function setup(fig, hovermode, hoversubplots) {
  await page.evaluate(
    async ({ fig, hovermode, hoversubplots }) => {
      const gd = document.getElementById('gd');
      Plotly.purge(gd);
      const layout = JSON.parse(JSON.stringify(fig.layout));
      layout.hovermode = hovermode;
      layout.hoversubplots = hoversubplots;
      await Plotly.newPlot(gd, JSON.parse(JSON.stringify(fig.data)), layout, {});
      window.__hover = [];
      gd.on('plotly_hover', (e) =>
        window.__hover.push({
          xaxes: e.xaxes.map((a) => a._id),
          yaxes: e.yaxes.map((a) => a._id),
          xvals: JSON.parse(JSON.stringify(e.xvals)),
          yvals: JSON.parse(JSON.stringify(e.yvals)),
          xPixel: e.xPixel,
          yPixel: e.yPixel,
          clientX: e.event.clientX,
          clientY: e.event.clientY,
          points: e.points.map((p) => ({ curveNumber: p.curveNumber, pointNumber: p.pointNumber, xaxis: p.xaxis._id, yaxis: p.yaxis._id, xPixel: p.xPixel, yPixel: p.yPixel })),
        }),
      );
    },
    { fig, hovermode, hoversubplots },
  );
}

function state() {
  return page.evaluate(() => {
    const gd = document.getElementById('gd');
    const fl = gd._fullLayout;
    const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const axes = {};
    for (const k of Object.keys(fl).filter((k) => /^[xy]axis\d*$/.test(k))) {
      const ax = fl[k];
      axes[ax._id] = { _id: ax._id, _name: ax._name, type: ax.type, range: plain(ax.range), _length: ax._length, _offset: ax._offset, _m: ax._m, _b: ax._b, _subplotsWith: plain(ax._subplotsWith) };
    }
    const plots = {};
    for (const id of fl._subplots.cartesian) {
      const p = fl._plots[id];
      plots[id] = { id, xaxis: p.xaxis._id, yaxis: p.yaxis._id, mainplot: p.mainplot || null, overlays: p.overlays.map((o) => o.id) };
    }
    return {
      hovermode: fl.hovermode,
      hoversubplots: fl.hoversubplots,
      hoverdistance: fl.hoverdistance,
      subplots: fl._subplots.cartesian.slice(),
      plots,
      axes,
      traces: gd._fullData.map((t) => ({ index: t.index, type: t.type, xaxis: t.xaxis, yaxis: t.yaxis, visible: t.visible })),
    };
  });
}

async function probe(subplot, fx, fy) {
  const target = await page.evaluate(
    ({ subplot, fx, fy }) => {
      const gd = document.getElementById('gd');
      const el = gd.querySelector(`.nsewdrag[data-subplot="${subplot}"]`);
      const bb = el.getBoundingClientRect();
      return { x: Math.round(bb.left + bb.width * fx), y: Math.round(bb.top + bb.height * fy), box: { left: bb.left, top: bb.top, width: bb.width, height: bb.height } };
    },
    { subplot, fx, fy },
  );
  // leave the plot so the next hover is a change
  await page.mouse.move(3, 3);
  await page.waitForTimeout(90);
  await page.evaluate(() => {
    window.__hover = [];
    window.__sorts = [];
  });
  await page.mouse.move(target.x, target.y);
  await page.waitForTimeout(220);
  const got = await page.evaluate(() => {
    const gd = document.getElementById('gd');
    const sorts = window.__sorts;
    window.__sorts = null;
    const hover = window.__hover.length ? window.__hover[window.__hover.length - 1] : null;
    return { hover, pointerX: gd._hoverPointerX, pointerY: gd._hoverPointerY, hoverdata: (gd._hoverdata || []).map((p) => ({ curveNumber: p.curveNumber, pointNumber: p.pointNumber, xaxis: p.xaxis._id, yaxis: p.yaxis._id })), sorts };
  });
  return { subplot, mouse: { x: target.x, y: target.y }, box: target.box, ...got };
}

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.json')) rmSync(join(OUT, f));
let total = 0;
let empty = 0;
for (const fig of FIGURES) {
  const cases = [];
  for (const hovermode of MODES) {
    for (const hoversubplots of SUBPLOTS_SETTINGS) {
      await setup(fig, hovermode, hoversubplots);
      const st = await state();
      const probes = [];
      for (const [sp, fx, fy] of fig.probes) probes.push(await probe(sp, fx, fy));
      for (const p of probes) if (!p.hover) empty++;
      cases.push({ hovermode, hoversubplots, state: st, probes });
      total += probes.length;
    }
  }
  const out = { name: fig.name, description: fig.description, plotlyVersion: version, input: { data: fig.data, layout: fig.layout }, cases };
  writeFileSync(join(OUT, `${fig.name}.json`), JSON.stringify(out, null, 1) + '\n');
  console.log(`${fig.name}: ${cases.length} cases`);
}
await browser.close();
console.log(`wrote ${FIGURES.length} fixtures (${total} probes, ${empty} without a hover event) to ${OUT}`);

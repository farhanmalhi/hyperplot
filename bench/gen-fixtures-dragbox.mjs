// Reference fixtures for packages/hyperplot/src/interact/dragbox.ts, taken from
// real plotly.js 4.3.1: real mouse gestures on the draggers (zoom box, pan,
// axis ends, corners, wheel, double-click) and what Plotly emitted for them.
// Each case records the state before the gesture (axes, subplots, match and
// constraint groups), the gesture (dragger, start px, travel, modifiers) and
// the plotly_relayouting / plotly_relayout / plotly_doubleclick payloads with
// their Object.keys order, so the pure functions can be replayed and compared.
//
//   node bench/gen-fixtures-dragbox.mjs
//
// Writes packages/hyperplot/test/fixtures/dragbox/<figure>.json. No dev server needed.
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(root, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');
const OUT = join(root, 'packages/hyperplot/test/fixtures/dragbox');

const pts = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const xs = (n, a = 0, step = 1) => pts(n, (i) => a + i * step);

/** gestures on one subplot's draggers; `sp` is the subplot id ('xy', 'x2y2') */
function gestures(sp, o = {}) {
  const g = [];
  const drag = (name, dragger, from, delta, extra = {}) => g.push({ name: `${sp}/${name}`, step: { kind: 'drag', dragger, subplot: sp, from, delta, ...extra } });
  drag('zoom-xy', 'nsewdrag', [0.3, 0.3], [60, 40]);
  drag('zoom-x', 'nsewdrag', [0.2, 0.5], [80, 2]);
  drag('zoom-y', 'nsewdrag', [0.5, 0.2], [2, 70]);
  drag('zoom-backwards', 'nsewdrag', [0.7, 0.7], [-60, -45]);
  drag('zoom-tiny', 'nsewdrag', [0.5, 0.5], [3, 3]);
  drag('zoom-beyond-edge', 'nsewdrag', [0.8, 0.8], [400, 300]);
  drag('pan-shift', 'nsewdrag', [0.5, 0.5], [40, -25], { shift: true });
  drag('pan-dragmode', 'nsewdrag', [0.5, 0.5], [-50, 30], { dragmode: 'pan' });
  drag('zoom-shift-in-pan', 'nsewdrag', [0.3, 0.3], [50, 40], { dragmode: 'pan', shift: true });
  drag('xaxis-pan', 'ewdrag', [0.5, 0.5], [30, 0]);
  drag('xaxis-pan-far', 'ewdrag', [0.5, 0.5], [-90, 6]);
  drag('yaxis-pan', 'nsdrag', [0.5, 0.5], [0, 40]);
  drag('xaxis-w', 'wdrag', [0.5, 0.5], [25, 0]);
  drag('xaxis-w-expand', 'wdrag', [0.5, 0.5], [-40, 0]);
  drag('xaxis-e', 'edrag', [0.5, 0.5], [-30, 0]);
  drag('xaxis-e-expand', 'edrag', [0.5, 0.5], [70, 0]);
  drag('yaxis-n', 'ndrag', [0.5, 0.5], [0, 20]);
  drag('yaxis-n-expand', 'ndrag', [0.5, 0.5], [0, -50]);
  drag('yaxis-s', 'sdrag', [0.5, 0.5], [0, -35]);
  drag('yaxis-s-expand', 'sdrag', [0.5, 0.5], [0, 45]);
  drag('corner-nw', 'nwdrag', [0.5, 0.5], [20, 15]);
  drag('corner-ne', 'nedrag', [0.5, 0.5], [-25, 10]);
  drag('corner-sw', 'swdrag', [0.5, 0.5], [18, -22]);
  drag('corner-se', 'sedrag', [0.5, 0.5], [-30, -20]);
  drag('corner-se-expand', 'sedrag', [0.5, 0.5], [40, 35]);
  const wheel = (name, dragger, deltaY, from = [0.4, 0.6]) => g.push({ name: `${sp}/${name}`, step: { kind: 'wheel', dragger, subplot: sp, from, deltaY } });
  wheel('wheel-main-in', 'nsewdrag', -100);
  wheel('wheel-main-out', 'nsewdrag', 60);
  wheel('wheel-main-clamped', 'nsewdrag', -900, [0.9, 0.1]);
  wheel('wheel-xaxis', 'ewdrag', -60, [0.25, 0.5]);
  wheel('wheel-yaxis', 'nsdrag', 80, [0.5, 0.75]);
  const zoom = { kind: 'drag', dragger: 'nsewdrag', subplot: sp, from: [0.3, 0.3], delta: [70, 50] };
  const dbl = (dragger) => ({ kind: 'dblclick', dragger, subplot: sp, from: [0.5, 0.5] });
  g.push({ name: `${sp}/dblclick-initial`, step: dbl('nsewdrag') });
  g.push({ name: `${sp}/dblclick-after-zoom-reset`, setup: [zoom], step: dbl('nsewdrag') });
  g.push({ name: `${sp}/dblclick-after-reset-autosize`, setup: [zoom, dbl('nsewdrag')], step: dbl('nsewdrag') });
  g.push({ name: `${sp}/dblclick-xaxis-after-zoom`, setup: [zoom], step: dbl('ewdrag') });
  g.push({ name: `${sp}/dblclick-yaxis-after-zoom`, setup: [zoom], step: dbl('nsdrag') });
  g.push({ name: `${sp}/dblclick-xaxis-initial`, step: dbl('ewdrag') });
  g.push({ name: `${sp}/dblclick-reset-config`, config: { doubleClick: 'reset' }, step: dbl('nsewdrag') });
  g.push({ name: `${sp}/dblclick-autosize-config`, config: { doubleClick: 'autosize' }, setup: [zoom], step: dbl('nsewdrag') });
  if (o.skip) return g.filter((x) => !o.skip.test(x.name));
  return g;
}

const base = { showlegend: false };
const FIGURES = [
  {
    name: 'basic-fixed-x-log-y',
    description: 'one subplot: x with an explicit range, log y autoranged',
    data: [{ x: xs(30), y: pts(30, (i) => 1 + i * i) }],
    layout: { ...base, xaxis: { range: [0, 40] }, yaxis: { type: 'log' } },
    gestures: gestures('xy'),
  },
  {
    name: 'dates-x',
    description: 'a date x axis (ranges are date strings) over a linear y',
    data: [{ x: pts(20, (i) => `2024-01-${String(i + 1).padStart(2, '0')}`), y: pts(20, (i) => i % 7) }],
    layout: { ...base },
    gestures: gestures('xy', { skip: /xaxis-w|xaxis-e|dblclick-yaxis|corner|yaxis-/ }),
  },
  {
    name: 'grid-2x2',
    description: 'four independent subplots (explicit domains)',
    data: [
      { x: xs(5), y: [1, 3, 2, 5, 4] },
      { x: xs(5, 10), y: [10, 30, 20, 50, 40], xaxis: 'x2', yaxis: 'y2' },
      { x: xs(5, -5), y: [0.1, 0.3, 0.2, 0.5, 0.4], xaxis: 'x3', yaxis: 'y3' },
      { x: xs(5, 100, 10), y: [-1, -3, -2, -5, -4], xaxis: 'x4', yaxis: 'y4' },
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
    gestures: [...gestures('xy', { skip: /corner-.*expand|wheel-main-clamped|dblclick-(x|y)axis/ }), ...gestures('x4y4', { skip: /^(?!.*(zoom-xy|pan-shift|xaxis-w$|yaxis-n$|corner-nw|wheel-main-in|dblclick-after-zoom-reset))/ })],
  },
  {
    name: 'matches-x',
    description: 'two stacked subplots, xaxis2 matches x',
    data: [
      { x: xs(6), y: [1, 4, 2, 6, 3, 5] },
      { x: xs(6, 3, 2), y: [5, 1, 4, 2, 6, 3], xaxis: 'x2', yaxis: 'y2', mode: 'lines' },
    ],
    layout: { ...base, yaxis: { domain: [0.55, 1] }, xaxis2: { matches: 'x', anchor: 'y2' }, yaxis2: { domain: [0, 0.45], anchor: 'x2' } },
    gestures: [...gestures('xy', { skip: /corner-.*expand|wheel-main-clamped/ }), ...gestures('x2y2', { skip: /^(?!.*(zoom-xy|zoom-x$|pan-shift|xaxis-w$|xaxis-e$|yaxis-n$|corner-se$|wheel-main-in|wheel-xaxis|dblclick))/ })],
  },
  {
    name: 'matches-xy-fixed-y2',
    description: 'matched x axes, the second row has a fixed (fixedrange) y',
    data: [
      { x: xs(6), y: [1, 4, 2, 6, 3, 5] },
      { x: xs(6, 3, 2), y: [5, 1, 4, 2, 6, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: { ...base, yaxis: { domain: [0.55, 1] }, xaxis2: { matches: 'x', anchor: 'y2' }, yaxis2: { domain: [0, 0.45], anchor: 'x2', fixedrange: true } },
    gestures: gestures('x2y2', { skip: /expand|clamped|tiny|backwards|ctrl/ }),
  },
  {
    name: 'scaleanchor',
    description: 'yaxis scaleanchor x (a constrained subplot, constrain range)',
    data: [{ x: xs(10), y: pts(10, (i) => (i * 3) % 7) }],
    layout: { ...base, xaxis: { domain: [0, 0.6] }, yaxis: { scaleanchor: 'x' } },
    gestures: gestures('xy'),
  },
  {
    name: 'scaleanchor-domain',
    description: 'yaxis scaleanchor x with constrain domain, constraintoward on both',
    data: [{ x: xs(10), y: pts(10, (i) => (i * 3) % 7) }],
    layout: { ...base, xaxis: { constrain: 'domain', constraintoward: 'right' }, yaxis: { scaleanchor: 'x', scaleratio: 2, constrain: 'domain', constraintoward: 'top' } },
    gestures: gestures('xy', { skip: /dblclick-(x|y)axis/ }),
  },
  {
    name: 'scaleanchor-chain',
    description: 'two subplots in one constraint group: yaxis -> x, xaxis2 -> y, yaxis2 -> x2',
    data: [
      { x: xs(6), y: [1, 4, 2, 6, 3, 5] },
      { x: xs(6, 3, 2), y: [5, 1, 4, 2, 6, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      ...base,
      xaxis: { domain: [0, 0.45] },
      yaxis: { scaleanchor: 'x' },
      xaxis2: { domain: [0.55, 1], anchor: 'y2', scaleanchor: 'y' },
      yaxis2: { anchor: 'x2', scaleanchor: 'x2' },
    },
    gestures: [...gestures('xy', { skip: /expand|clamped/ }), ...gestures('x2y2', { skip: /^(?!.*(zoom-xy|zoom-x$|pan-shift|xaxis-w$|yaxis-n$|corner-se$|wheel-main-in|wheel-xaxis|dblclick))/ })],
  },
  {
    name: 'scaleanchor-and-matches',
    description: 'a shared-x pair (matches) where yaxis2 also anchors its scale to yaxis',
    data: [
      { x: xs(6), y: [1, 4, 2, 6, 3, 5] },
      { x: xs(6, 3, 2), y: [5, 1, 4, 2, 6, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: { ...base, yaxis: { domain: [0.55, 1] }, xaxis2: { matches: 'x', anchor: 'y2' }, yaxis2: { domain: [0, 0.45], anchor: 'x2', scaleanchor: 'y' } },
    gestures: [...gestures('xy', { skip: /expand|clamped/ }), ...gestures('x2y2', { skip: /^(?!.*(zoom-xy|pan-shift|yaxis-n$|corner-se$|wheel-main-in|dblclick))/ })],
  },
  {
    name: 'fixedrange-reversed',
    description: 'a fixed x axis on the first subplot; a reversed y axis on the second',
    data: [
      { x: xs(6), y: [1, 4, 2, 6, 3, 5] },
      { x: xs(6, 3, 2), y: [5, 1, 4, 2, 6, 3], xaxis: 'x2', yaxis: 'y2' },
    ],
    layout: {
      ...base,
      xaxis: { domain: [0, 0.45], fixedrange: true },
      xaxis2: { domain: [0.55, 1], anchor: 'y2', range: [10, 0] },
      yaxis2: { anchor: 'x2', range: [8, 0] },
    },
    gestures: [...gestures('xy', { skip: /expand|clamped|backwards/ }), ...gestures('x2y2', { skip: /expand|clamped|backwards|ctrl|tiny/ })],
  },
  {
    name: 'overlay-dual-y',
    description: 'yaxis2 overlays y on the right (tickmode sync by default)',
    data: [
      { x: xs(8), y: pts(8, (i) => i * i) },
      { x: xs(8), y: pts(8, (i) => 100 - i * 7), yaxis: 'y2', mode: 'markers' },
    ],
    layout: { ...base, yaxis2: { overlaying: 'y', side: 'right' } },
    gestures: gestures('xy', { skip: /expand|clamped|backwards|ctrl|tiny/ }),
  },
  {
    name: 'overlay-dual-y-fixed',
    description: 'yaxis2 overlays y, fixedrange but tickmode sync: still reported on every drag',
    data: [
      { x: xs(8), y: pts(8, (i) => i * i) },
      { x: xs(8), y: pts(8, (i) => 100 - i * 7), yaxis: 'y2', mode: 'markers' },
    ],
    layout: { ...base, yaxis2: { overlaying: 'y', side: 'right', fixedrange: true } },
    gestures: gestures('xy', { skip: /expand|clamped|backwards|ctrl|tiny/ }),
  },
  {
    name: 'overlay-xy',
    description: 'x2 / y2 overlay x / y (top and right), y2 range fixed',
    data: [
      { x: xs(8), y: pts(8, (i) => i * i) },
      { x: xs(8, 100, 5), y: pts(8, (i) => 100 - i * 7), xaxis: 'x2', yaxis: 'y2', mode: 'markers' },
    ],
    layout: { ...base, xaxis2: { overlaying: 'x', side: 'top', tickmode: 'auto' }, yaxis2: { overlaying: 'y', side: 'right', range: [0, 120] } },
    gestures: gestures('xy', { skip: /expand|clamped|backwards|ctrl|tiny/ }),
  },
  {
    name: 'shared-y-columns',
    description: 'two columns sharing one y axis (subplots xy and x2y)',
    data: [
      { x: xs(4), y: [1, 2, 3, 4] },
      { x: xs(4, 10), y: [8, 6, 7, 5], xaxis: 'x2', mode: 'markers', marker: { size: 12 } },
    ],
    layout: { ...base, xaxis: { domain: [0, 0.45] }, xaxis2: { domain: [0.55, 1] } },
    gestures: [...gestures('xy', { skip: /expand|clamped|backwards|ctrl|tiny/ }), ...gestures('x2y', { skip: /^(?!.*(zoom-xy|pan-shift|xaxis-w$|yaxis-n$|dblclick))/ })],
  },
];

const AX = ['_id', '_name', 'type', 'range', '_length', '_offset', '_m', '_b', 'fixedrange', 'constraintoward', 'tickmode', 'autorange', '_autorangeInitial', '_rangeInitial0', '_rangeInitial1', 'overlaying', 'matches', 'scaleanchor'];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
await page.setContent('<style>html,body{margin:0;padding:0}</style><div id="gd" style="width:700px;height:450px"></div>');
await page.addScriptTag({ path: PLOTLY });
const version = await page.evaluate(() => Plotly.version);

async function setup(fig, config) {
  return page.evaluate(
    async ({ fig, config }) => {
      const gd = document.getElementById('gd');
      Plotly.purge(gd);
      await Plotly.newPlot(gd, JSON.parse(JSON.stringify(fig.data)), JSON.parse(JSON.stringify(fig.layout)), { scrollZoom: true, ...config });
      window.__log = { relayouting: [], relayout: [], doubleclick: 0 };
      const rec = (e) => ({ keys: Object.keys(e), payload: Object.fromEntries(Object.keys(e).map((k) => [k, e[k] === undefined ? null : JSON.parse(JSON.stringify(e[k]))])) });
      gd.on('plotly_relayouting', (e) => window.__log.relayouting.push(rec(e)));
      gd.on('plotly_relayout', (e) => window.__log.relayout.push(rec(e)));
      gd.on('plotly_doubleclick', () => window.__log.doubleclick++);
    },
    { fig, config },
  );
}

function snapshot() {
  return page.evaluate((AX) => {
    const gd = document.getElementById('gd');
    const fl = gd._fullLayout;
    const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const axes = {};
    for (const k of Object.keys(fl).filter((k) => /^[xy]axis\d*$/.test(k))) {
      const ax = fl[k];
      const o = {};
      for (const key of AX) if (ax[key] !== undefined) o[key] = plain(ax[key]);
      o._rl = plain(ax._rl);
      o._r = plain(ax._r);
      axes[ax._id] = o;
    }
    const plots = {};
    for (const id of fl._subplots.cartesian) {
      const p = fl._plots[id];
      plots[id] = { id, xaxis: p.xaxis._id, yaxis: p.yaxis._id, mainplot: p.mainplot || null, overlays: p.overlays.map((o) => o.id) };
    }
    return {
      dragmode: fl.dragmode,
      doubleClick: gd._context.doubleClick,
      subplots: fl._subplots.cartesian.slice(),
      plots,
      axes,
      _axisMatchGroups: plain(fl._axisMatchGroups),
      _axisConstraintGroups: plain(fl._axisConstraintGroups),
    };
  }, AX);
}

/** where a step's mouse goes: the dragger's box, and what is really under the pointer there */
async function locate(step) {
  return page.evaluate(({ step }) => {
    const gd = document.getElementById('gd');
    const all = [...gd.querySelectorAll(`.${step.dragger}[data-subplot="${step.subplot}"]`)];
    const el = all.find((e) => getComputedStyle(e).pointerEvents !== 'none') || all[0];
    if (!el) return null;
    const bb = el.getBoundingClientRect();
    const x = Math.round(bb.left + bb.width * step.from[0]);
    const y = Math.round(bb.top + bb.height * step.from[1]);
    const hit = document.elementFromPoint(x, y);
    const cls = hit && hit.getAttribute && hit.getAttribute('class');
    const hitClass = cls ? cls.split(' ').find((c) => /drag$/.test(c)) : null;
    const hitEl = hit && hitClass ? hit : el;
    const hb = hitEl.getBoundingClientRect();
    const main = gd._fullLayout._plots[hitEl.getAttribute('data-subplot')];
    const mainplot = main.mainplot ? gd._fullLayout._plots[main.mainplot] : main;
    const nsew = mainplot.draglayer.select('.nsewdrag').node().getBoundingClientRect();
    return {
      x,
      y,
      requested: step.dragger,
      dragger: hitClass || step.dragger,
      subplot: hitEl.getAttribute('data-subplot'),
      box: { left: hb.left, top: hb.top, width: hb.width, height: hb.height },
      mainNsew: { left: nsew.left, top: nsew.top, width: nsew.width, height: nsew.height, bottom: nsew.bottom },
    };
  }, { step });
}

async function perform(step, record) {
  const loc = await locate(step);
  if (!loc) return null;
  await page.mouse.move(loc.x, loc.y);
  if (step.kind === 'drag') {
    if (step.shift) await page.keyboard.down('Shift');
    if (step.ctrl) await page.keyboard.down('Control');
    await page.mouse.down();
    const n = 4;
    for (let i = 1; i <= n; i++) await page.mouse.move(loc.x + Math.round((step.delta[0] * i) / n), loc.y + Math.round((step.delta[1] * i) / n));
    await page.mouse.up();
    if (step.shift) await page.keyboard.up('Shift');
    if (step.ctrl) await page.keyboard.up('Control');
  } else if (step.kind === 'wheel') {
    await page.mouse.wheel(0, step.deltaY);
  } else if (step.kind === 'dblclick') {
    await page.mouse.dblclick(loc.x, loc.y);
  }
  // wheel zoom redraws after REDRAWDELAY (50 ms); relayout is async
  await page.waitForTimeout(260);
  // let the click counter (doubleClickDelay, 500 ms) run out so the next step starts a fresh click sequence
  if (!record) await page.waitForTimeout(600);
  return loc;
}

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.json')) rmSync(join(OUT, f));
let total = 0;
for (const fig of FIGURES) {
  const cases = [];
  for (const gcase of fig.gestures) {
    await setup(fig, gcase.config || {});
    for (const s of gcase.setup || []) await perform(s, false);
    if (gcase.step.dragmode) await page.evaluate((m) => Plotly.relayout('gd', { dragmode: m }), gcase.step.dragmode);
    // the gesture starts from the settled state: forget the setup's events
    await page.evaluate(() => (window.__log = { relayouting: [], relayout: [], doubleclick: 0 }));
    const before = await snapshot();
    const loc = await perform(gcase.step, true);
    if (!loc) {
      console.log(`  skip ${fig.name} ${gcase.name}: no dragger`);
      continue;
    }
    const log = await page.evaluate(() => window.__log);
    const after = await snapshot();
    const step = { ...gcase.step };
    if (step.kind === 'wheel') step.clientX = loc.x, step.clientY = loc.y;
    cases.push({
      name: gcase.name,
      config: gcase.config || {},
      setup: gcase.setup || [],
      step,
      mouse: { x: loc.x, y: loc.y },
      dragger: { class: loc.dragger, requested: loc.requested, subplot: loc.subplot, box: loc.box },
      mainNsew: loc.mainNsew,
      before,
      relayouting: log.relayouting,
      relayout: log.relayout,
      doubleclick: log.doubleclick,
      after: { axes: Object.fromEntries(Object.entries(after.axes).map(([k, v]) => [k, { range: v.range, autorange: v.autorange }])) },
    });
  }
  total += cases.length;
  const out = { name: fig.name, description: fig.description, plotlyVersion: version, input: { data: fig.data, layout: fig.layout }, cases };
  writeFileSync(join(OUT, `${fig.name}.json`), JSON.stringify(out, null, 1) + '\n');
  console.log(`${fig.name}: ${cases.length} cases`);
}
await browser.close();
console.log(`wrote ${FIGURES.length} fixtures (${total} gestures) to ${OUT}`);

// Legend fixtures (multiple legends, legend group titles) from real plotly.js 4.3.1.
//
// For every figure below: render it with Plotly in Chromium and record
// fullLayout._legends / showlegend / _size, each fullLayout[legendId] (coerced
// attributes and _width, _height, _effHeight, _maxHeight, _maxWidth,
// _titleWidth, _titleHeight), the legend fields of fullData and the legend DOM
// (g.legend* transforms, bg / clip / scrollbar rects, item and group title
// transforms, text x/y, toggle rects, opacities); then click the legend with
// real mouse events and record the visibility and the events after each click.
//
// In the same page it runs Hyperplot's legend module (src/overlay/legend.ts,
// bundled with esbuild) on the same figure with real text measurement, draws
// its DOM into a second svg, replays the same clicks on it and diffs both
// against Plotly. The text widths it measured go into the fixture, so
// test/legend.test.ts can replay the whole pipeline without a browser.
//
// usage: node gen-fixtures-legend.mjs [--only=<regexp>] [--no-write]
//   writes packages/hyperplot/test/fixtures/legend/<name>.json
//   BROWSER=firefox|webkit: run in that engine (bench/browser.mjs)
//   HP_SRC=<dir>: bundle Hyperplot from another copy of src/ (to compare versions)
//   NO_SANITIZE=1: keep layout/defaults.ts's margins (by default the harness
//     re-applies plots.sanitizeMargins as Plotly writes it; see plotlySanitizeMargins)
// Actions: legend item / title clicks and double clicks, wheels, and Plotly.react
// (both redraw in place: scroll offsets and the legends' stacking carry over).
import { launch } from './browser.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.HP_SRC ?? join(ROOT, 'packages/hyperplot/src');
const OUT = join(ROOT, 'packages/hyperplot/test/fixtures/legend');
const PLOTLY = join(ROOT, 'node_modules/.pnpm/plotly.js-dist-min@4.3.1/node_modules/plotly.js-dist-min/plotly.min.js');
const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith('--only=')) ?? '').slice(7);
const write = !args.includes('--no-write');

// ------------------------------------------------------------------ figures

const W = 700;
const H = 450;
const xs = [1, 2, 3, 4];
const tr = (name, extra = {}) => ({ type: 'scatter', mode: 'lines+markers', x: xs, y: xs.map((v, i) => ((v * 7 + name.length * 3 + i * 5) % 9) + 1), name, ...extra });
const gl = (name, extra = {}) => tr(name, { type: 'scattergl', mode: 'markers', ...extra });
const lay = (extra = {}) => ({ width: W, height: H, ...extra });
const click = (legend, item, kind = 'click') => ({ legend, item, kind });
const titleClick = (legend, kind = 'click') => ({ legend, title: true, kind });
const wheel = (legend, deltaY) => ({ legend, wheel: deltaY });
/** Plotly.react to new data (and layout) on both: the legends redraw in place (stacking kept) */
const react = (data, layout) => ({ react: { data, ...(layout ? { layout } : {}) } });
const colorTrace = (name) => tr(name, { mode: 'markers', marker: { color: [1, 2, 3, 4], colorscale: 'Viridis', showscale: true, colorbar: { orientation: 'h', thickness: 60 } } });
const lines = (n, extra = {}) => Array.from({ length: n }, (_, i) => tr('line ' + (i + 1), { mode: 'lines', ...extra }));

const FIGURES = [
  {
    name: 'multi-basic',
    note: 'two legends on the right; isolation stays inside the clicked legend',
    data: [tr('Lot A'), gl('Lot B'), tr('Tool 1', { legend: 'legend2' }), tr('Tool 2', { legend: 'legend2', mode: 'lines' })],
    layout: lay({ legend2: { y: 0.4 } }),
    clicks: [click('legend2', 0), click('legend2', 1, 'dblclick'), click('legend2', 1, 'dblclick'), click('legend', 0, 'dblclick'), click('legend', 1), click('legend', 0, 'dblclick')],
  },
  {
    name: 'multi-default-overlap',
    note: 'legend2 keeps the default position (on top of legend 1); both push the same margin',
    data: [tr('alpha'), tr('beta'), tr('a much longer trace name', { legend: 'legend2' })],
    layout: lay(),
  },
  {
    name: 'multi-showlegend-quirk',
    note: 'one trace per legend: legend 1 needs two traces, so it is deleted; legend2 needs one and turns showlegend on',
    data: [tr('only in legend'), tr('only in legend2', { legend: 'legend2' })],
    layout: lay(),
    clicks: [click('legend2', 0), click('legend2', 0, 'dblclick')],
  },
  {
    name: 'multi-titles',
    note: 'titles default to titleclick toggle / titledoubleclick toggleothers with several legends',
    data: [tr('A1'), tr('A2'), tr('B1', { legend: 'legend2' }), tr('B2', { legend: 'legend2', visible: 'legendonly' }), tr('B3', { legend: 'legend2', showlegend: false })],
    layout: lay({ legend: { title: { text: 'Lots A' } }, legend2: { y: 0.45, title: { text: 'Lots B' }, bordercolor: '#888', borderwidth: 1 } }),
    clicks: [titleClick('legend2'), titleClick('legend2'), titleClick('legend2', 'dblclick'), titleClick('legend2', 'dblclick'), titleClick('legend'), click('legend2', 0, 'dblclick'), titleClick('legend', 'dblclick')],
  },
  {
    name: 'multi-three-mixed',
    note: 'vertical right, horizontal bottom with a left title, vertical left of the plot: three margin pushes',
    data: [tr('right 1'), tr('right 2'), tr('bottom 1', { legend: 'legend2' }), tr('bottom 2', { legend: 'legend2' }), tr('bottom 3', { legend: 'legend2' }), tr('left 1', { legend: 'legend3' }), tr('left 2', { legend: 'legend3' })],
    layout: lay({
      legend2: { orientation: 'h', title: { text: 'Bottom:' } },
      legend3: { x: -0.12, xanchor: 'right', y: 0.5, yanchor: 'middle', font: { size: 10 } },
    }),
    clicks: [click('legend3', 1, 'dblclick'), click('legend2', 2), titleClick('legend2'), click('legend', 0, 'dblclick')],
  },
  {
    name: 'multi-container',
    note: 'container-referenced legends reserve margins; a heatmap swatch (gradient) in legend3',
    data: [
      tr('paper 1'),
      tr('paper 2'),
      tr('container v', { legend: 'legend2' }),
      tr('container h1', { legend: 'legend3' }),
      { type: 'heatmap', z: [[1, 2], [3, 4]], x: [1, 4], y: [1, 9], showlegend: true, showscale: false, name: 'die map', legend: 'legend3', opacity: 0.4 },
    ],
    layout: lay({ legend2: { xref: 'container', yref: 'container', x: 1, y: 0.3 }, legend3: { orientation: 'h', yref: 'container', y: 1, yanchor: 'top', xref: 'container', x: 0.5, xanchor: 'center' } }),
    clicks: [click('legend3', 1), click('legend2', 0, 'dblclick')],
  },
  {
    name: 'multi-hidden-ids',
    note: "legend2.visible false (its trace is in no legend); invalid ids ('legend1', 'foo', a number) fall back to 'legend'; 'legend10' is valid",
    data: [tr('t0', { legend: 'legend1' }), tr('t1', { legend: 'foo' }), tr('t2', { legend: 'legend2' }), tr('t3', { legend: 'legend10' }), tr('t4', { legend: 7 }), tr('t5', { legend: 'legend10', visible: false })],
    layout: lay({ legend2: { visible: false }, legend10: { y: 0.3, bgcolor: '#eef' } }),
    clicks: [click('legend10', 0, 'dblclick'), click('legend', 0, 'dblclick')],
  },
  {
    name: 'multi-showlegend-false',
    note: 'layout.showlegend false removes every legend',
    data: [tr('a'), tr('b'), tr('c', { legend: 'legend2' })],
    layout: lay({ showlegend: false, legend2: { y: 0.2 } }),
  },
  {
    name: 'grouptitles-vertical',
    note: 'group titles in a vertical grouped legend: legend grouptitlefont, a per-trace font, a group without title, an ungrouped trace',
    data: [
      tr('a1', { legendgroup: 'a', legendgrouptitle: { text: 'Group A' } }),
      tr('a2', { legendgroup: 'a' }),
      gl('b1', { legendgroup: 'b' }),
      gl('b2', { legendgroup: 'b', legendgrouptitle: { text: 'Group B', font: { color: '#d62728', size: 15 } } }),
      tr('c1', { legendgroup: 'c' }),
      tr('loner'),
    ],
    layout: lay({ legend: { grouptitlefont: { size: 14, weight: 'bold' } } }),
    clicks: [click('legend', 0), click('legend', 0), click('legend', 3, 'dblclick'), click('legend', 3, 'dblclick'), click('legend', 1), click('legend', 2, 'dblclick'), click('legend', 0, 'dblclick')],
  },
  {
    name: 'grouptitles-reversed',
    note: "traceorder 'reversed+grouped' with legendrank: the title comes from the first-ranked trace with a title and stays on top; a two-line title",
    data: [
      tr('p1', { legendgroup: 'p', legendrank: 3 }),
      tr('p2', { legendgroup: 'p', legendrank: 1, legendgrouptitle: { text: 'Ranked<br>first' } }),
      tr('p3', { legendgroup: 'p', legendrank: 2, legendgrouptitle: { text: 'not used' } }),
      tr('q1', { legendgroup: 'q', legendrank: 0, legendgrouptitle: { text: 'Group Q' }, visible: 'legendonly' }),
      tr('q2', { legendgroup: 'q' }),
    ],
    layout: lay({ legend: { traceorder: 'reversed+grouped', tracegroupgap: 20 } }),
    clicks: [click('legend', 0), click('legend', 0), click('legend', 3, 'dblclick'), click('legend', 3, 'dblclick')],
  },
  {
    name: 'grouptitles-horizontal',
    note: 'horizontal grouped legend with group titles (column widths include the titles) and a legendwidth',
    data: [
      tr('x1', { legendgroup: 'x', legendgrouptitle: { text: 'Wide group title X' } }),
      tr('x2', { legendgroup: 'x' }),
      tr('y1', { legendgroup: 'y', legendgrouptitle: { text: 'Y' }, legendwidth: 120 }),
      tr('z1', { legendgroup: 'z', legendgrouptitle: { text: 'Group Z' } }),
      tr('z2', { legendgroup: 'z' }),
      tr('z3', { legendgroup: 'z' }),
    ],
    layout: lay({ legend: { orientation: 'h' } }),
    clicks: [click('legend', 0, 'dblclick'), click('legend', 3)],
  },
  {
    name: 'grouptitles-normal-order',
    note: "traceorder 'normal': a legendgrouptitle on an ungrouped trace goes on top of the whole legend; its clicks have no legendgroup",
    data: [tr('first'), tr('second', { legendgrouptitle: { text: 'All series' } }), tr('third')],
    layout: lay({ legend: { title: { text: 'Legend' } } }),
    clicks: [click('legend', 0), click('legend', 0, 'dblclick'), click('legend', 0, 'dblclick'), click('legend', 2)],
  },
  {
    name: 'grouptitles-toggleitem',
    note: "groupclick 'toggleitem': title rows get no toggle rect; valign top + indentation move title rows' layers too",
    data: [
      tr('m1', { legendgroup: 'm', legendgrouptitle: { text: 'Group M' } }),
      tr('m2', { legendgroup: 'm' }),
      tr('n1', { legendgroup: 'n', legendgrouptitle: { text: 'Group N<br>(two lines)' } }),
    ],
    layout: lay({ legend: { groupclick: 'toggleitem', valign: 'top', indentation: 10 } }),
    clicks: [click('legend', 0), click('legend', 1), click('legend', 2, 'dblclick')],
  },
  {
    name: 'grouptitles-multi-legend',
    note: 'group titles in legend2 (its own grouptitlefont); the same legendgroup in two legends: toggle crosses legends, isolation does not',
    data: [
      tr('g in legend', { legendgroup: 'g', legendgrouptitle: { text: 'G (legend 1)' } }),
      tr('h in legend', { legendgroup: 'h' }),
      tr('g in legend2', { legend: 'legend2', legendgroup: 'g', legendgrouptitle: { text: 'G (legend 2)' } }),
      tr('k in legend2', { legend: 'legend2', legendgroup: 'k', legendgrouptitle: { text: 'K' } }),
      tr('k2 in legend2', { legend: 'legend2', legendgroup: 'k' }),
    ],
    layout: lay({ legend2: { y: 0.45, grouptitlefont: { size: 16, color: '#1f77b4' }, title: { text: 'Second' } } }),
    clicks: [click('legend', 1), click('legend', 0), click('legend', 0), click('legend2', 2, 'dblclick'), click('legend2', 2, 'dblclick'), titleClick('legend2', 'dblclick'), titleClick('legend2', 'dblclick')],
  },
  {
    name: 'grouptitles-legendonly',
    note: 'a group whose traces are all legendonly dims its title; a legend whose traces are all legendonly dims its title',
    data: [
      tr('o1', { legendgroup: 'o', legendgrouptitle: { text: 'Off group' }, visible: 'legendonly' }),
      tr('o2', { legendgroup: 'o', visible: 'legendonly' }),
      tr('on1', { legendgroup: 'on', legendgrouptitle: { text: 'On group' } }),
      tr('l2a', { legend: 'legend2', visible: 'legendonly' }),
      tr('l2b', { legend: 'legend2', visible: 'legendonly' }),
    ],
    layout: lay({ legend2: { y: 0.3, title: { text: 'All hidden' } } }),
    clicks: [click('legend', 0), click('legend', 0), titleClick('legend2')],
  },
  {
    name: 'grouptitles-dblclick-toggleitem',
    note: "groupclick 'togglegroup' but groupdoubleclick 'toggleitem': a title click toggles its group, a title double click does nothing",
    data: [tr('d1', { legendgroup: 'd', legendgrouptitle: { text: 'Group D' } }), tr('d2', { legendgroup: 'd' }), tr('e1')],
    layout: lay({ legend: { groupdoubleclick: 'toggleitem' } }),
    clicks: [click('legend', 0), click('legend', 0), click('legend', 0, 'dblclick'), click('legend', 1, 'dblclick')],
  },
  {
    name: 'grouptitles-noop-click',
    note: "clicks that change nothing (a group title row without a legendgroup; a title double click with groupdoubleclick 'toggleitem') emit plotly_restyle but do not redraw: the legend keeps newPlot's position, drawn before the autoMargin settled",
    data: [tr('r1', { legendgrouptitle: { text: 'Title A' } }), tr('r2'), tr('r3')],
    layout: lay({ legend: { title: { text: 'Rev' }, groupdoubleclick: 'toggleitem' } }),
    clicks: [click('legend', 0), click('legend', 0, 'dblclick'), click('legend', 1), click('legend', 0)],
  },
  {
    name: 'grouptitles-noop-reversed',
    note: "traceorder 'reversed' with an ungrouped group title: its click changes nothing and does not redraw",
    data: [tr('r1', { legendgrouptitle: { text: 'Title A' } }), tr('r2'), tr('r3')],
    layout: lay({ legend: { title: { text: 'Rev' }, traceorder: 'reversed' } }),
    clicks: [click('legend', 0), click('legend', 0, 'dblclick'), click('legend', 0, 'dblclick')],
  },
  {
    name: 'multi-order',
    note: "legend ids follow the data after 'legend' (legend3 before legend2); each legend isolates only its own traces",
    data: [tr('c in legend3', { legend: 'legend3' }), tr('b in legend2', { legend: 'legend2' }), tr('a1'), tr('a2'), tr('c2 in legend3', { legend: 'legend3' })],
    layout: lay({ legend2: { y: 0.55 }, legend3: { y: 0.1 } }),
    clicks: [click('legend3', 1, 'dblclick'), click('legend2', 0), click('legend', 1, 'dblclick'), click('legend3', 1, 'dblclick')],
  },
  {
    name: 'multi-showlegend-true',
    note: 'layout.showlegend true shows every legend, even with one trace',
    data: [tr('solo'), tr('solo 2', { legend: 'legend2' })],
    layout: lay({ showlegend: true, legend2: { y: 0.4 } }),
    clicks: [click('legend', 0, 'dblclick'), click('legend2', 0, 'dblclick')],
  },
  {
    name: 'multi-colorbar',
    note: 'two legends and a colour bar push the right margin in one autoMargin pass',
    data: [
      tr('scaled', { mode: 'markers', marker: { color: [1, 2, 3, 4], colorscale: 'Viridis', showscale: true, colorbar: { x: 1.25 } } }),
      tr('line'),
      tr('other', { legend: 'legend2' }),
      tr('other 2', { legend: 'legend2' }),
    ],
    layout: lay({ legend2: { y: 0.3 } }),
    clicks: [click('legend2', 0, 'dblclick'), click('legend', 0)],
  },
  {
    name: 'multi-scroll',
    note: 'legend2 taller than its maxheight scrolls (wheel; the offset survives the redraw after a click); legend 1 does not',
    data: [tr('first'), tr('second'), ...Array.from({ length: 16 }, (_, i) => tr('series ' + (i + 1), { legend: 'legend2', mode: 'lines' }))],
    layout: lay({ legend2: { y: 0.6, maxheight: 120 } }),
    clicks: [click('legend2', 0, 'dblclick'), wheel('legend2', 45), click('legend2', 4, 'dblclick'), wheel('legend2', 2000), click('legend2', 15), wheel('legend', 30), click('legend', 1)],
  },
  {
    name: 'scroll-reset',
    note: 'a legend that stops scrolling forgets its offset (draw.js deletes _scrollY): wheel to the bottom, hide the horizontal colour bar (the plot grows, no scroll), show it again: the legend scrolls again from the top',
    data: [...lines(11), colorTrace('scaled')],
    layout: lay(),
    clicks: [wheel('legend', 2000), click('legend', 11), click('legend', 11)],
  },
  {
    name: 'scroll-clamp',
    note: 'the offset kept for the next draw is the one clamped to the new scroll range at draw time (draw.js scrollHandler), also between the two marginPushers passes',
    data: [...lines(16), colorTrace('scaled')],
    layout: lay(),
    clicks: [wheel('legend', 2000), click('legend', 16), click('legend', 16)],
  },
  {
    name: 'scroll-react-clamp',
    note: 'react to fewer traces and a thicker colour bar while scrolled: the first marginPushers pass draws at the old size and stores the offset clamped to its smaller scroll range, and marginPushersAgain starts from that',
    data: [...lines(16), colorTrace('scaled')],
    layout: lay(),
    clicks: [
      wheel('legend', 2000),
      react([...lines(10), tr('scaled', { mode: 'markers', marker: { color: [1, 2, 3, 4], colorscale: 'Viridis', showscale: true, colorbar: { orientation: 'h', thickness: 120 } } })]),
      wheel('legend', -20),
    ],
  },
  {
    name: 'multi-react-order',
    note: 'a legend that appears on a later plot call (react) is appended above the legends already drawn (Lib.ensureSingle); one that goes away and comes back is appended again',
    data: [tr('a'), tr('b in legend2', { legend: 'legend2' })],
    layout: lay(),
    clicks: [
      react([tr('a'), tr('a2'), tr('b in legend2', { legend: 'legend2' })]),
      click('legend', 0),
      click('legend2', 0),
      react([tr('a'), tr('b in legend2', { legend: 'legend2' })]),
      react([tr('a'), tr('a2'), tr('b in legend2', { legend: 'legend2' })]),
    ],
  },
  {
    name: 'tiny-single',
    note: "a 260x200 figure: plots.sanitizeMargins leaves the default margins alone (the plot area is 20px tall); the legend keeps Plotly's position",
    data: [tr('one'), tr('two'), tr('three')],
    layout: lay({ width: 260, height: 200 }),
    clicks: [click('legend', 0, 'dblclick'), click('legend', 0, 'dblclick')],
  },
  {
    name: 'tiny-multi-grouptitles',
    note: 'a 200x230 figure with a grouped legend with titles and a horizontal legend2',
    data: [
      tr('g1', { legendgroup: 'g', legendgrouptitle: { text: 'Group' } }),
      tr('g2', { legendgroup: 'g' }),
      tr('h1', { legend: 'legend2' }),
      tr('h2', { legend: 'legend2' }),
    ],
    layout: lay({ width: 200, height: 230, legend2: { orientation: 'h' } }),
    clicks: [click('legend', 0), click('legend2', 1, 'dblclick')],
  },
];

// ------------------------------------------------------------------ bundle Hyperplot's legend pipeline

const entry = [
  "export * from './overlay/legend';",
  "export { supplyLayoutDefaults, supplyTraceDefaults } from './layout/defaults';",
  "export { supplyColorscaleDefaults } from './layout/colorscale';",
  "export { usesMarkerScale } from './layout/defaults';",
  "export { colorbarDefaults, colorbarPushAt } from './overlay/colorbar';",
].join('\n');
const bundle = execFileSync(join(ROOT, 'node_modules/.bin/esbuild'), ['--bundle', '--format=iife', '--global-name=HP', '--loader=ts', '--log-level=warning'], {
  cwd: SRC,
  input: entry,
  maxBuffer: 64 << 20,
}).toString();

// ------------------------------------------------------------------ in-page helpers

function pageHelpers() {
  const LEGEND_RE = /^legend[0-9]*$/;
  const num = (v) => (v === null ? null : +v);
  const rect = (e) => (e ? { cls: e.getAttribute('class'), x: num(e.getAttribute('x')), y: num(e.getAttribute('y')), width: num(e.getAttribute('width')), height: num(e.getAttribute('height')) } : null);
  const legendOfNode = (n) => {
    for (let e = n; e; e = e.parentNode) if (e.getAttribute && LEGEND_RE.test(e.getAttribute('class') || '')) return e.getAttribute('class');
    return null;
  };
  /** The legend DOM below `layer` (the info layer), with clip rects looked up in `doc`. */
  window.legendDom = (layer) => {
    const out = { order: [], legends: {} };
    for (const g of layer.children) {
      const id = g.getAttribute('class') || '';
      if (g.tagName.toLowerCase() !== 'g' || !LEGEND_RE.test(id)) continue;
      out.order.push(id);
      const sb = g.querySelector(':scope > g.scrollbox');
      const clipRef = (sb.getAttribute('clip-path') || '').match(/#([^)'"]+)/);
      const clip = clipRef ? document.getElementById(clipRef[1]) : null;
      const titleEl = sb.querySelector(':scope > text');
      const titleToggle = sb.querySelector(':scope > rect');
      out.legends[id] = {
        attrs: { pointerEvents: g.getAttribute('pointer-events') },
        transform: g.getAttribute('transform'),
        bg: rect(g.querySelector(':scope > rect.bg')),
        bgStyle: g.querySelector(':scope > rect.bg').getAttribute('style'),
        clip: clip ? rect(clip.querySelector('rect')) : null,
        scrollbox: sb.getAttribute('transform'),
        scrollbar: rect(g.querySelector(':scope > rect.scrollbar')),
        title: titleEl
          ? { cls: titleEl.getAttribute('class'), x: titleEl.getAttribute('x'), y: titleEl.getAttribute('y'), opacity: titleEl.style.opacity, text: titleEl.getAttribute('data-unformatted'), style: titleEl.getAttribute('style') }
          : null,
        titleToggle: rect(titleToggle),
        groups: [...sb.querySelectorAll(':scope > g.groups')].map((gg) => ({
          transform: gg.getAttribute('transform'),
          items: [...gg.querySelectorAll(':scope > g.traces')].map((t) => {
            const text = t.querySelector(':scope > text');
            const layers = t.querySelector(':scope > g.layers');
            return {
              transform: t.getAttribute('transform'),
              opacity: t.style.opacity,
              text: { cls: text.getAttribute('class'), x: text.getAttribute('x'), y: text.getAttribute('y'), text: text.getAttribute('data-unformatted'), style: text.getAttribute('style') },
              layers: {
                transform: layers.getAttribute('transform'),
                opacity: layers.style.opacity,
                paths: [...layers.querySelectorAll('path')].map((p) => p.getAttribute('class').replace(' gradient_filled', '')),
              },
              toggle: rect(t.querySelector(':scope > rect')),
            };
          }),
        })),
      };
    }
    return out;
  };

  /**
   * plots.sanitizeMargins as Plotly writes it (only a negative plot size is
   * corrected, to width-1 / height-1). layout/defaults.ts still keeps a 64px
   * plot area instead (shared file; see the legends report), so the harness
   * re-applies Plotly's rule to the requested margins. A no-op for every
   * figure with a plot area of at least 64px.
   */
  function plotlySanitizeMargins(layout, fl) {
    const mi = layout.margin || {};
    const nn = (v, d) => (typeof v === 'number' && v >= 0 ? v : d);
    const m = { l: nn(mi.l, 80), r: nn(mi.r, 80), t: nn(mi.t, 100), b: nn(mi.b, 80) };
    if (fl.width - (m.l + m.r) < 0) {
      const c = (fl.width - 1) / (m.l + m.r);
      m.l = Math.floor(c * m.l);
      m.r = Math.floor(c * m.r);
    }
    if (fl.height - (m.t + m.b) < 0) {
      const c = (fl.height - 1) / (m.t + m.b);
      m.t = Math.floor(c * m.t);
      m.b = Math.floor(c * m.b);
    }
    Object.assign(fl.margin, m);
  }
  const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const LEGEND_KEYS = [
    '_id', 'visible', 'bgcolor', 'bordercolor', 'borderwidth', 'font', 'grouptitlefont', 'orientation', 'xref', 'yref', 'x', 'y', 'xanchor', 'yanchor', 'traceorder', 'tracegroupgap',
    'entrywidth', 'entrywidthmode', 'indentation', 'itemsizing', 'itemwidth', 'itemheight', 'itemclick', 'itemdoubleclick', 'groupclick', 'groupdoubleclick', 'maxheight', 'valign', 'title',
    'titleclick', 'titledoubleclick', '_width', '_height', '_effHeight', '_maxHeight', '_maxWidth', '_titleWidth', '_titleHeight',
  ];
  const visOf = (data) => data.map((t) => (t.visible === undefined ? 'unset' : t.visible));
  const vis = (v) => (v === undefined ? 'undefined' : v);
  const restyleArgs = (upd, idx) => [Object.fromEntries(Object.entries(upd).map(([k, v]) => [k, Array.isArray(v) ? v.map(vis) : vis(v)])), idx.map((i) => (i === undefined ? 'undefined' : i))];

  // ---------------------------------------------------------------- Plotly
  window.plotlyRun = async (fig) => {
    const gd = document.getElementById('gd');
    Plotly.purge(gd);
    window.__plEvents = [];
    window.__plLayout = fig.layout;
    await Plotly.newPlot(gd, JSON.parse(JSON.stringify(fig.data)), JSON.parse(JSON.stringify(fig.layout)));
    const ev = (name) => (e) => {
      const rec = { name };
      if (name === 'plotly_restyle') rec.args = restyleArgs(e[0], e[1]);
      else if (name.startsWith('plotly_legendtitle')) Object.assign(rec, { keys: Object.keys(e).sort(), legendId: e.legendId });
      else Object.assign(rec, { keys: Object.keys(e).sort(), curveNumber: e.curveNumber === undefined ? 'undefined' : e.curveNumber, expandedIndex: e.expandedIndex === undefined ? 'undefined' : e.expandedIndex, legend: legendOfNode(e.node) });
      window.__plEvents.push(rec);
    };
    for (const n of ['plotly_legendclick', 'plotly_legenddoubleclick', 'plotly_legendtitleclick', 'plotly_legendtitledoubleclick', 'plotly_restyle']) gd.on(n, ev(n));
    const fl = gd._fullLayout;
    const full = {};
    for (const id of fl._legends) {
      const l = fl[id];
      full[id] = l ? Object.fromEntries(LEGEND_KEYS.filter((k) => l[k] !== undefined).map((k) => [k, plain(l[k])])) : null;
    }
    return {
      showlegend: !!fl.showlegend,
      legends: fl._legends.slice(),
      size: plain(fl._size),
      full,
      fullData: gd._fullData.map((t) => plain({ index: t.index, name: t.name, visible: t.visible, showlegend: t.showlegend, legend: t.legend, legendgroup: t.legendgroup, legendgrouptitle: t.legendgrouptitle, legendrank: t.legendrank })),
      dom: window.legendDom(gd.querySelector('.infolayer')),
    };
  };
  window.plotlyReact = async (r) => {
    const gd = document.getElementById('gd');
    await Plotly.react(gd, JSON.parse(JSON.stringify(r.data)), JSON.parse(JSON.stringify(r.layout ?? window.__plLayout)));
  };
  window.plotlyState = () => ({ visible: visOf(document.getElementById('gd').data), events: window.__plEvents.splice(0) });

  // ---------------------------------------------------------------- Hyperplot
  const widths = new Map();
  let realMeasure = null;
  const measure = (text, font) => {
    if (!realMeasure) realMeasure = HP.createLegendMeasurer(document);
    const w = realMeasure(text, font);
    widths.set(text + '\u0000' + HP.legendTextStyle(font), w);
    return w;
  };
  const S = { fig: null, data: null, handles: [], clickState: { mouseDownTime: 0 }, scroll: {}, events: [], result: null, lastSize: null, cbPushes: new Map() };
  /**
   * One plot call. `replot`: a restyle after a legend click, which starts from
   * the previous call's final _size (Plotly relinks fullLayout._size); newPlot
   * starts from the requested margins.
   */
  function pipeline(replot) {
    const layout = S.fig.layout;
    const data = S.data;
    const fl = HP.supplyLayoutDefaults(layout, { width: W_, height: H_ });
    if (!window.__noSanitize) plotlySanitizeMargins(layout, fl);
    let colorCnt = 0;
    const fd = data.map((t, i) => {
      const full = HP.supplyTraceDefaults(t, i, fl, data.length, colorCnt);
      if (t.visible !== false) colorCnt++;
      return full;
    });
    // chart.ts resolveColorscales (data ranges straight from the input here)
    const colorscales = fd.map((t) => {
      if (t.type === 'heatmap') {
        const z = t._input.z.flat();
        return HP.supplyColorscaleDefaults(t._input, { prefix: 'z', dataMin: Math.min(...z), dataMax: Math.max(...z) });
      }
      if (HP.usesMarkerScale(t)) {
        const c = t._input.marker.color;
        return HP.supplyColorscaleDefaults(t._input.marker, { prefix: 'c', dataMin: Math.min(...c), dataMax: Math.max(...c) });
      }
      return null;
    });
    const traces = fd.map((t, i) => HP.legendTraceFromFull(t, colorscales[i]));
    const lg = HP.supplyLegendsDefaults({ layoutIn: layout, traces, font: fl.font, paper_bgcolor: fl.paper_bgcolor, uirevision: layout.uirevision });
    // chart.ts layoutColorbars: the colour bars push the margins in the legends' autoMargin pass
    const m = fl.margin;
    const base = { width: fl.width, height: fl.height, margin: m, _size: { l: m.l, r: m.r, t: m.t, b: m.b, w: fl.width - m.l - m.r, h: fl.height - m.t - m.b, p: m.pad }, separators: fl.separators, paper_bgcolor: fl.paper_bgcolor };
    const cbs = fd
      .map((t, i) => ({ t, i, cs: colorscales[i] }))
      .filter(({ t, cs }) => cs && cs.showscale && t.visible === true)
      .map(({ i, cs }) => ({ i, cs, cb: HP.colorbarDefaults(cs.colorbar, fl.font, { width: fl.width, height: fl.height, margin: m }) }));
    const others = (size) => {
      const pushes = [];
      const reserved = [];
      for (const c of cbs) {
        const r = HP.colorbarPushAt(base, c.cb, size, c.cs);
        // colour bar label widths are measured in the browser (estimateText): the fixture keeps the pushes
        S.cbPushes.set(c.i + '|' + JSON.stringify(size), { push: r.push, reserved: r.reserved });
        if (r.push) pushes.push(r.push);
        if (r.reserved) reserved.push(r.reserved);
      }
      return { pushes, reserved };
    };
    const res = HP.legendsAutoMargin({ width: fl.width, height: fl.height, margin: fl.margin }, lg.legends, traces, measure, {
      scrollY: S.scroll,
      initialSize: replot ? S.lastSize : undefined,
      others,
    });
    S.lastSize = res.size;
    return { fl, traces, lg, res };
  }
  function draw(replot = false) {
    const p = pipeline(replot);
    S.result = p;
    const layer = document.getElementById('hplayer');
    for (const h of S.handles) h.destroy();
    S.handles = HP.drawLegends(layer, p.res.layouts, {
      uid: 'hp',
      topdefs: document.getElementById('hpdefs'),
      defs: document.getElementById('hpdefs'),
      clickState: S.clickState,
      showTips: false,
      getTraces: () => S.result.traces,
      onLegendClick: (e) => void S.events.push({ name: 'plotly_legendclick', curveNumber: e.curveNumber === undefined ? 'undefined' : e.curveNumber, expandedIndex: e.expandedIndex === undefined ? 'undefined' : e.expandedIndex, legend: legendOfNode(e.node) }),
      onLegendDoubleClick: (e) => void S.events.push({ name: 'plotly_legenddoubleclick', curveNumber: e.curveNumber === undefined ? 'undefined' : e.curveNumber, expandedIndex: e.expandedIndex === undefined ? 'undefined' : e.expandedIndex, legend: legendOfNode(e.node) }),
      onTitleClick: (e) => void S.events.push({ name: 'plotly_legendtitleclick', legendId: e.legendId }),
      onTitleDoubleClick: (e) => void S.events.push({ name: 'plotly_legendtitledoubleclick', legendId: e.legendId }),
      onScroll: (y, id) => (S.scroll[id] = y),
      // chart.ts guiVisibility: _guiRestyle -> Plotly.restyle(gd, { visible }, indices), then a
      // redraw. An empty update (a group title row with 'toggleitem') is Plotly's
      // _guiRestyle(gd, {}, []): restyle reads [] as every trace. An update that restyles
      // no trace only emits plotly_restyle: Plotly does not replot then, so the legend
      // stays where it is. chart.ts needs both branches (see the legends report); this
      // emulates the wiring after integration.
      onVisibility: (u) => {
        const empty = !u.indices.length && !u.visible.length;
        S.events.push({ name: 'plotly_restyle', args: empty ? restyleArgs({}, S.data.map((_, i) => i)) : restyleArgs({ visible: u.visible }, u.indices) });
        if (HP.visibilityChangesNothing(u)) return;
        u.indices.forEach((i, k) => {
          if (S.data[i]) S.data[i].visible = u.visible[k];
        });
        draw(true);
      },
    });
  }
  let W_ = 700;
  let H_ = 450;
  window.ourRun = (fig) => {
    S.fig = fig;
    S.data = JSON.parse(JSON.stringify(fig.data));
    S.clickState = { mouseDownTime: 0 };
    S.scroll = {};
    S.lastSize = null;
    S.cbPushes = new Map();
    S.events = [];
    W_ = fig.layout.width;
    H_ = fig.layout.height;
    widths.clear();
    // newPlot: chart.ts makes a new chart (a fresh legend layer), Plotly purges the graph div
    for (const h of S.handles) h.destroy();
    S.handles = [];
    const defs = document.getElementById('hpdefs');
    HP.removeLegends(document.getElementById('hplayer'), { uid: 'hp', topdefs: defs, defs });
    draw();
    const { fl, lg, res } = S.result;
    const full = {};
    // a hidden legend is null in byId; Plotly's { visible: false, font, bgcolor, bordercolor } is in `hidden`
    for (const id of lg.ids) full[id] = lg.byId[id] ?? lg.hidden[id] ?? null;
    return {
      showlegend: lg.showlegend,
      legends: lg.ids,
      size: res.size,
      full: plain(full),
      layouts: res.layouts.map((l) => l && { id: l.legend._id, width: l.width, height: l.height, effHeight: l.effHeight, maxHeight: l.maxHeight, maxWidth: l.maxWidth, titleWidth: l.titleWidth, titleHeight: l.titleHeight }),
      dom: window.legendDom(document.getElementById('hplayer')),
      margin: plain(fl.margin),
    };
  };
  // Plotly.react: new data (and layout), then a plot call that starts from the previous final size
  window.ourReact = (r) => {
    S.data = JSON.parse(JSON.stringify(r.data));
    if (r.layout) S.fig = { ...S.fig, layout: r.layout };
    draw(true);
  };
  window.ourWidths = () => [...widths.entries()].map(([k, w]) => [...k.split('\u0000'), w]);
  window.ourColorbarPushes = () => [...S.cbPushes.entries()];
  window.ourState = () => ({ visible: visOf(S.data), events: S.events.splice(0) });

  /**
   * Centre-left point of a toggle rect (item `k` of legend `id`, or its title)
   * under `rootSel`; for a wheel action the centre of the legend's bg rect.
   */
  window.targetPoint = (rootSel, a) => {
    const root = document.querySelector(rootSel);
    const g = [...root.children].find((c) => c.getAttribute('class') === a.legend);
    if (!g) return { missing: 'legend' };
    let r;
    if (a.wheel !== undefined) {
      const b = g.querySelector(':scope > rect.bg').getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }
    if (a.title) r = g.querySelector(':scope > g.scrollbox > rect');
    else {
      const t = g.querySelectorAll('g.traces')[a.item];
      if (!t) return { missing: 'item' };
      r = t.querySelector(':scope > rect');
    }
    if (!r) return { missing: 'toggle' };
    const b = r.getBoundingClientRect();
    return { x: b.left + Math.min(20, b.width / 2), y: b.top + b.height / 2 };
  };
}

// ------------------------------------------------------------------ run

function diff(a, b, path = '', out = []) {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: length ${a.length} vs plotly ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out);
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], path ? `${path}.${k}` : k, out);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${path}: ${JSON.stringify(a)} vs plotly ${JSON.stringify(b)}`);
  return out;
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
await page.setContent(
  '<div id="gd" style="position:absolute;left:0;top:0;width:700px;height:450px"></div>' +
    '<div style="position:absolute;left:0;top:480px"><svg id="hpsvg" width="700" height="450"><defs id="hpdefs"></defs><g class="infolayer" id="hplayer"></g></svg></div>',
);
await page.addScriptTag({ path: PLOTLY });
await page.addScriptTag({ content: bundle });
await page.addScriptTag({ content: `(${pageHelpers.toString()})();` });
// NO_SANITIZE=1: use layout/defaults.ts margins as they are (shows the sanitizeMargins difference)
if (process.env.NO_SANITIZE) await page.evaluate(() => (window.__noSanitize = true));

const settle = (ms) => page.waitForTimeout(ms);
async function act(rootSel, a) {
  if (a.react) {
    await page.evaluate(([s, r]) => (s.startsWith('#gd') ? window.plotlyReact(r) : window.ourReact(r)), [rootSel, a.react]);
    await settle(300);
    return null;
  }
  const p = await page.evaluate(([s, x]) => window.targetPoint(s, x), [rootSel, a]);
  if (p.missing) return p.missing;
  await page.mouse.move(p.x, p.y);
  if (a.wheel !== undefined) {
    await page.mouse.wheel(0, a.wheel);
    await settle(300);
    return null;
  }
  if (a.kind === 'dblclick') await page.mouse.dblclick(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
  await settle(700);
  return null;
}
const plotlyDom = () => page.evaluate(() => window.legendDom(document.querySelector('#gd .infolayer')));
const ourDom = () => page.evaluate(() => window.legendDom(document.getElementById('hplayer')));
/** What the fixture keeps of the legend DOM after an action: scroll state and opacities. */
const summary = (dom) =>
  Object.fromEntries(
    dom.order.map((id) => {
      const l = dom.legends[id];
      return [
        id,
        {
          transform: l.transform,
          scrollbox: l.scrollbox,
          scrollbar: l.scrollbar && { y: l.scrollbar.y, height: l.scrollbar.height },
          clipY: l.clip && l.clip.y,
          title: l.title && l.title.opacity,
          items: l.groups.flatMap((g) => g.items.map((it) => it.opacity)),
        },
      ];
    }),
  );

if (write) mkdirSync(OUT, { recursive: true });
let totalDiffs = 0;
let written = 0;
for (const fig of FIGURES) {
  if (only && !new RegExp(only).test(fig.name)) continue;
  const plotly = await page.evaluate((f) => window.plotlyRun(f), fig);
  const ours = await page.evaluate((f) => window.ourRun(f), fig);

  // our pipeline vs Plotly: defaults, margins, per-legend sizes, DOM
  const diffs = [];
  diffs.push(...diff({ showlegend: ours.showlegend, legends: ours.legends, size: ours.size }, { showlegend: plotly.showlegend, legends: plotly.legends, size: plotly.size }));
  for (const id of plotly.legends) {
    const pf = plotly.full[id];
    const of = ours.full[id];
    if (!pf || !of) {
      if (!!pf !== !!of) diffs.push(`full.${id}: ${JSON.stringify(of)} vs plotly ${JSON.stringify(pf)}`);
      continue;
    }
    const pick = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_') || k === '_id'));
    diffs.push(...diff(pick(of), pick(pf), `full.${id}`));
    const ol = ours.layouts.find((l) => l && l.id === id);
    if (ol) {
      diffs.push(
        ...diff(
          { _width: ol.width, _height: ol.height, _effHeight: ol.effHeight, _maxHeight: ol.maxHeight, _maxWidth: ol.maxWidth, _titleWidth: ol.titleWidth, _titleHeight: ol.titleHeight },
          { _width: pf._width, _height: pf._height, _effHeight: pf._effHeight, _maxHeight: pf._maxHeight, _maxWidth: pf._maxWidth, _titleWidth: pf._titleWidth, _titleHeight: pf._titleHeight },
          `layout.${id}`,
        ),
      );
    }
  }
  diffs.push(...diff(ours.dom, plotly.dom, 'dom'));

  // clicks and wheels: the same real mouse actions on both, then visibility, events and the whole legend DOM
  const clicks = [];
  const clickDiffs = [];
  for (const a of fig.clicks ?? []) {
    const pm = await act('#gd .infolayer', a);
    const ps = await page.evaluate(() => window.plotlyState());
    const pd = await plotlyDom();
    const om = await act('#hplayer', a);
    const os = await page.evaluate(() => window.ourState());
    const od = await ourDom();
    clicks.push({ action: a, ...(pm ? { missing: pm } : {}), visible: ps.visible, events: ps.events, order: pd.order, after: summary(pd) });
    const tag = JSON.stringify(a);
    if (pm !== om) clickDiffs.push(`${tag}: target ${om} vs plotly ${pm}`);
    const strip = (evs) => evs.map(({ keys, ...e }) => e);
    clickDiffs.push(...diff({ visible: os.visible, events: strip(os.events) }, { visible: ps.visible, events: strip(ps.events) }, tag));
    clickDiffs.push(...diff(od, pd, `${tag} dom`));
  }
  const widths = await page.evaluate(() => window.ourWidths());
  const colorbarPushes = await page.evaluate(() => window.ourColorbarPushes());
  const n = diffs.length + clickDiffs.length;
  totalDiffs += n;
  console.log(`${fig.name.padEnd(32)} ${n ? n + ' difference(s)' : 'identical'} (${(fig.clicks ?? []).length} actions)`);
  for (const d of [...diffs, ...clickDiffs].slice(0, 12)) console.log('    ' + d);

  if (write) {
    const fixture = { name: fig.name, note: fig.note, data: fig.data, layout: fig.layout, widths, ...(colorbarPushes.length ? { colorbarPushes } : {}), plotly, clicks };
    writeFileSync(join(OUT, fig.name + '.json'), JSON.stringify(fixture, null, 1) + '\n');
    written++;
  }
}
console.log(`\n${totalDiffs} difference(s) vs Plotly${write ? `; wrote ${written} fixture(s) to ${OUT}` : ''}`);
await browser.close();
process.exitCode = totalDiffs ? 1 : 0;

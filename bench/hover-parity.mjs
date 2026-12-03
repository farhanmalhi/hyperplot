// Hover-label parity: hover the same point with real mouse input in Plotly
// and Hyperplot, then pixel-diff the charts (label box, colours, text).
// usage: node hover-parity.mjs <outdir>   (bench dev server on :5199)
import { launch } from './browser.mjs';
import { execFileSync } from 'node:child_process';

const out = process.argv[2] ?? '.';
const xs = [1, 2, 3, 4, 5, 6];
const ys = [3, 1, 4, 1, 5, 9];
const cases = {
  single: { data: [{ type: 'scattergl', mode: 'markers', x: xs, y: ys }], target: { trace: 0, index: 2 } },
  names: {
    data: [
      { type: 'scattergl', mode: 'markers', x: xs, y: ys, name: 'lots' },
      { type: 'scattergl', mode: 'lines+markers', x: xs, y: ys.map((v) => v + 0.5), name: 'a much longer trace name' },
    ],
    layout: { showlegend: false },
    target: { trace: 1, index: 2 },
  },
  'right-edge': { data: [{ type: 'scattergl', mode: 'markers', x: xs, y: ys, name: 'edge' }, { type: 'scattergl', mode: 'markers', x: [1], y: [0] }], layout: { showlegend: false }, target: { trace: 0, index: 5 } },
  translucent: { data: [{ type: 'scattergl', mode: 'markers', x: xs, y: ys, marker: { color: 'rgba(214,39,40,0.15)', size: 14 } }], target: { trace: 0, index: 3 } },
  lines: { data: [{ type: 'scattergl', mode: 'lines', x: xs, y: ys, line: { color: '#2ca02c' } }], target: { trace: 0, index: 4 } },
  template: {
    data: [{
      type: 'scattergl', mode: 'markers', x: xs, y: ys.map((v) => v * 1234.5), customdata: ['W01', 'W02', 'W03', 'W04', 'W05', 'W06'], name: 'yield',
      hovertemplate: '<b>%{customdata}</b><br>x = %{x:.2f}<br>y = %{y:$,.0f}<extra>lot %{pointNumber}</extra>',
    }],
    target: { trace: 0, index: 2 },
  },
  'template-noextra': {
    data: [{ type: 'scattergl', mode: 'markers', x: xs, y: ys, hovertemplate: 'Vth: %{y:.3f} V<sup>2</sup><extra></extra>' }],
    target: { trace: 0, index: 1 },
  },
  'template-array': {
    data: [{ type: 'scattergl', mode: 'markers', x: xs, y: ys, name: 'per point', hovertemplate: xs.map((x) => `point ${x}: %{y}`) }, { type: 'scattergl', mode: 'markers', x: [1], y: [0] }],
    layout: { showlegend: false },
    target: { trace: 0, index: 4 },
  },
  'template-top': {
    data: [{ type: 'scattergl', mode: 'markers', x: xs, y: ys, hovertemplate: 'one<br>two<br>three<br>four<br>five<br>six<extra>name</extra>' }],
    layout: { margin: { t: 10 } },
    target: { trace: 0, index: 5 },
  },
  hoverformat: { data: [{ type: 'scattergl', mode: 'markers', x: xs.map((v) => v / 3), y: ys.map((v) => v / 7), xhoverformat: '.1%', yhoverformat: '.4f' }], target: { trace: 0, index: 2 } },
  log: { data: [{ type: 'scattergl', mode: 'markers', x: xs, y: [0.02, 3, 450, 12000, 7e5, 9e6] }], layout: { yaxis: { type: 'log' } }, target: { trace: 0, index: 3 } },
  category: { data: [{ type: 'scattergl', mode: 'markers', x: ['W01-A', 'W01-B', 'W02-A', 'W03-C'], y: [92, 88, 95, 91] }], target: { trace: 0, index: 1 } },
  date: { data: [{ type: 'scattergl', mode: 'lines+markers', x: ['2026-01-01 08:00', '2026-01-02 09:30', '2026-01-03', '2026-01-04'], y: [10, 12, 9, 14] }], target: { trace: 0, index: 1 } },
  colorscale: { data: [{ type: 'scattergl', mode: 'markers', x: xs, y: ys, marker: { color: [1, 2, 3, 4, 5, 6], colorscale: 'Viridis', size: 12 } }], target: { trace: 0, index: 4 } },
  heatmap: { data: [{ type: 'heatmap', z: [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]] }], targetXY: { x: 1, y: 1 } },
  'heatmap-uneven': { data: [{ type: 'heatmap', z: [[1, 2, 3], [4, 5, 6]], x: [0, 1, 5], y: [0, 3] }], targetXY: { x: 1, y: 0 } },
  'heatmap-template': {
    data: [{ type: 'heatmap', z: [[1.25, 2.5], [3.75, 5]], hovertemplate: 'z = %{z:.1f}<br>at (%{x}, %{y})<extra>wafer</extra>' }],
    targetXY: { x: 0, y: 1 },
  },
};

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
let worst = 0;
for (const [name, c] of Object.entries(cases)) {
  if (only && !only.test(name)) continue;
  const layout = { width: 700, height: 450, ...(c.layout ?? {}) };
  const files = {};
  for (const lib of ['hyperplot', 'plotly']) {
    await page.mouse.move(1, 1);
    const engine = await page.evaluate(([lib, d, l]) => window.__bench.figure(lib, d, l), [lib, c.data, layout]);
    await page.waitForTimeout(300);
    const p = await page.evaluate(([t, xy]) => {
      const gd = window.__bench.gd();
      const fl = gd._fullLayout;
      const r = gd.getBoundingClientRect();
      let x, y;
      if (xy) ({ x, y } = xy);
      else {
        const tr = gd.data[t.trace];
        x = fl.xaxis.d2l(tr.x[t.index]);
        y = fl.yaxis.d2l(tr.y[t.index]);
      }
      return { x: r.left + fl.xaxis._offset + fl.xaxis.l2p(x), y: r.top + fl.yaxis._offset + fl.yaxis.l2p(y) };
    }, [c.target, c.targetXY]);
    await page.mouse.move(p.x - 30, p.y + 20);
    await page.waitForTimeout(80);
    await page.mouse.move(p.x + 0.5, p.y + 0.5);
    await page.waitForTimeout(350);
    files[lib] = `${out}/hover-${name}-${lib}.png`;
    await page.locator('#gd').screenshot({ path: files[lib] });
    if (lib === 'hyperplot' && engine !== 'gpu') console.log(`${name}: hyperplot fell back (${engine})`);
  }
  const r = execFileSync('node', ['diff.mjs', files.hyperplot, files.plotly, `${out}/hover-${name}-diff.png`]).toString().trim();
  worst = Math.max(worst, JSON.parse(r).percent);
  console.log(name.padEnd(18), r);
}
console.log(`\nworst: ${worst}%`);
await browser.close();

// Render small figures with both libraries and pixel-diff them.
// usage: node parity.mjs <outdir>
import { launch } from './browser.mjs';
import { execFileSync } from 'node:child_process';

const out = process.argv[2] ?? '.';
const cases = {
  titles: {
    data: [{ type: 'scatter', mode: 'lines+markers', x: [1, 2, 3, 4, 5, 6], y: [3, 1, 4, 1, 5, 9] }],
    layout: { width: 700, height: 450, title: { text: 'Yield by lot' }, xaxis: { title: { text: 'Lot index' } }, yaxis: { title: { text: 'Yield (%)' } } },
  },
  styled: {
    data: [{ type: 'scattergl', mode: 'markers', x: [0, 1e6, 2e6, 3e6], y: [-2e-3, 5e-3, 1e-3, 8e-3], marker: { size: 12, color: '#d62728', opacity: 0.6 } }],
    layout: { width: 700, height: 450, plot_bgcolor: '#f4f4f8', xaxis: { showline: true, ticks: 'outside', zeroline: false }, yaxis: { gridcolor: '#ccc' } },
  },
  lines: {
    data: [{ type: 'scattergl', mode: 'lines', y: Array.from({ length: 400 }, (_, i) => Math.sin(i / 20) * (i % 50 === 0 ? null ?? 1 : 1)), line: { width: 3, color: 'rgb(44,160,44)' } }],
    layout: { width: 700, height: 450, xaxis: { range: [50, 300] } },
  },
};
const hourly = Array.from({ length: 240 }, (_, i) => new Date(Date.UTC(2026, 10, 1, i)).toISOString().slice(0, 19).replace('T', ' '));
const daily = Array.from({ length: 1500 }, (_, i) => new Date(Date.UTC(2022, 0, 1) + i * 86400000).toISOString().slice(0, 10));
cases['dates-hourly'] = {
  data: [{ type: 'scattergl', mode: 'lines', x: hourly, y: hourly.map((_, i) => Math.sin(i / 12) * 10 + i / 20) }],
  layout: { width: 700, height: 450, title: { text: 'Tool temperature' } },
};
cases['dates-years'] = {
  data: [{ type: 'scatter', mode: 'markers', x: daily, y: daily.map((_, i) => Math.cos(i / 90) * 3) }],
  layout: { width: 700, height: 450 },
};
cases['dates-ms'] = {
  data: [{ type: 'scattergl', mode: 'lines+markers', x: Array.from({ length: 50 }, (_, i) => Date.UTC(2026, 11, 2, 9) + i * 60000), y: Array.from({ length: 50 }, (_, i) => (i * 37) % 11) }],
  layout: { width: 700, height: 450, xaxis: { type: 'date' } },
};
// wafer map: 120x120 dies, gaps (null) outside the wafer circle
const N = 120;
const wafer = Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, c) => {
  const dx = c - N / 2 + 0.5, dy = r - N / 2 + 0.5;
  return dx * dx + dy * dy > (N / 2) ** 2 ? null : Math.round(80 + 20 * Math.sin(c / 9) * Math.cos(r / 11) - (dx * dx + dy * dy) / 400);
}));
cases['wafer-heatmap'] = {
  data: [{ type: 'heatmap', z: wafer, colorscale: 'Viridis', colorbar: { title: { text: 'Yield %' } } }],
  layout: { width: 700, height: 600, title: { text: 'Wafer W12 yield' } },
};
cases['heatmap-smooth'] = {
  data: [{ type: 'heatmap', z: [[1, 2, 3, 4], [2, 4, 6, 8], [3, 6, 9, 12]], x: [0, 1, 3, 7], y: ['a', 'b', 'c'].map((_, i) => i * 10), zsmooth: 'best' }],
  layout: { width: 700, height: 450 },
};
const px = Array.from({ length: 400 }, (_, i) => Math.cos(i * 0.7) * (i / 40));
cases['scatter-colorscale'] = {
  data: [{ type: 'scattergl', mode: 'markers', x: px, y: px.map((v, i) => Math.sin(i * 0.7) * (i / 40)), marker: { color: px.map((_, i) => i), colorscale: 'Viridis', showscale: true, size: 8 } }],
  layout: { width: 700, height: 450 },
};
const decades = Array.from({ length: 300 }, (_, i) => 10 ** (i / 60));
cases['log-y'] = {
  data: [{ type: 'scattergl', mode: 'lines+markers', x: decades.map((_, i) => i), y: decades.map((v, i) => v * (1 + 0.3 * Math.sin(i / 7))), marker: { size: 5 } }],
  layout: { width: 700, height: 450, yaxis: { type: 'log' } },
};
cases['log-x'] = {
  data: [{ type: 'scattergl', mode: 'markers', x: [0, -1, 0.2, 0.5, 2, 7, 30, 90, 400, 1200], y: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], marker: { size: 9 } }],
  layout: { width: 700, height: 450, xaxis: { type: 'log', exponentformat: 'power' } },
};
const lots = ['W01-A', 'W01-B', 'W02-A', 'W03-C', 'W05-A', 'W08-B', 'W13-A', 'W21-C'];
cases['category'] = {
  data: [
    { type: 'scattergl', mode: 'markers', x: lots, y: lots.map((_, i) => 90 + Math.sin(i) * 5), marker: { size: 10 } },
    { type: 'scattergl', mode: 'lines', x: ['W02-A', 'W99-Z', 'W01-A'], y: [85, 88, 92] },
  ],
  layout: { width: 700, height: 450, showlegend: false, xaxis: { categoryorder: 'category descending' } },
};
const longNames = Array.from({ length: 24 }, (_, i) => `Probe card ${String(i + 1).padStart(2, '0')} site`);
cases['category-rotated'] = {
  data: [{ type: 'scattergl', mode: 'markers', x: longNames, y: longNames.map((_, i) => (i * 37) % 11), marker: { size: 8 } }],
  layout: { width: 700, height: 450 },
};
const xs6 = [1, 2, 3, 4, 5, 6];
const three = [
  { type: 'scattergl', mode: 'markers', x: xs6, y: [3, 1, 4, 1, 5, 9], name: 'Lot A' },
  { type: 'scattergl', mode: 'lines', x: xs6, y: [2, 7, 1, 8, 2, 8], name: 'Lot B (reference)' },
  { type: 'scatter', mode: 'lines+markers', x: xs6, y: [5, 3, 5, 6, 2, 4], name: 'Lot C' },
];
cases['legend'] = { data: three, layout: { width: 700, height: 450 } };
cases['legend-h'] = { data: three, layout: { width: 700, height: 450, legend: { orientation: 'h', title: { text: 'Lots' } } } };
cases['legend-inside'] = {
  data: three,
  layout: { width: 700, height: 450, legend: { x: 0.02, y: 0.98, bgcolor: 'rgba(255,255,255,0.8)', bordercolor: '#888', borderwidth: 1, font: { size: 11 } } },
};
cases['legend-legendonly'] = { data: [three[0], { ...three[1], visible: 'legendonly' }, three[2]], layout: { width: 700, height: 450 } };
cases['legend-colorbar'] = {
  data: [
    { type: 'scattergl', mode: 'markers', x: xs6, y: [3, 1, 4, 1, 5, 9], name: 'scaled', marker: { color: xs6, colorscale: 'Viridis', showscale: true, size: 10 } },
    { type: 'scattergl', mode: 'lines', x: xs6, y: [2, 7, 1, 8, 2, 8], name: 'line' },
  ],
  layout: { width: 700, height: 450 },
};
cases['legend-heatmap'] = {
  data: [
    { type: 'heatmap', z: [[1, 2, 3], [3, 2, 1]], showlegend: true, name: 'die map', showscale: false },
    { type: 'scattergl', mode: 'markers', x: [0, 1, 2], y: [0, 1, 0], name: 'defects', marker: { color: 'red', size: 10 } },
  ],
  layout: { width: 700, height: 450 },
};
const HOVER = process.env.HOVER === '1';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
for (const [name, fig] of Object.entries(cases)) {
  if (only && !only.test(name)) continue;
  const files = {};
  for (const lib of ['hyperplot', 'plotly']) {
    const engine = await page.evaluate(([lib, d, l]) => window.__bench.figure(lib, d, l), [lib, fig.data, fig.layout]);
    await page.waitForTimeout(300);
    if (HOVER) {
      // hover the top-left plot corner (no data there) so the modebar shows
      const r = await page.evaluate(() => window.__bench.plotRect());
      await page.mouse.move(r.x + 3, r.y + 3);
      await page.waitForTimeout(400);
    } else await page.mouse.move(1, 1);
    files[lib] = `${out}/parity-${name}${HOVER ? '-hover' : ''}-${lib}.png`;
    await page.locator('#gd').screenshot({ path: files[lib] });
    if (lib === 'hyperplot' && engine !== 'gpu') console.log(`${name}: hyperplot fell back (${engine})`);
  }
  const r = execFileSync('node', ['diff.mjs', files.hyperplot, files.plotly, `${out}/parity-${name}${HOVER ? '-hover' : ''}-diff.png`]).toString().trim();
  console.log(name.padEnd(8), r);
}
await browser.close();

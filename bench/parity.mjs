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

// single-subplot paint-order fixes (S1): Plotly paints a later heatmap below an earlier scatter, and scattergl above every SVG trace
cases['heatmap-order'] = {
  data: [
    { type: 'scatter', mode: 'markers', x: [0.5, 1, 1.5], y: [0.5, 1, 1.5], marker: { size: 16, color: '#d62728' } },
    { type: 'heatmap', z: [[1, 2], [3, 4]], showscale: false },
  ],
  layout: { width: 700, height: 450 },
};
cases['gl-over-svg'] = {
  data: [
    { type: 'scattergl', mode: 'markers', x: [2, 3], y: [2, 3], marker: { size: 24, color: '#d62728' } },
    { type: 'scatter', mode: 'markers', x: [2, 3], y: [2, 3], marker: { size: 24, color: '#1f77b4' } },
  ],
  layout: { width: 700, height: 450, showlegend: false },
};

// ---- multi-subplot (config flag until the capability flip, step S11)
const SP = { hyperplot: { experimentalSubplots: true } };
const lin = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const lcg = (s) => () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
const r7 = lcg(7);
const blobX = lin(300000, () => r7() + r7() + r7()), blobY = lin(300000, () => r7() + r7() + r7());
const off = { showgrid: false, zeroline: false, showticklabels: false, ticks: '' };
const axesOff = (names) => Object.fromEntries(names.map((k) => [k, off]));

// S2: traces only (axes off): four subplots of a 2x2 grid, every trace kind the engine accelerates
cases['sp-traces-only'] = {
  config: SP,
  data: [
    { type: 'scattergl', mode: 'lines', x: lin(200, (i) => i), y: lin(200, (i) => Math.sin(i / 15)) },
    { type: 'scattergl', mode: 'markers', x: lin(400, (i) => Math.cos(i * 0.7) * (i / 40)), y: lin(400, (i) => Math.sin(i * 0.7) * (i / 40)), marker: { color: lin(400, (i) => i), colorscale: 'Viridis', size: 6 }, xaxis: 'x2', yaxis: 'y2' },
    { type: 'scattergl', mode: 'markers', x: blobX, y: blobY, marker: { size: 3, color: 'rgba(31,119,180,0.25)' }, xaxis: 'x3', yaxis: 'y3' },
    { type: 'heatmap', z: [[1, 2, 3], [3, 2, 1], [2, 3, 1]], showscale: false, xaxis: 'x4', yaxis: 'y4' },
  ],
  layout: {
    width: 700, height: 450, showlegend: false, grid: { rows: 2, columns: 2, pattern: 'independent' },
    ...axesOff(['xaxis', 'xaxis2', 'xaxis3', 'xaxis4', 'yaxis', 'yaxis2', 'yaxis3', 'yaxis4']),
  },
};

// the same figure with an opaque blob: the 300k translucent markers of sp-traces-only differ from Plotly's regl markers by
// anti-aliasing noise at the sparse edge of the cloud, as they do in a single subplot (that is not a subplot effect)
cases['sp-traces-only-opaque'] = {
  ...cases['sp-traces-only'],
  data: cases['sp-traces-only'].data.map((t) => (t.xaxis === 'x3' ? { ...t, marker: { size: 3, color: '#1f77b4' } } : t)),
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
    const engine = await page.evaluate(([lib, d, l, c]) => window.__bench.figure(lib, d, l, c), [lib, fig.data, fig.layout, fig.config ?? {}]);
    await page.waitForTimeout(300);
    if (HOVER) {
      // hover the top-left plot corner (no data there) so the modebar shows
      const r = await page.evaluate(() => window.__bench.plotRect());
      await page.mouse.move(r.x + 3, r.y + 3);
      await page.waitForTimeout(400);
    } else await page.mouse.move(1, 1);
    files[lib] = `${out}/parity-${name}${HOVER ? '-hover' : ''}-${lib}.png`;
    await page.locator('#gd').screenshot({ path: files[lib] });
    if (lib === 'hyperplot' && fig.expect === 'fallback') console.log(`${name}: ${engine === 'plotly' ? 'ok (fell back)' : `FAIL (expected a fallback, got ${engine})`}`);
    else if (lib === 'hyperplot' && engine !== 'gpu') console.log(`${name}: hyperplot fell back (${engine})`);
  }
  const r = execFileSync('node', ['diff.mjs', files.hyperplot, files.plotly, `${out}/parity-${name}${HOVER ? '-hover' : ''}-diff.png`]).toString().trim();
  console.log(name.padEnd(8), r);
}
await browser.close();

// Render small figures with both libraries and pixel-diff them.
// usage: node parity.mjs <outdir>
import { chromium } from 'playwright';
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
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);
for (const [name, fig] of Object.entries(cases)) {
  const files = {};
  for (const lib of ['hyperplot', 'plotly']) {
    const engine = await page.evaluate(([lib, d, l]) => window.__bench.figure(lib, d, l), [lib, fig.data, fig.layout]);
    await page.waitForTimeout(300);
    files[lib] = `${out}/parity-${name}-${lib}.png`;
    await page.locator('#gd').screenshot({ path: files[lib] });
    if (lib === 'hyperplot' && engine !== 'gpu') console.log(`${name}: hyperplot fell back (${engine})`);
  }
  const r = execFileSync('node', ['diff.mjs', files.hyperplot, files.plotly, `${out}/parity-${name}-diff.png`]).toString().trim();
  console.log(name.padEnd(8), r);
}
await browser.close();

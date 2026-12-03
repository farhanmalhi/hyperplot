// Modebar buttons and toImage export, checked against Plotly.
// usage: node check-modebar.mjs <outdir>
import { launch } from './browser.mjs';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const out = process.argv[2] ?? '.';
const fig = {
  data: [{ type: 'scattergl', mode: 'markers', x: [1, 2, 3, 4, 5, 6], y: [3, 1, 4, 1, 5, 9] }],
  layout: { width: 700, height: 450, title: { text: 'Export check' }, xaxis: { title: { text: 'Lot' } } },
};
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(m.text()); });
page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__libs);
const result = {};
for (const lib of ['hyperplot', 'plotly']) {
  const url = await page.evaluate(async ([lib, fig]) => {
    await window.__bench.figure(lib, fig.data, fig.layout);
    return window.__libs[lib].toImage(window.__bench.gd(), { format: 'png', scale: 2 });
  }, [lib, fig]);
  const file = `${out}/export-${lib}.png`;
  writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
}
result.exportDiff = JSON.parse(execFileSync('node', ['diff.mjs', `${out}/export-hyperplot.png`, `${out}/export-plotly.png`, `${out}/export-diff.png`]).toString());

// buttons (hyperplot)
await page.evaluate(([fig]) => window.__bench.figure('hyperplot', fig.data, fig.layout), [fig]);
await page.evaluate(() => {
  window.__ev = [];
  window.__bench.gd().on('plotly_relayout', (e) => window.__ev.push(e));
});
const r = await page.evaluate(() => window.__bench.plotRect());
const click = async (title) => {
  await page.mouse.move(r.x + 5, r.y + 5);
  await page.waitForTimeout(150);
  await page.locator(`.modebar-btn[data-title="${title}"]`).click();
  await page.waitForTimeout(250);
};
const range = () => page.evaluate(() => window.__bench.gd().layout.xaxis.range.map((v) => +v.toFixed(3)));
const before = await range();
await click('Zoom in');
const zoomed = await range();
await click('Pan');
const dragmode = await page.evaluate(() => ({ layout: window.__bench.gd().layout.dragmode, active: document.querySelector('.modebar-btn[data-title="Pan"]').classList.contains('active') }));
await click('Autoscale');
const auto = await range();
await click('Box Select');
// the fallback loads Plotly lazily the first time; wait for the handover
await page.waitForFunction(() => window.__bench.gd()._hyperplotEngine === 'plotly' && window.__bench.gd()._fullLayout, null, { timeout: 15000 }).catch(() => {});
const afterSelect = await page.evaluate(() => ({ engine: window.__bench.gd()._hyperplotEngine, dragmode: window.__bench.gd()._fullLayout?.dragmode }));
result.logs = logs.slice(0, 5);
result.buttons = { before, zoomed, dragmode, auto, afterSelect, events: await page.evaluate(() => window.__ev) };

// engine switching via react: gpu -> plotly -> gpu, keeping event handlers
result.switching = await page.evaluate(async ([fig]) => {
  const P = window.__libs.hyperplot;
  const gd = document.createElement('div');
  document.body.appendChild(gd);
  let relayouts = 0;
  await P.react(gd, fig.data, { ...fig.layout });
  gd.on('plotly_relayout', () => relayouts++);
  const a = gd._hyperplotEngine;
  await P.react(gd, [{ type: 'bar', x: ['a', 'b'], y: [1, 2] }], { width: 500, height: 300 });
  const b = gd._hyperplotEngine;
  await P.relayout(gd, { 'yaxis.range': [0, 5] });
  await P.react(gd, fig.data, { ...fig.layout });
  const c = gd._hyperplotEngine;
  await P.relayout(gd, { 'xaxis.range': [0, 3] });
  return { engines: [a, b, c], relayoutsSeen: relayouts, drawn: !!gd.querySelector('canvas.hp-gl') };
}, [fig]);
console.log(JSON.stringify(result, null, 1));
await browser.close();

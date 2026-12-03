// Opt-in modern UI: dark theme (OS dark mode), LOD badge, undo/redo.
import { launch } from './browser.mjs';
const out = process.argv[2] ?? '.';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 2, colorScheme: 'dark' });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__data);
await page.evaluate(async () => {
  const { x, y } = window.__data.clusters(1_000_000);
  await window.__bench.figure('hyperplot', [{ type: 'scattergl', mode: 'markers', x, y }, { type: 'scattergl', mode: 'lines', x: [-6, 6], y: [-6, 6], showlegend: false }],
    { width: 900, height: 500, title: { text: 'Modern UI (dark)' }, showlegend: false }, { hyperplot: { ui: 'modern' } });
});
await page.waitForTimeout(2500); // LOD pyramid builds in the background
const before = await page.evaluate(() => ({
  paper: window.__bench.gd()._fullLayout.paper_bgcolor,
  badge: document.querySelector('.hp-lod-badge')?.textContent ?? null,
  range: window.__bench.gd()._fullLayout.xaxis.range.map((v) => +v.toFixed(3)),
}));
await page.screenshot({ path: `${out}/modern-dark.png` });
const r = await page.evaluate(() => window.__bench.plotRect());
await page.mouse.move(r.x + 200, r.y + 100);
await page.mouse.down();
await page.mouse.move(r.x + 420, r.y + 300, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(400); // 200 ms animation
const zoomed = await page.evaluate(() => window.__bench.gd()._fullLayout.xaxis.range.map((v) => +v.toFixed(3)));
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
await page.waitForTimeout(150);
const undone = await page.evaluate(() => window.__bench.gd()._fullLayout.xaxis.range.map((v) => +v.toFixed(3)));
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z');
await page.waitForTimeout(150);
const redone = await page.evaluate(() => window.__bench.gd()._fullLayout.xaxis.range.map((v) => +v.toFixed(3)));
console.log(JSON.stringify({ before, zoomed, undone, redone }, null, 1));
await browser.close();

// Verify the migrated app: engines per chart, hover/relayout events reach React props.
import { chromium } from 'playwright';
const out = process.argv[2] ?? '.';
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
const logs = [];
page.on('console', (m) => { if (!m.text().includes('[vite]')) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto('http://localhost:5200/');
await page.waitForFunction(() => document.querySelector('#scatter')?._fullLayout && document.querySelector('#bar')?._fullLayout, null, { timeout: 30000 });
await page.waitForTimeout(500);
const engines = await page.evaluate(() => ({
  scatter: document.querySelector('#scatter')._hyperplotEngine,
  bar: document.querySelector('#bar')._hyperplotEngine,
  barHasPlotlySvg: !!document.querySelector('#bar .main-svg .barlayer'),
}));
const box = await page.locator('#scatter .nsewdrag').boundingBox();
// aim at the data band: y = 3 sin(x) crosses 0 at x = pi
const target = await page.evaluate(() => {
  const gd = document.querySelector('#scatter');
  const r = gd.getBoundingClientRect();
  const fl = gd._fullLayout;
  return { x: r.left + fl.xaxis._offset + fl.xaxis.l2p(Math.PI), y: r.top + fl.yaxis._offset + fl.yaxis.l2p(0) };
});
await page.mouse.move(target.x, target.y);
await page.waitForTimeout(300);
const hover = await page.locator('#hover').textContent();
// box-zoom drag
await page.mouse.move(box.x + 100, box.y + 80);
await page.mouse.down();
await page.mouse.move(box.x + 300, box.y + 200, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(300);
const relayout = await page.locator('#relayout').textContent();
const layoutRange = await page.evaluate(() => document.querySelector('#scatter').layout.xaxis);
await page.screenshot({ path: `${out}/migration-app.png`, fullPage: true });
console.log(JSON.stringify({ engines, hover, relayout, layoutRange, logs }, null, 2));
await browser.close();

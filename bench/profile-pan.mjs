// Profile the main thread during a scripted pan: long tasks + top self-time functions.
// usage: node profile-pan.mjs [lib] [n] [mode]
import { chromium } from 'playwright';
const [lib = 'hyperplot', n = '100000', mode = 'markers'] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);
await page.evaluate(([lib, n, mode]) => window.__bench.setup(lib, Number(n), mode, 'pan'), [lib, n, mode]);
await page.waitForTimeout(500);
// record long tasks with timestamps relative to events we log
await page.evaluate(() => {
  window.__lt = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask' });
  window.__ev = [];
  for (const t of ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mousemove']) {
    document.addEventListener(t, () => window.__ev.push([t, Math.round(performance.now())]), true);
  }
});
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
await cdp.send('Profiler.start');
const r = await page.evaluate(() => window.__bench.plotRect());
const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
await page.mouse.move(cx, cy);
await page.mouse.down();
for (let i = 1; i <= 30; i++) { await page.mouse.move(cx + i * 4, cy); await page.waitForTimeout(16); }
await page.mouse.up();
await page.waitForTimeout(300);
const { profile } = await cdp.send('Profiler.stop');
const info = await page.evaluate(() => ({ lt: window.__lt, firstEv: window.__ev.slice(0, 4) }));
console.log('long tasks [start,dur]:', JSON.stringify(info.lt), 'first events:', JSON.stringify(info.firstEv));
// self time per function
const byId = new Map(profile.nodes.map((nd) => [nd.id, nd]));
const self = new Map();
const dt = profile.timeDeltas; let i = 0;
for (const id of profile.samples) { const nd = byId.get(id); const key = `${nd.callFrame.functionName || '(anon)'} ${nd.callFrame.url.split('/').pop()}:${nd.callFrame.lineNumber}`; self.set(key, (self.get(key) || 0) + (dt[i++] || 0) / 1000); }
console.log([...self.entries()].filter(([k]) => !k.startsWith('(idle)') && !k.startsWith('(program)')).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${v.toFixed(1)}ms ${k}`).join('\n'));
await browser.close();

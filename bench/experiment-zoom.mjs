// Experiment: is the 10M-marker frame cost vertex-bound or raster-bound?
// Pans at full view and at 8x zoom (most points off-screen), counts worker frames.
import { chromium } from 'playwright';
const n = Number(process.argv[2] ?? 10_000_000);
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);
await page.evaluate((n) => window.__bench.setup('hyperplot', n, 'markers', 'pan'), n);
const timer = await page.evaluate(() => {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  return !!gl.getExtension('EXT_disjoint_timer_query_webgl2');
});
async function pan(label) {
  const r = await page.evaluate(() => window.__bench.plotRect());
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  await page.mouse.move(cx, cy);
  await page.evaluate(() => {
    window.__bench.startCount();
    const chart = window.__bench.gd()._hyperplot;
    window.__cpu = [];
    window.__views = 0;
    const host = chart.host;
    if (!host.__viewHooked) {
      const sv = host.setView.bind(host);
      host.setView = (v) => { window.__views++; return sv(v); };
      const of = host.onFrame;
      host.onFrame = (info, bitmap) => { window.__cpu.push(info.cpuMs); of(info, bitmap); };
      host.__viewHooked = true;
    }
  });
  await page.mouse.down();
  for (let i = 1; i <= 60; i++) { await page.mouse.move(cx + Math.sin(i / 10) * 100, cy); await page.waitForTimeout(16); }
  await page.mouse.up();
  const s = await page.evaluate(() => window.__bench.stopCount());
  const gpu = await page.evaluate(() => window.__bench.gpu());
  const cpu = await page.evaluate(() => { const a = window.__cpu.slice().sort((x, y) => x - y); return { frames: a.length, views: window.__views, p50: a[a.length >> 1], max: a[a.length - 1] }; });
  console.log('   worker cpu/frame', JSON.stringify(cpu, (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
  console.log(label, 'workerFps', Math.round(s.workerFps), 'mainFps', Math.round(s.mainFps), 'longest', Math.round(s.longestTaskMs), 'gpuMs', JSON.stringify(gpu, (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
}
console.log('timer query ext:', timer);
await pan('full view   ');
await page.evaluate(() => window.__bench.relayout({ 'xaxis.range': [-0.5, 0.5], 'yaxis.range': [-0.5, 0.5] }));
await page.waitForTimeout(300);
await pan('8x zoomed in');
await browser.close();

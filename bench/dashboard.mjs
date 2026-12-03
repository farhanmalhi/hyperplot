// Dashboard check: many charts on one page (more than the ~16 WebGL contexts
// browsers allow per page). Reports per-chart time to first frame (Hyperplot:
// the first rendered frame; Plotly: newPlot resolving, as it draws
// synchronously), the engine, and how many charts end up with a lost context.
// usage: node dashboard.mjs [lib] [charts] [points]
import { launch } from './browser.mjs';
const [lib = 'hyperplot', count = '24', n = '100000', outDir] = process.argv.slice(2);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
const logs = [];
page.on('console', (m) => { if (!m.text().includes('[vite]')) logs.push(m.text()); });
page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__libs);
const r = await page.evaluate(async ([lib, count, n]) => {
  const P = window.__libs[lib];
  const host = document.createElement('div');
  host.style.cssText = 'display:grid;grid-template-columns:repeat(6,220px);gap:4px';
  document.body.prepend(host);
  const times = [];
  for (let k = 0; k < count; k++) {
    const gd = document.createElement('div');
    host.appendChild(gd);
    const x = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { x[i] = i; y[i] = Math.sin(i / (500 + k * 50)) + Math.random() * 0.3; }
    const t0 = performance.now();
    await P.newPlot(gd, [{ type: 'scattergl', mode: 'markers', x, y, marker: { size: 3 } }], { width: 220, height: 160, margin: { l: 20, r: 5, t: 5, b: 20 } });
    if (gd._hyperplotEngine === 'gpu') {
      while (!gd._hyperplot?.lastFrame && performance.now() - t0 < 5000) await new Promise((r) => requestAnimationFrame(r));
    }
    times.push(Math.round(performance.now() - t0));
  }
  await new Promise((r) => setTimeout(r, 500));
  const gds = [...host.children];
  // a chart shows pixels if its GPU canvas got a frame (bitmap size > 1) or Plotly drew
  const lost = (c) => { const g = c.getContext('webgl2') || c.getContext('webgl'); return !g || g.isContextLost(); };
  const drawn = gds.filter((gd) => {
    const c = gd.querySelector('canvas.hp-gl');
    if (c) return c.width > 1;
    const gl = [...gd.querySelectorAll('.gl-container canvas')];
    return gl.length > 0 && !gl.some(lost);
  }).length;
  return { times, drawn, engines: [...new Set(gds.map((g) => g._hyperplotEngine ?? 'plotly'))] };
}, [lib, Number(count), Number(n)]);
if (outDir) await page.screenshot({ path: `${outDir}/dashboard-${lib}.png` });
console.log(JSON.stringify({ lib, charts: Number(count), points: Number(n), firstMs: r.times[0], restMedianMs: r.times.slice(1).sort((a, b) => a - b)[Math.floor((r.times.length - 1) / 2)], drawn: r.drawn, engines: r.engines, contextLostWarnings: logs.filter((l) => /Too many active WebGL contexts|context lost/i.test(l)).length }));
await browser.close();

// Deep-zoom precision vs Plotly: 300k points at epoch-ms x (1.7e12) viewed
// through a 40-unit window, so float32 alone can't place them (hi/lo split).
// usage: node check-deepzoom.mjs <outdir>   (bench dev server on :5199; BROWSER=chromium|firefox|webkit)
import { launch } from './browser.mjs';
import { execFileSync } from 'node:child_process';
const out = process.argv[2] ?? '.';
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);
for (const mode of ['markers', 'lines']) {
  const files = {};
  for (const lib of ['hyperplot', 'plotly']) {
    const info = await page.evaluate(async ([lib, mode]) => {
      const n = 300000;
      const x = new Float64Array(n), y = new Float64Array(n);
      let v = 0;
      for (let i = 0; i < n; i++) { x[i] = 1.7e12 + i * 1.001; v += Math.sin(i * 0.37) + Math.cos(i * 0.011); y[i] = 5e6 + v * 1e-3; }
      await window.__bench.figure(lib, [{ type: 'scattergl', mode, x, y, marker: { size: 6 } }], { width: 700, height: 450, xaxis: { range: [1.7e12 + 150000, 1.7e12 + 150040] }, yaxis: { autorange: true } });
      await new Promise((r) => setTimeout(r, 1500));
      const gd = window.__bench.gd();
      return { lod: gd._hyperplot?.lastFrame?.lod, mem: gd._hyperplot?.lastFrame?.mem, yr: gd._fullLayout.yaxis.range };
    }, [lib, mode]);
    console.log(mode, lib, JSON.stringify(info));
    files[lib] = `${out}/deep-${mode}-${lib}.png`;
    await page.mouse.move(1, 1);
    await page.locator('#gd').screenshot({ path: files[lib] });
  }
  console.log(mode, execFileSync('node', ['diff.mjs', files.hyperplot, files.plotly, `${out}/deep-${mode}-diff.png`]).toString().trim());
}
await browser.close();

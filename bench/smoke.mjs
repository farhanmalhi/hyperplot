// Smoke check: render one chart per library and screenshot it.
// usage: node smoke.mjs <outdir> [lib] [n] [mode] [headed]
import { launch } from './browser.mjs';

const [outDir = '.', lib = 'hyperplot', n = '1000', mode = 'markers', headed] = process.argv.slice(2);
const browser = await launch({ headless: headed !== 'headed' });
const page = await browser.newPage({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 2 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);
const gpu = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl ? gl.getParameter(gl.RENDERER) : 'no webgl2';
});
const extra = JSON.parse(process.env.EXTRA ?? '{}');
const r = await page.evaluate(([lib, n, mode, extra]) => window.__bench.setup(lib, Number(n), mode, 'zoom', extra), [lib, n, mode, extra]);
// let background work (LOD pyramid, M4 refinement) finish and redraw
await page.waitForTimeout(Number(process.env.SETTLE_MS ?? 300));
r.finalLod = await page.evaluate(() => window.__bench.gd()._hyperplot?.lastFrame?.lod ?? null);
const file = `${outDir}/${lib}-${mode}-${n}${process.env.TAG ? '-' + process.env.TAG : ''}.png`;
await page.locator('#gd').screenshot({ path: file });
console.log(JSON.stringify({ gpu, result: r, file, logs }, null, 2));
await browser.close();

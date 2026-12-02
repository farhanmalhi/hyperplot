// Foundation-gate benchmark: Hyperplot vs Plotly scattergl with real mouse input.
// usage: node run-bench.mjs [--sizes=100000,1000000,10000000] [--modes=markers,lines]
//        [--libs=hyperplot,plotly] [--headed]
// Needs the bench dev server running (pnpm --filter bench dev).
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const arg = (name, dflt) => {
  const a = process.argv.find((s) => s.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : dflt;
};
const sizes = arg('sizes', '100000,1000000,10000000').split(',').map(Number);
const modes = arg('modes', 'markers,lines').split(',');
const libs = arg('libs', 'hyperplot,plotly').split(',');
const headed = process.argv.includes('--headed');
const BASE = arg('url', 'http://localhost:5199/');
const SETUP_TIMEOUT = Number(arg('timeout', '120000'));
const PAN_STEPS = 90;
/** stop the pan early if the library is this slow (fps is computed over actual time) */
const PAN_BUDGET_MS = Number(arg('pan-budget', '20000'));
const STEP_MS = 16;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ headless: !headed, args: ['--use-angle=metal', '--enable-gpu'] });
const results = [];
let gpu = '';

for (const mode of modes) {
  for (const n of sizes) {
    for (const lib of libs) {
      const ctx = await browser.newContext({ viewport: { width: 1000, height: 640 }, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('crash', () => errors.push('renderer crashed'));
      const row = { lib, mode, n };
      try {
        await page.goto(BASE);
        await page.waitForFunction(() => window.__bench);
        if (!gpu) {
          gpu = await page.evaluate(() => {
            const gl = document.createElement('canvas').getContext('webgl2');
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
          });
        }
        const setup = await Promise.race([
          page.evaluate(([lib, n, mode]) => window.__bench.setup(lib, n, mode, 'pan'), [lib, n, mode]),
          sleep(SETUP_TIMEOUT).then(() => {
            throw new Error(`setup timed out after ${SETUP_TIMEOUT} ms`);
          }),
        ]);
        Object.assign(row, {
          paintMs: Math.round(setup.paintMs),
          setupLongTasks: setup.longTasks,
          setupLongestMs: Math.round(setup.longestTaskMs),
          lod: setup.lod?.join(' '),
        });
        await sleep(500);

        // pan: real drag, ~60 Hz pointer
        const r = await page.evaluate(() => window.__bench.plotRect());
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        await page.mouse.move(cx, cy);
        await page.evaluate(() => window.__bench.startCount());
        const t0 = Date.now();
        await page.mouse.down();
        let steps = 0;
        for (let i = 1; i <= PAN_STEPS; i++) {
          if (Date.now() - t0 > PAN_BUDGET_MS) break;
          steps = i;
          const ts = Date.now();
          const phase = (i / PAN_STEPS) * Math.PI * 2;
          await page.mouse.move(cx + Math.sin(phase) * 150, cy + Math.sin(phase * 2) * 60);
          const dt = Date.now() - ts;
          if (dt < STEP_MS) await sleep(STEP_MS - dt);
        }
        await page.mouse.up();
        const dragMs = Date.now() - t0;
        await sleep(200);
        const pan = await page.evaluate(() => window.__bench.stopCount());
        Object.assign(row, {
          panMoves: steps,
          panMsPerMove: +(dragMs / steps).toFixed(1),
          panMainFps: Math.round(pan.mainFps),
          panWorkerFps: pan.workerFps === null ? null : Math.round(pan.workerFps),
          panLongTasks: pan.longTasks,
          panLongestMs: Math.round(pan.longestTaskMs),
        });

        // hover latency at points along the dense centre band
        const lat = [];
        for (let i = 0; i < 8; i++) {
          await page.mouse.move(r.x + 5, r.y + 5);
          await sleep(120);
          const p = page.evaluate(() => window.__bench.nextHover(2000));
          await page.mouse.move(r.x + r.w * (0.2 + 0.08 * i), r.y + r.h * 0.5);
          const ms = await p;
          if (ms !== null) lat.push(ms);
        }
        lat.sort((a, b) => a - b);
        row.hoverMedianMs = lat.length ? +lat[Math.floor(lat.length / 2)].toFixed(1) : null;
        row.hoverHits = `${lat.length}/8`;
      } catch (e) {
        row.error = String(e.message || e).split('\n')[0];
      }
      if (errors.length) row.pageErrors = errors.slice(0, 3);
      results.push(row);
      console.log(JSON.stringify(row));
      await ctx.close().catch(() => {});
    }
  }
}
await browser.close();

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
const file = new URL(`./results/bench-${stamp}.json`, import.meta.url);
writeFileSync(file, JSON.stringify({ gpu, date: new Date().toISOString(), results }, null, 2));
console.log(`\nGPU: ${gpu}\nwrote ${file.pathname}`);

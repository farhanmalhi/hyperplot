// Large data must not overdraw: every large trace should take a path that
// writes each pixel once (or draws one primitive per pixel), and translucent
// lines must not darken where they overlap themselves.
// usage: node check-overlap.mjs [outdir]   (needs the bench dev server on :5199)
import { launch } from './browser.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'hp-overlap-'));
mkdirSync(out, { recursive: true });

// `expect` matches the frame's LOD tag; `direct` would mean every sample is drawn.
const cases = [
  { name: 'markers opaque 10M', n: 10_000_000, gen: 'clusters', trace: { mode: 'markers' }, expect: /^markers:splat($|\()/ },
  { name: 'markers colorscale 10M', n: 10_000_000, gen: 'clusters', color: true, trace: { mode: 'markers', marker: { colorscale: 'Viridis' } }, expect: /^markers:splat-ordered/ },
  { name: 'markers translucent 1M', n: 1_000_000, gen: 'clusters', trace: { mode: 'markers', marker: { opacity: 0.3 } }, expect: /^markers:coverage/ },
  { name: 'markers translucent size 40 1M', n: 1_000_000, gen: 'clusters', trace: { mode: 'markers', marker: { size: 40, opacity: 0.3 } }, expect: /^markers:coverage/ },
  { name: 'lines sorted 1M', n: 1_000_000, gen: 'walk', trace: { mode: 'lines' }, expect: /^lines:m4\(/ },
  { name: 'lines unsorted 2M', n: 2_000_000, gen: 'curve', trace: { mode: 'lines' }, expect: /^lines:runs\(/ },
  // known exception: per-point colours with alpha blend in draw order, so every sample is drawn
  { name: 'markers colorscale translucent 1M', n: 1_000_000, gen: 'clusters', color: true, trace: { mode: 'markers', marker: { colorscale: 'Viridis', opacity: 0.5 } }, expect: /^markers:direct/, note: 'order-dependent; draws every sample' },
];

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);

async function plot(lib, c, layout = {}) {
  return page.evaluate(
    async ([lib, c, layout]) => {
      const { clusters, walk } = window.__data;
      let x, y;
      if (c.gen === 'walk') ({ x, y } = walk(c.n));
      else if (c.gen === 'clusters') ({ x, y } = clusters(c.n));
      else {
        // dense parametric curve (unsorted x), like a high-rate x-y sensor trace
        x = new Float64Array(c.n);
        y = new Float64Array(c.n);
        for (let i = 0; i < c.n; i++) {
          const t = (i / c.n) * 6 * Math.PI;
          x[i] = Math.sin(t * 1.01) * 100;
          y[i] = Math.cos(t * 0.73) * 60 + Math.sin(t * 9) * 5;
        }
      }
      const trace = { type: 'scattergl', ...JSON.parse(JSON.stringify(c.trace)), x, y };
      if (c.color) {
        const col = new Float64Array(c.n);
        for (let i = 0; i < c.n; i++) col[i] = x[i] + y[i];
        trace.marker.color = col;
      }
      const engine = await window.__bench.figure(lib, [trace], { width: 900, height: 500, ...layout });
      for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(r));
      return { engine, lod: window.__bench.gd()._hyperplot?.lastFrame?.lod?.[0] ?? null };
    },
    [lib, c, layout],
  );
}

let failures = 0;
for (const c of cases) {
  const r = await plot('hyperplot', c);
  const ok = r.engine === 'gpu' && c.expect.test(r.lod ?? '');
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name.padEnd(34)} ${r.lod}${c.note ? `  (${c.note})` : ''}`);
}

// A translucent line is stroked once: compare with Plotly's SVG scatter, which strokes the path once.
const line = { n: 200_000, gen: 'walk', trace: { type: 'scatter', mode: 'lines', line: { color: 'rgba(31,119,180,0.4)', width: 2 } } };
const files = {};
for (const lib of ['hyperplot', 'plotly']) {
  await plot(lib, { ...line, trace: line.trace });
  await page.waitForTimeout(300);
  await page.mouse.move(1, 1);
  files[lib] = `${out}/translucent-line-${lib}.png`;
  await page.locator('#gd').screenshot({ path: files[lib] });
}
const d = JSON.parse(execFileSync('node', ['diff.mjs', files.hyperplot, files.plotly, `${out}/translucent-line-diff.png`]).toString());
// overlapping segments that blend twice push this to ~1.9%; stroke-once matches the opaque-line floor (~0.2%)
const lineOk = d.percent <= 0.5;
if (!lineOk) failures++;
console.log(`${lineOk ? 'ok  ' : 'FAIL'} ${'translucent line vs Plotly SVG'.padEnd(34)} ${d.percent}% pixels differ`);

await browser.close();
process.exit(failures ? 1 : 0);

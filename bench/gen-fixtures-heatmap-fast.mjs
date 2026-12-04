// Reference fixtures for packages/hyperplot/src/engine/heatmapcells.ts: which heatmap cell real
// plotly.js 4.3.1 shows in every device pixel, per browser engine, for regular grids (the 'fast'
// path: an n x m canvas stretched by the browser) and, where Plotly turns that path off (Safari
// user agents, so Playwright WebKit), the 'default' path (a W x H canvas with bricks rounded to CSS px,
// drawn with smoothing).
//
// Each case is a one-row (axis x) or one-column (axis y) heatmap whose cells have distinct colours,
// drawn over a white page at dpr 1 and 2, with fractional first edges, exact device-pixel-centre ties,
// near ties and reversed axes. The screenshot is read back along the middle of the image and every
// device pixel is classified as a cell index, the background (-1), or a blend [a, b, w] (w = weight of b).
// Chromium resolves a pixel centre that falls exactly on a cell boundary differently from run to run (and
// along the boundary), so in Chromium such pixels are recorded as ['tie', lower, upper] (the two cells).
// Some cases put the graph div at a fractional page offset (`page`), and some have irregular cells (explicit
// edges, `bounds`), which Plotly always draws with its 'default' path.
//
//   node bench/gen-fixtures-heatmap-fast.mjs [chromium|firefox|webkit ...]
//
// Writes packages/hyperplot/test/fixtures/heatmap-fast/<engine>.json. No dev server needed.
import { chromium, firefox, webkit } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLOTLY = join(root, 'bench/node_modules/plotly.js-dist-min/plotly.min.js');
const OUT = join(root, 'packages/hyperplot/test/fixtures/heatmap-fast');
const engines = { chromium, firefox, webkit };
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(engines);

let seed = 20261204;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (a) => a[Math.floor(rnd() * a.length)];

/** one-dimensional cases: plot length P, n cells over a data width Wd starting at L, plot offset `off` */
function makeCases() {
  const cs = [];
  const ns = [2, 3, 4, 5, 7, 8, 12, 16, 25, 32, 64, 100];
  const lefts = [0, 0.25, 0.5, 0.75, 0.01, 0.49, 0.51, 0.99, 0.125, 0.26, 0.74, 0.33, -3.37, 12.5, 7.25, -0.25];
  for (const axis of ['x', 'y']) {
    for (let i = 0; i < 64; i++) {
      const P = pick([100, 531, 333, 640, 97, 250, 401, 512]);
      const Wd = pick([P, P - 0.5, P + 0.5, P * 0.37, P * 0.5 + 0.25, P - 1.25, P - 0.75, Math.round(P * 0.8) + 0.49, Math.round(P * 0.6) + 0.51]);
      cs.push({ axis, P, n: pick(ns), L: pick(lefts), Wd, off: pick([0, 80, 37, 3]), rev: rnd() < 0.25 });
    }
    // the hover-parity geometry (531 px, 4 cells: a boundary on a device-pixel centre at dpr 2) and relatives
    for (const n of [2, 3, 4, 8]) for (const P of [531, 270, 410]) cs.push({ axis, P, n, L: 0, Wd: P, off: 80, rev: false });
  }
  // the graph div at a fractional page offset along the axis
  const fracs = [0.25, 0.5, 0.75, 0.33, 0.6, 0.125];
  for (const axis of ['x', 'y']) {
    for (const frac of [0.25, 0.5, 0.75]) cs.push({ axis, P: 531, n: 4, L: 0, Wd: 531, off: 80, rev: false, frac });
    for (let i = 0; i < 14; i++) {
      const P = pick([100, 531, 333, 250, 401]);
      cs.push({ axis, P, n: pick(ns), L: pick(lefts), Wd: pick([P, P - 0.5, P * 0.5 + 0.25, P - 0.75]), off: pick([0, 80, 37]), rev: rnd() < 0.25, frac: pick(fracs) });
    }
  }
  // irregular cells: explicit edges, so Plotly's 'default' path in every engine
  for (const axis of ['x', 'y']) {
    for (let i = 0; i < 24; i++) {
      const P = pick([100, 531, 333, 250, 401]);
      const n = pick([2, 3, 5, 8, 13, 20, 40]);
      const Wd = pick([P, P - 0.5, P * 0.6 + 0.37, P + 40]);
      const L = pick([0, 0.25, 0.5, -3.37, 7.25, -20]);
      const w = Array.from({ length: n }, () => 0.3 + rnd());
      const sum = w.reduce((a, b) => a + b, 0);
      const bounds = [L];
      for (let k = 0; k < n; k++) bounds.push(Math.round((bounds[k] + (w[k] / sum) * Wd) * 1000) / 1000);
      cs.push({ axis, P, n, L, Wd, off: pick([0, 80, 37]), rev: rnd() < 0.25, frac: i % 3 === 0 ? pick(fracs) : 0, bounds });
    }
  }
  return cs;
}

const pal = (k) => [10 + (k % 7) * 36, 10 + (Math.floor(k / 7) % 7) * 36, 10 + (Math.floor(k / 49) % 7) * 36];
const T = 16; // CSS px across the other axis

function figure(c) {
  const n = c.n;
  const colorscale = [];
  for (let k = 0; k < n; k++) colorscale.push([k / (n - 1), `rgb(${pal(k).join(',')})`]);
  const z = c.axis === 'x' ? [Array.from({ length: n }, (_, k) => k)] : Array.from({ length: n }, (_, k) => [k]);
  const d = c.Wd / n;
  const tr = { type: 'heatmap', z, colorscale, zmin: 0, zmax: n - 1, showscale: false, hoverinfo: 'none' };
  const along = c.bounds ? { [c.axis]: c.bounds } : { [`${c.axis}0`]: c.L + d / 2, [`d${c.axis}`]: d };
  const layout = { showlegend: false, paper_bgcolor: '#fff', plot_bgcolor: '#fff', xaxis: { visible: false }, yaxis: { visible: false } };
  if (c.axis === 'x') {
    Object.assign(tr, { y0: 0, dy: 1 }, along);
    Object.assign(layout, { width: c.off + c.P + 2, height: T + 2, margin: { l: c.off, r: 2, t: 1, b: 1, pad: 0 } });
    layout.xaxis.range = c.rev ? [c.P, 0] : [0, c.P];
    layout.yaxis.range = [-0.5, 0.5];
  } else {
    Object.assign(tr, { x0: 0, dx: 1 }, along);
    Object.assign(layout, { height: c.off + c.P + 2, width: T + 2, margin: { t: c.off, b: 2, l: 1, r: 1, pad: 0 } });
    layout.yaxis.range = c.rev ? [c.P, 0] : [0, c.P];
    layout.xaxis.range = [-0.5, 0.5];
  }
  return { data: [tr], layout };
}

function classifier(n) {
  const cols = [];
  for (let k = 0; k < n; k++) cols.push(pal(k));
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const colour = (k) => (k < 0 ? [255, 255, 255] : cols[k]);
  return {
    pure(rgb) {
      if (d(rgb, [255, 255, 255]) <= 6) return -1;
      for (let k = 0; k < n; k++) if (d(rgb, cols[k]) <= 6) return k;
      return null;
    },
    /** best blend of two candidates: [a, b, w], w = share of b, 2 decimals */
    blend(rgb, cands) {
      let best = null;
      for (const a of cands) for (const b of cands) {
        if (a >= b && !(a === -1 || b === -1) && a !== b) continue;
        if (a === b) continue;
        const A = colour(a), B = colour(b);
        const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
        const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
        if (!len2) continue;
        let w = ((rgb[0] - A[0]) * ab[0] + (rgb[1] - A[1]) * ab[1] + (rgb[2] - A[2]) * ab[2]) / len2;
        w = Math.min(1, Math.max(0, w));
        const res = d(rgb, [A[0] + w * ab[0], A[1] + w * ab[1], A[2] + w * ab[2]]);
        if (!best || res < best.res) best = { a, b, w: Math.round(w * 100) / 100, res };
      }
      return best ? [best.a, best.b, best.w] : ['?'];
    },
  };
}

const cases = makeCases();
mkdirSync(OUT, { recursive: true });
for (const name of wanted) {
  const browser = await (name === 'chromium' ? engines[name].launch({ args: ['--use-angle=metal', '--enable-gpu'] }) : engines[name].launch());
  const out = { engine: name, plotly: '4.3.1', palette: 'rgb(10+36*(k%7), 10+36*(floor(k/7)%7), 10+36*(floor(k/49)%7))', cases: [] };
  for (const dpr of [1, 2]) {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 760 }, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    await page.setContent('<!doctype html><html><body style="margin:0;background:#fff"></body></html>');
    await page.addScriptTag({ path: PLOTLY });
    out.userAgent = await page.evaluate(() => navigator.userAgent);
    for (const axis of ['x', 'y']) {
      const list = cases.filter((c) => c.axis === axis);
      const per = 20;
      for (let b = 0; b < list.length; b += per) {
        const placed = list.slice(b, b + per).map((c, i) => ({ c, fig: figure(c), x: axis === 'x' ? (c.frac ?? 0) : i * 22 + 2, y: axis === 'x' ? i * 22 + 2 : (c.frac ?? 0) }));
        const info = await page.evaluate(async (placed) => {
          document.body.innerHTML = '';
          const res = [];
          for (const p of placed) {
            const div = document.createElement('div');
            div.style.cssText = `position:absolute;left:${p.x}px;top:${p.y}px`;
            document.body.appendChild(div);
            await Plotly.newPlot(div, p.fig.data, p.fig.layout, { staticPlot: true });
            const img = div.querySelector('.hm image');
            const fl = div._fullLayout;
            const ax = p.c.axis === 'x' ? fl.xaxis : fl.yaxis;
            res.push({
              page: p.c.axis === 'x' ? p.x : p.y,
              origin: (p.c.axis === 'x' ? p.x : p.y) + ax._offset,
              range: ax.range.slice(),
              x0: p.c.axis === 'x' ? p.fig.data[0].x0 : p.fig.data[0].y0,
              dx: p.c.axis === 'x' ? p.fig.data[0].dx : p.fig.data[0].dy,
              len: ax._length,
              start: +img.getAttribute(p.c.axis),
              size: +img.getAttribute(p.c.axis === 'x' ? 'width' : 'height'),
              fast: /pixelated/.test(img.getAttribute('style') ?? ''),
            });
          }
          return res;
        }, placed);
        await page.waitForTimeout(100);
        const png = PNG.sync.read(await page.screenshot());
        const at = (px, py) => {
          const o = (py * png.width + px) * 4;
          return [png.data[o], png.data[o + 1], png.data[o + 2]];
        };
        for (let i = 0; i < placed.length; i++) {
          const { c } = placed[i];
          const inf = info[i];
          const cl = classifier(c.n);
          const across = Math.round(((axis === 'x' ? placed[i].y : placed[i].x) + 1 + T / 2) * dpr);
          const a0 = (inf.origin + inf.start) * dpr;
          const d0 = Math.max(0, Math.floor(a0) - 2);
          const d1 = Math.ceil(a0 + inf.size * dpr) + 2;
          const raw = [];
          for (let p = d0; p < d1; p++) raw.push(axis === 'x' ? at(p, across) : at(across, p));
          const pure = raw.map((rgb) => cl.pure(rgb));
          const px = pure.map((v, j) => {
            if (v !== null) return v;
            let l = j - 1; while (l >= 0 && pure[l] === null) l--;
            let r = j + 1; while (r < pure.length && pure[r] === null) r++;
            // the neighbouring pure cells, every cell between them and one more each side (cells under 1 px)
            const near = [l >= 0 ? pure[l] : -1, r < pure.length ? pure[r] : -1].filter((v) => v >= 0);
            const cands = new Set([-1]);
            const lo = near.length ? Math.max(0, Math.min(...near) - 1) : 0;
            const hi = near.length ? Math.min(c.n - 1, Math.max(...near) + 1) : c.n - 1;
            for (let k = lo; k <= hi; k++) cands.add(k);
            return cl.blend(raw[j], [...cands]);
          });
          if (name === 'chromium' && inf.fast) {
            const imgRev = axis === 'x' ? c.rev : !c.rev;
            for (let j = 0; j < px.length; j++) {
              // the svg root sits at the page offset rounded to whole CSS px in Chromium
              const u = (((d0 + j + 0.5) / dpr - (Math.round(inf.page) + inf.origin - inf.page) - inf.start) / inf.size) * c.n;
              const k = Math.round(u);
              if (Math.abs(u - k) > 1e-9 || k <= 0 || k >= c.n) continue;
              const z = (i) => (imgRev ? c.n - 1 - i : i);
              const cand = [z(k - 1), z(k)].sort((a, b) => a - b);
              if (cand.includes(px[j])) px[j] = ['tie', ...cand];
            }
          }
          // run-length: [value, count]
          const runs = [];
          for (const v of px) {
            const last = runs[runs.length - 1];
            if (last && JSON.stringify(last[0]) === JSON.stringify(v)) last[1]++;
            else runs.push([v, 1]);
          }
          out.cases.push({ dpr, axis, n: c.n, rev: c.rev, page: inf.page, origin: inf.origin, len: inf.len, range: inf.range, ...(c.bounds ? { bounds: c.bounds } : { x0: inf.x0, dx: inf.dx }), start: inf.start, size: inf.size, fast: inf.fast, d0, runs });
        }
      }
    }
    await ctx.close();
  }
  await browser.close();
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(out) + '\n');
  console.log(name, out.cases.length, 'cases');
}

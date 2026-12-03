/**
 * Bench page. The Playwright runner calls window.__bench.* so both
 * libraries are driven by the same real mouse input.
 */
import Hyperplot, { setPlotlyLoader } from 'hyperplot';
import Plotly from 'plotly.js-dist-min';
import { clusters, walk } from './data';

setPlotlyLoader(async () => Plotly as never);

type Lib = 'hyperplot' | 'plotly';
const libs: Record<Lib, any> = { hyperplot: Hyperplot, plotly: Plotly };
const gd = document.getElementById('gd') as any;
const out = document.getElementById('out')!;

const longTasks: { start: number; duration: number }[] = [];
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longTasks.push({ start: e.startTime, duration: e.duration });
  }).observe({ type: 'longtask', buffered: true });
} catch {}

/** Long Animation Frames (Chromium): which scripts made a slow frame, for attributing long tasks. */
const loafs: { start: number; duration: number; blocking: number; scripts: string[] }[] = [];
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as any[]) {
      if (e.duration < 50) continue;
      loafs.push({
        start: e.startTime,
        duration: Math.round(e.duration),
        blocking: Math.round(e.blockingDuration ?? 0),
        scripts: (e.scripts ?? []).map(
          (s: any) => `${s.invokerType}:${s.invoker} ${Math.round(s.duration)}ms ${String(s.sourceURL).split('/').pop()}:${s.sourceFunctionName}`,
        ),
      });
    }
  }).observe({ type: 'long-animation-frame', buffered: true });
} catch {}

function raf() {
  return new Promise<number>((r) => requestAnimationFrame(r));
}

let current: Lib = 'hyperplot';

type Mode = 'markers' | 'lines' | 'heatmap' | 'markers-color';
function traceFor(n: number, mode: Mode, extra: Record<string, unknown>) {
  if (mode === 'heatmap') {
    // square matrix of n cells, typed rows
    const side = Math.round(Math.sqrt(n));
    const z = Array.from({ length: side }, (_, r) => {
      const row = new Float64Array(side);
      for (let c = 0; c < side; c++) row[c] = Math.sin(c / 50) * Math.cos(r / 70) * 50 + 50 + ((r * 31 + c * 17) % 13);
      return row;
    });
    return { type: 'heatmap', z, colorscale: 'Viridis', ...extra };
  }
  const { x, y } = mode === 'lines' ? walk(n) : clusters(n);
  if (mode === 'markers-color') {
    const c = new Float64Array(n);
    for (let i = 0; i < n; i++) c[i] = x[i] + y[i];
    return { type: 'scattergl', mode: 'markers', x, y, marker: { color: c, colorscale: 'Viridis' }, ...extra };
  }
  return { type: 'scattergl', mode, x, y, ...extra };
}

async function setup(lib: Lib, n: number, mode: Mode, dragmode: 'zoom' | 'pan' = 'pan', extra: Record<string, unknown> = {}) {
  const P = libs[current];
  if (gd._fullLayout || gd._hyperplotEngine) P.purge(gd);
  gd.innerHTML = '';
  current = lib;
  const trace = traceFor(n, mode, extra);
  await raf();
  const ltBefore = longTasks.length;
  const t0 = performance.now();
  await libs[lib].newPlot(gd, [trace], { width: 900, height: 500, dragmode }, { scrollZoom: true });
  const tResolved = performance.now();
  await raf();
  await raf();
  const tPainted = performance.now();
  const lt = longTasks.slice(ltBefore);
  return {
    lib,
    n,
    mode,
    resolveMs: tResolved - t0,
    paintMs: tPainted - t0,
    longTasks: lt.length,
    longestTaskMs: lt.reduce((m, e) => Math.max(m, e.duration), 0),
    lod: gd._hyperplot?.lastFrame?.lod ?? null,
    mem: gd._hyperplot?.lastFrame?.mem ?? null,
    engine: gd._hyperplotEngine ?? 'plotly',
  };
}

/** Count frames between start() and stop(): main-thread rAF and worker frames. */
let counting = false;
let mainFrames = 0;
let workerFrames = 0;
let countStart = 0;
let ltStart = 0;
function startCount() {
  counting = true;
  mainFrames = 0;
  workerFrames = 0;
  countStart = performance.now();
  ltStart = longTasks.length;
  const host = gd._hyperplot?.host;
  if (host && !host.__counted) {
    const prev = host.onFrame;
    host.onFrame = (info: unknown, bitmap: unknown) => {
      if (counting) workerFrames++;
      prev(info, bitmap);
    };
    host.__counted = true;
  }
  const tick = () => {
    if (!counting) return;
    mainFrames++;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function stopCount() {
  counting = false;
  const sec = (performance.now() - countStart) / 1000;
  const lt = longTasks.slice(ltStart);
  const t0 = countStart;
  return {
    loaf: loafs.filter((l) => l.start >= t0),
    seconds: sec,
    mainFps: mainFrames / sec,
    workerFps: gd._hyperplot ? workerFrames / sec : null,
    longTasks: lt.length,
    longestTaskMs: lt.reduce((m, e) => Math.max(m, e.duration), 0),
  };
}

/** Resolve on the next plotly_hover (or null after timeout). */
function nextHover(timeout = 2000) {
  const t0 = performance.now();
  // a chart that never finished plotting has no event API: count a miss
  if (typeof gd.on !== 'function') return Promise.resolve(null);
  return new Promise<number | null>((resolve) => {
    let done = false;
    const h = () => {
      if (done) return;
      done = true;
      gd.removeListener?.('plotly_hover', h);
      resolve(performance.now() - t0);
    };
    gd.on('plotly_hover', h);
    setTimeout(() => {
      if (done) return;
      done = true;
      gd.removeListener?.('plotly_hover', h);
      resolve(null);
    }, timeout);
  });
}

function plotRect() {
  const r = gd.querySelector('.nsewdrag').getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}

/** Render an arbitrary small figure (parity checks for titles, styles, layout). */
async function figure(lib: Lib, data: object[], layout: object, config: object = {}) {
  const P = libs[current];
  if (gd._fullLayout || gd._hyperplotEngine) P.purge(gd);
  gd.innerHTML = '';
  current = lib;
  await libs[lib].newPlot(gd, data, layout, config);
  return gd._hyperplotEngine ?? 'plotly';
}
const relayout = (u: object) => libs[current].relayout(gd, u);
const gpu = () => gd._hyperplot?.lastFrame?.gpu ?? null;
(window as any).__libs = libs;
(window as any).__data = { clusters, walk };
(window as any).__bench = { setup, figure, startCount, stopCount, nextHover, plotRect, relayout, gpu, gd: () => gd };

document.getElementById('go')!.onclick = async () => {
  const lib = (document.getElementById('lib') as HTMLSelectElement).value as Lib;
  const mode = (document.getElementById('mode') as HTMLSelectElement).value as Mode;
  const n = Number((document.getElementById('n') as HTMLSelectElement).value);
  const pan = (document.getElementById('pan') as HTMLInputElement).checked;
  out.textContent = 'plotting…';
  const r = await setup(lib, n, mode, pan ? 'pan' : 'zoom');
  out.textContent = JSON.stringify(r, null, 2);
};

const q = new URLSearchParams(location.search);
if (q.get('lib')) {
  void setup(q.get('lib') as Lib, Number(q.get('n') ?? 1000), (q.get('mode') as 'markers') ?? 'markers', 'zoom').then(
    (r) => (out.textContent = JSON.stringify(r, null, 2)),
  );
}

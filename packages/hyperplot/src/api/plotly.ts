/**
 * Plotly.js-compatible imperative API. Each call picks the engine per chart:
 * figures that pass the capability manifest render on the GPU engine, the
 * rest are handed to real Plotly (loaded lazily). Operations on one graph div
 * are serialised so async GPU uploads never interleave.
 */
import { Chart, download } from './chart';
import { checkConfig, checkFigure } from './capabilities';
import { captureHandlers, initEvents, purgeEvents, restoreHandlers, type GraphDiv } from './events';
import { loadedPlotly, loadPlotly, noteFallback, type PlotlyLike } from './fallback';

type Obj = Record<string, any>;
type GD = string | HTMLElement;

interface Figure {
  data: Obj[];
  layout: Obj;
  config: Obj;
  frames?: Obj[];
}

export const version = '0.2.0';

export function getGraphDiv(gd: GD): GraphDiv {
  if (typeof gd === 'string') {
    const el = document.getElementById(gd);
    if (!el) throw new Error(`No DOM element with id '${gd}' exists on the page.`);
    return el as GraphDiv;
  }
  if (gd === null || gd === undefined) throw new Error('DOM element provided is null or undefined');
  return gd as GraphDiv;
}

function normalize(data: unknown, layout: unknown, config: unknown, frames?: unknown): Figure {
  if (data && !Array.isArray(data) && typeof data === 'object') {
    const f = data as Obj;
    return { data: f.data ?? [], layout: f.layout ?? {}, config: f.config ?? {}, frames: f.frames };
  }
  return { data: (data as Obj[]) ?? [], layout: (layout as Obj) ?? {}, config: (config as Obj) ?? {}, frames: frames as Obj[] | undefined };
}

// --------------------------------------------------------------- queueing

const queues = new WeakMap<HTMLElement, Promise<unknown>>();
const epochs = new WeakMap<HTMLElement, number>();

function enqueue<T>(gd: GraphDiv, fn: () => Promise<T>): Promise<T> {
  const epoch = epochs.get(gd) ?? 0;
  const prev = queues.get(gd) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => {
      // purged while waiting: drop the operation
      if ((epochs.get(gd) ?? 0) !== epoch) return gd as unknown as T;
      return fn();
    });
  queues.set(gd, next);
  return next;
}

function chartOf(gd: GraphDiv): Chart | undefined {
  return gd._hyperplot as Chart | undefined;
}

// --------------------------------------------------------------- engines

async function render(gd: GraphDiv, fig: Figure, isNew: boolean): Promise<GraphDiv> {
  const hp = fig.config?.hyperplot as Obj | undefined;
  const reasons = [...checkFigure(fig.data, fig.layout, fig.frames, { subplots: hp?.experimentalSubplots === true }).reasons, ...checkConfig(fig.config)];
  if (hp?.engine === 'plotly') reasons.push('config.hyperplot.engine');
  if (reasons.length) return renderWithPlotly(gd, fig, isNew, reasons);

  if (gd._hyperplotEngine === 'plotly') await leavePlotly(gd);
  let chart = chartOf(gd);
  if (chart && isNew) {
    chart.destroy();
    chart = undefined;
  }
  const fresh = !chart;
  if (!chart) {
    chart = new Chart(gd, fig.config);
    gd._hyperplot = chart;
    gd._hyperplotEngine = 'gpu';
    chart.requestResize = () => void resize(gd);
    chart.requestRelayout = (u) => void relayout(gd, u);
    chart.requestRestyle = (u, ti) => void restyle(gd, u, ti);
    chart.requestHandover = (button) => void handover(gd, button);
  }
  try {
    await chart.host.ready;
  } catch (err) {
    // WebGL2 unavailable inside the worker: this chart goes to Plotly
    return renderWithPlotly(gd, fig, true, [`environment: ${(err as Error).message}`]);
  }
  await chart.plot(fig.data, fig.layout, fig.config, isNew || fresh);
  return gd;
}

async function renderWithPlotly(gd: GraphDiv, fig: Figure, isNew: boolean, reasons: string[]): Promise<GraphDiv> {
  const err = noteFallback(reasons, fig.config?.hyperplot);
  if (err) throw err;
  const Plotly = await loadPlotly();
  const plotlyFig = { data: fig.data, layout: fig.layout, config: stripConfig(fig.config), frames: fig.frames };
  if (gd._hyperplotEngine === 'gpu') {
    const handlers = captureHandlers(gd);
    destroyGpu(gd);
    gd._hyperplotEngine = 'plotly';
    await Plotly.newPlot(gd, plotlyFig);
    restoreHandlers(gd, handlers);
    return gd;
  }
  gd._hyperplotEngine = 'plotly';
  if (isNew) await Plotly.newPlot(gd, plotlyFig);
  else await Plotly.react(gd, plotlyFig);
  return gd;
}

function stripConfig(config: Obj | undefined): Obj {
  if (!config || !('hyperplot' in config)) return config ?? {};
  const { hyperplot: _hp, ...rest } = config;
  return rest;
}

async function leavePlotly(gd: GraphDiv) {
  const Plotly = await loadPlotly();
  const handlers = captureHandlers(gd);
  Plotly.purge(gd);
  delete gd._hyperplotEngine;
  initEvents(gd);
  restoreHandlers(gd, handlers);
}

function destroyGpu(gd: GraphDiv) {
  chartOf(gd)?.destroy();
  delete gd._hyperplot;
  purgeEvents(gd);
  // Plotly.newPlot cleans up the previous _fullLayout/_fullData it finds on the div;
  // ours are not Plotly's, so remove them before handing over
  const r = gd as unknown as Record<string, unknown>;
  for (const k of ['_fullLayout', '_fullData', '_hoverdata', '_transitionData', '_context']) delete r[k];
}

async function withPlotly<T>(fn: (P: PlotlyLike) => T | Promise<T>): Promise<T> {
  return fn(await loadPlotly());
}

function currentFigure(gd: GraphDiv): Figure {
  return { data: gd.data ?? [], layout: gd.layout ?? {}, config: gd._context ?? {}, frames: gd._transitionData?._frames };
}

// --------------------------------------------------------------- path utils

const PATH_RE = /([^.[\]]+)|\[(\d+)\]/g;

function parsePath(path: string): (string | number)[] {
  const parts: (string | number)[] = [];
  for (const m of path.matchAll(PATH_RE)) parts.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  return parts;
}

/** Lib.nestedProperty(...).set: null/undefined deletes (resets to default). */
export function setPath(obj: Obj, path: string, value: unknown) {
  const parts = parsePath(path);
  // nested_property.js: refuse __proto__ and other internals (prototype pollution)
  for (const p of parts) {
    if (typeof p === 'string' && (p.startsWith('__') || p === 'constructor' || p === 'prototype')) {
      throw new Error('bad property string');
    }
  }
  let o: Obj = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i] as string;
    if (o[k] === undefined || o[k] === null || typeof o[k] !== 'object') {
      o[k] = typeof parts[i + 1] === 'number' ? [] : {};
    }
    o = o[k];
  }
  const last = parts[parts.length - 1] as string;
  if (value === null || value === undefined) delete o[last];
  else o[last] = value;
}

function notAPlot(g: GraphDiv): never {
  throw new Error(`This element is not a Plotly plot: ${g}. It's likely that you've failed to create a plot before calling this method.`);
}

// --------------------------------------------------------------- API

export function newPlot(gd: GD, data?: unknown, layout?: unknown, config?: unknown): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  const fig = normalize(data, layout, config);
  return enqueue(g, () => render(g, fig, true));
}

export function react(gd: GD, data?: unknown, layout?: unknown, config?: unknown): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  const fig = normalize(data, layout, config);
  return enqueue(g, () => render(g, fig, !g._hyperplotEngine));
}

export function relayout(gd: GD, astr: string | Obj, val?: unknown): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') return withPlotly((P) => P.relayout(g, astr, val)) as Promise<GraphDiv>;
    if (!g._hyperplotEngine) notAPlot(g);
    const upd: Obj = typeof astr === 'string' ? { [astr]: val } : { ...(astr ?? {}) };
    const layout = g.layout ?? {};
    for (const [k, v] of Object.entries(upd)) {
      setPath(layout, k, v);
      const m = /^([xy]axis)\.range(\[\d\])?$/.exec(k);
      if (m) setPath(layout, `${m[1]}.autorange`, false);
    }
    await render(g, { ...currentFigure(g), layout }, false);
    g.emit('plotly_relayout', upd);
    return g;
  });
}

function applyRestyle(g: GraphDiv, upd: Obj, traces: number[]) {
  for (const [k, v] of Object.entries(upd)) {
    traces.forEach((ti, j) => {
      const trace = g.data?.[ti];
      if (!trace) return;
      setPath(trace, k, Array.isArray(v) ? v[j % v.length] : v);
    });
  }
}

function traceIndices(g: GraphDiv, traces: unknown): number[] {
  if (traces === undefined || traces === null) return (g.data ?? []).map((_, i) => i);
  const arr = (Array.isArray(traces) ? traces : [traces]) as number[];
  return arr.map((i) => (i < 0 ? (g.data?.length ?? 0) + i : i));
}

export function restyle(gd: GD, astr: string | Obj, val?: unknown, traces?: number | number[]): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') return withPlotly((P) => P.restyle(g, astr, val, traces)) as Promise<GraphDiv>;
    if (!g._hyperplotEngine) notAPlot(g);
    const upd: Obj = typeof astr === 'string' ? { [astr]: val } : (astr ?? {});
    const ti = traceIndices(g, typeof astr === 'string' ? traces : val);
    applyRestyle(g, upd, ti);
    await render(g, currentFigure(g), false);
    g.emit('plotly_restyle', [upd, ti]);
    return g;
  });
}

export function update(gd: GD, traceUpdate?: Obj, layoutUpdate?: Obj, traces?: number | number[]): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') return withPlotly((P) => P.update(g, traceUpdate, layoutUpdate, traces)) as Promise<GraphDiv>;
    if (!g._hyperplotEngine) notAPlot(g);
    const ti = traceIndices(g, traces);
    applyRestyle(g, traceUpdate ?? {}, ti);
    const layout = g.layout ?? {};
    for (const [k, v] of Object.entries(layoutUpdate ?? {})) setPath(layout, k, v);
    await render(g, { ...currentFigure(g), layout }, false);
    g.emit('plotly_update', { data: [traceUpdate ?? {}, ti], layout: layoutUpdate ?? {} });
    return g;
  });
}

function concatColumn(target: unknown, insert: ArrayLike<unknown>, maxPoints: number | undefined, prepend: boolean): unknown {
  const src = (target ?? []) as ArrayLike<unknown>;
  let out: unknown[] | Float64Array;
  if (ArrayBuffer.isView(src) && !(src instanceof DataView)) {
    const Ctor = (src as unknown as { constructor: new (n: number) => Float64Array }).constructor;
    const a = new Ctor(src.length + insert.length);
    a.set((prepend ? insert : src) as ArrayLike<number>, 0);
    a.set((prepend ? src : insert) as ArrayLike<number>, prepend ? insert.length : src.length);
    out = a;
  } else {
    out = prepend ? [...Array.from(insert), ...Array.from(src)] : [...Array.from(src), ...Array.from(insert)];
  }
  if (maxPoints !== undefined && maxPoints >= 0 && out.length > maxPoints) {
    out = prepend ? out.slice(0, maxPoints) : out.slice(out.length - maxPoints);
  }
  return out;
}

function extend(gd: GD, upd: Obj, indices: number | number[], maxPoints: number | Obj | undefined, prepend: boolean): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') {
      return withPlotly((P) => (prepend ? P.prependTraces : P.extendTraces)(g, upd, indices, maxPoints)) as Promise<GraphDiv>;
    }
    if (!g._hyperplotEngine) notAPlot(g);
    const ti = traceIndices(g, indices);
    for (const [k, cols] of Object.entries(upd)) {
      ti.forEach((t, j) => {
        const trace = g.data?.[t];
        const ins = (cols as ArrayLike<unknown>[])[j];
        if (!trace || !ins) return;
        const mp =
          typeof maxPoints === 'number' ? maxPoints : Array.isArray(maxPoints?.[k]) ? maxPoints![k][j] : maxPoints?.[k];
        setPath(trace, k, concatColumn(trace[k], ins, mp, prepend));
      });
    }
    await render(g, currentFigure(g), false);
    return g;
  });
}

export function extendTraces(gd: GD, upd: Obj, indices: number | number[], maxPoints?: number | Obj) {
  return extend(gd, upd, indices, maxPoints, false);
}

export function prependTraces(gd: GD, upd: Obj, indices: number | number[], maxPoints?: number | Obj) {
  return extend(gd, upd, indices, maxPoints, true);
}

export function addTraces(gd: GD, traces: Obj | Obj[], newIndices?: number | number[]): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') return withPlotly((P) => P.addTraces(g, traces, newIndices)) as Promise<GraphDiv>;
    if (!g._hyperplotEngine) notAPlot(g);
    const list = Array.isArray(traces) ? traces : [traces];
    const data = [...(g.data ?? [])];
    if (newIndices === undefined) data.push(...list);
    else {
      const idx = Array.isArray(newIndices) ? newIndices : [newIndices];
      list.forEach((t, j) => data.splice(idx[j] < 0 ? data.length + 1 + idx[j] : idx[j], 0, t));
    }
    g.data = data;
    await render(g, currentFigure(g), false);
    return g;
  });
}

export function deleteTraces(gd: GD, indices: number | number[]): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') return withPlotly((P) => P.deleteTraces(g, indices)) as Promise<GraphDiv>;
    if (!g._hyperplotEngine) notAPlot(g);
    const n = g.data?.length ?? 0;
    const del = new Set((Array.isArray(indices) ? indices : [indices]).map((i) => (i < 0 ? n + i : i)));
    g.data = (g.data ?? []).filter((_, i) => !del.has(i));
    // indices shift: re-upload everything
    await render(g, currentFigure(g), true);
    return g;
  });
}

export function moveTraces(gd: GD, current: number | number[], newIndices?: number | number[]): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') return withPlotly((P) => P.moveTraces(g, current, newIndices)) as Promise<GraphDiv>;
    if (!g._hyperplotEngine) notAPlot(g);
    const data = [...(g.data ?? [])];
    const n = data.length;
    const cur = (Array.isArray(current) ? current : [current]).map((i) => (i < 0 ? n + i : i));
    const moving = cur.map((i) => data[i]);
    const rest = data.filter((_, i) => !cur.includes(i));
    if (newIndices === undefined) {
      g.data = [...rest, ...moving];
    } else {
      const ni = (Array.isArray(newIndices) ? newIndices : [newIndices]).map((i) => (i < 0 ? n + i : i));
      const out: Obj[] = new Array(n);
      ni.forEach((to, j) => (out[to] = moving[j]));
      let k = 0;
      for (let i = 0; i < n; i++) if (out[i] === undefined) out[i] = rest[k++];
      g.data = out;
    }
    await render(g, currentFigure(g), true);
    return g;
  });
}

/** Animations are not accelerated yet: hand the chart to Plotly and animate there. */
export function animate(gd: GD, frameOrGroup?: unknown, opts?: unknown): Promise<unknown> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine !== 'plotly') await renderWithPlotly(g, currentFigure(g), true, ['Plotly.animate']);
    return withPlotly((P) => P.animate(g, frameOrGroup, opts));
  });
}

export function purge(gd: GD): GraphDiv {
  const g = getGraphDiv(gd);
  epochs.set(g, (epochs.get(g) ?? 0) + 1);
  queues.delete(g);
  if (g._hyperplotEngine === 'plotly') {
    // Plotly.purge is synchronous: a deferred purge would land in the middle
    // of whatever plots into this div next
    const P = loadedPlotly();
    if (P) P.purge(g);
    else void loadPlotly().then((L) => L.purge(g));
    delete g._hyperplotEngine;
    return g;
  }
  destroyGpu(g);
  const r = g as unknown as Obj;
  for (const k of ['data', 'layout', '_fullData', '_fullLayout', '_context', '_transitionData', '_hoverdata', '_hyperplotEngine']) {
    delete r[k];
  }
  return g;
}

function figureFor(gd: GD | Obj): Obj {
  if (gd && typeof gd === 'object' && !(gd instanceof HTMLElement)) return gd as Obj;
  const g = getGraphDiv(gd as GD);
  return { data: g.data, layout: g.layout };
}

/** The accelerated chart that can export itself at the requested size, if any. */
function exportable(gd: GD | Obj, opts: Obj | undefined): Chart | null {
  if (!gd || typeof gd !== 'object' || !(gd instanceof HTMLElement)) {
    if (typeof gd !== 'string') return null;
  }
  const g = getGraphDiv(gd as GD);
  const chart = g._hyperplotEngine === 'gpu' ? chartOf(g) : undefined;
  if (!chart || !g._fullLayout) return null;
  const fl = g._fullLayout as Obj;
  // a different output size means a different layout: Plotly renders that one
  const sized = (k: 'width' | 'height') => opts?.[k] !== undefined && opts[k] !== null && opts[k] !== fl[k];
  return sized('width') || sized('height') ? null : chart;
}

/** Plotly.toImage: accelerated charts export their own GPU frame; others go through Plotly. */
export function toImage(gd: GD | Obj, opts?: Obj): Promise<string> {
  const chart = exportable(gd, opts);
  if (chart) return chart.toImage(opts ?? {});
  const fig = figureFor(gd);
  return loadPlotly().then((P) => P.toImage(fig, opts));
}

export async function downloadImage(gd: GD | Obj, opts?: Obj): Promise<string> {
  const chart = exportable(gd, opts);
  if (chart) {
    const url = await chart.toImage(opts ?? {});
    const title = String((chart.fullLayout.title.text || 'newplot')).replace(/<[^>]*>/g, '').trim() || 'newplot';
    download(url, opts?.filename || title, opts?.format || 'png');
    return url;
  }
  const fig = figureFor(gd);
  return loadPlotly().then((P) => P.downloadImage(fig, opts));
}

/**
 * Hand a chart to Plotly and press one of Plotly's own modebar buttons, for
 * actions we do not implement (e.g. "Share chart", which uploads to Plotly's
 * cloud only after Plotly's own confirmation dialog).
 */
function handover(gd: GraphDiv, button: string): Promise<unknown> {
  return enqueue(gd, async () => {
    await renderWithPlotly(gd, currentFigure(gd), true, [`modebar: ${button}`]);
    const btn = Array.from(gd.querySelectorAll<HTMLElement>('.modebar-btn')).find((b) => {
      const t = b.getAttribute('data-title') ?? '';
      return button === 'sendChartToCloud' ? /share|cloud/i.test(t) : b.getAttribute('data-attr') === button;
    });
    btn?.click();
    return gd;
  });
}

/**
 * Plotly.validate returns undefined for a valid figure. Until the schema-driven
 * validator ships we only report attributes that would fall back.
 */
export function validate(data: unknown, layout: unknown): unknown {
  const r = checkFigure(data, layout);
  return r.accelerated ? undefined : r.reasons.map((path) => ({ code: 'hyperplot-fallback', path, msg: `${path} renders via Plotly` }));
}

function resize(gd: GD): Promise<GraphDiv> {
  const g = getGraphDiv(gd);
  return enqueue(g, async () => {
    if (g._hyperplotEngine === 'plotly') {
      await withPlotly((P) => P.Plots.resize(g));
      return g;
    }
    await chartOf(g)?.resize();
    return g;
  });
}

export const Plots = { resize };

/** Plotly.register adds trace modules; with per-trace packages it is a no-op. */
export function register(_modules: unknown) {}
export function setPlotConfig(_config: unknown) {}

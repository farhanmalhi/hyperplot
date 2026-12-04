/// <reference lib="webworker" />
/**
 * The shared render worker: one WebGL2 context on a worker-owned
 * OffscreenCanvas serves every chart on the page. Each chart renders at its
 * own size and the frame is transferred to the main thread as an ImageBitmap.
 */
import type { Column, MainToWorker, TraceStyle, ViewState, WorkerToMain } from '../engine/protocol';
import { Renderer, analyse, analyseGrid, emptyTrace, ingestColumn, ingestImplicit, type TraceData } from './renderer';
import { warmUp } from './warmup';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** Max time per background slice so frames keep flowing. */
const SLICE_MS = 6;

interface ChartState {
  id: number;
  traces: (TraceData | undefined)[];
  styles: TraceStyle[];
  /** trace indices in paint order (undefined = index order) */
  order: number[] | undefined;
  view: ViewState | null;
  frameId: number;
  dirty: boolean;
  paused: boolean;
  /** render serial, used to know whether a trace's id buffer is current */
  serial: number;
  /** a frame has been sent (the first one skips the vsync wait) */
  shown: boolean;
}

let renderer: Renderer | null = null;
const charts = new Map<number, ChartState>();
let frameQueued = false;

function post(m: WorkerToMain, transfer: Transferable[] = []) {
  ctx.postMessage(m, transfer);
}

const raf: (cb: () => void) => void =
  typeof ctx.requestAnimationFrame === 'function' ? (cb) => ctx.requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16);

function requestFrame() {
  if (frameQueued) return;
  frameQueued = true;
  raf(frame);
}

/** A chart's first frame renders as soon as possible instead of at the next vsync. */
const nowChannel = new MessageChannel();
nowChannel.port1.onmessage = () => frame();
function frameNow() {
  nowChannel.port2.postMessage(0);
}

/** Warm-up runs once, when the shaders are ready and before any chart needs the GPU. */
let warmed = false;
function warmWhenReady() {
  if (warmed || !renderer || !renderer.alive) return;
  if (!renderer.programsReady()) {
    setTimeout(warmWhenReady, 4);
    return;
  }
  warmed = true;
  try {
    warmUp(renderer);
  } catch {
    // best effort: a real chart simply pays the first-draw cost
  }
}

function markDirty(c: ChartState) {
  c.dirty = true;
  requestFrame();
}

function frame() {
  frameQueued = false;
  if (!renderer || !renderer.alive) return;
  warmed = true; // a real chart is drawing; no warm-up needed any more
  // shaders compile off-thread (KHR_parallel_shader_compile); wait for them
  if (!renderer.programsReady()) {
    requestFrame();
    return;
  }
  for (const c of charts.values()) {
    if (!c.dirty || c.paused || !c.view) continue;
    c.dirty = false;
    c.shown = true;
    c.serial++;
    const t0 = performance.now();
    const { lod, pending } = renderer.render(c.view, c.traces, c.styles, c.serial, c.order);
    const bitmap = renderer.canvas.transferToImageBitmap();
    post(
      {
        t: 'frame',
        chart: c.id,
        info: { frameId: c.frameId, cpuMs: performance.now() - t0, lod, gpu: { ...renderer.gpuMs }, mem: renderer.memory(c.traces) },
        bitmap,
      },
      [bitmap],
    );
    if (pending) schedulePump();
    requestResiduals(c);
  }
}

/** Ask the main thread for float64 data of traces the view has zoomed past float32 precision. */
function requestResiduals(c: ChartState) {
  c.traces.forEach((t, i) => {
    if (!t || t.loState !== 'wanted') return;
    t.loState = 'requested';
    t.loGot.x = t.loGot.y = 0;
    post({ t: 'precise', chart: c.id, trace: i, gen: t.gen });
  });
}

function maybeResidualsReady(c: ChartState, t: TraceData) {
  if (t.loState !== 'requested' || t.loGot.x < t.n || t.loGot.y < t.n) return;
  renderer?.residualsReady(t);
  markDirty(c);
}

// Background work (incremental M4, LOD pyramids) in short slices between frames.
let pumpQueued = false;
const channel = new MessageChannel();
channel.port1.onmessage = pump;
function schedulePump() {
  if (pumpQueued) return;
  pumpQueued = true;
  channel.port2.postMessage(0);
}
function pump() {
  pumpQueued = false;
  if (!renderer) return;
  const deadline = performance.now() + SLICE_MS;
  let more = false;
  for (const c of charts.values()) {
    if (renderer.work(c.traces, deadline)) markDirty(c);
    more = more || renderer.hasPendingWork(c.traces);
  }
  if (more) schedulePump();
}

function chart(id: number): ChartState | undefined {
  return charts.get(id);
}

function traceFor(c: ChartState, index: number, gen: number): TraceData | undefined {
  const t = c.traces[index];
  return t && t.gen === gen ? t : undefined;
}

function maybeFinalize(c: ChartState, index: number, t: TraceData) {
  if (t.ready) return;
  for (const col of t.cols) if (t.got[col] < t.n) return;
  t.ready = true;
  t.ext = analyse(t, index);
  post({ t: 'extents', chart: c.id, ext: t.ext });
  markDirty(c);
}

ctx.onmessage = (e: MessageEvent<MainToWorker>) => {
  const m = e.data;
  if (m.t === 'init') {
    try {
      const canvas = new OffscreenCanvas(1, 1);
      renderer = new Renderer(canvas, () => {
        for (const c of charts.values()) {
          for (const t of c.traces) if (t) renderer!.forgetGpu(t);
          markDirty(c);
        }
      });
      post({ t: 'ready', renderer: renderer.rendererName, maxPointSize: renderer.maxPointSize });
      if (m.warm) warmWhenReady();
    } catch (err) {
      post({ t: 'fatal', message: String((err as Error)?.message ?? err) });
    }
    return;
  }
  if (m.t === 'chart') {
    if (m.op === 'create') {
      charts.set(m.chart, { id: m.chart, traces: [], styles: [], order: undefined, view: null, frameId: 0, dirty: false, paused: false, serial: 0, shown: false });
    } else {
      const c = charts.get(m.chart);
      if (c && renderer) for (const t of c.traces) if (t) renderer.releaseGpu(t);
      charts.delete(m.chart);
    }
    return;
  }
  const c = chart(m.chart);
  if (!c) return;
  switch (m.t) {
    case 'begin': {
      const old = c.traces[m.trace];
      if (old && renderer) renderer.releaseGpu(old);
      c.traces[m.trace] = emptyTrace(m.gen, m.n, m.cols);
      break;
    }
    case 'column': {
      const t = traceFor(c, m.trace, m.gen);
      if (!t) break;
      ingestColumn(t, m.col, m.offset, m.data, m.lo);
      if (m.lo) maybeResidualsReady(c, t);
      else maybeFinalize(c, m.trace, t);
      break;
    }
    case 'implicit': {
      const t = traceFor(c, m.trace, m.gen);
      if (!t) break;
      ingestImplicit(t, m.col as Column, m.v0, m.dv, m.lo);
      if (m.lo) maybeResidualsReady(c, t);
      else maybeFinalize(c, m.trace, t);
      break;
    }
    case 'grid': {
      const old = c.traces[m.trace];
      if (old && renderer) renderer.releaseGpu(old);
      const t = emptyTrace(m.gen, m.rows * m.cols, []);
      t.grid = { rows: m.rows, cols: m.cols, z: m.z, xEdges: m.xEdges, yEdges: m.yEdges, method: m.method };
      t.ready = true;
      t.ext = analyseGrid(t, m.trace);
      c.traces[m.trace] = t;
      post({ t: 'extents', chart: c.id, ext: t.ext });
      markDirty(c);
      break;
    }
    case 'traces': {
      c.styles = m.styles;
      c.order = m.order;
      for (let i = c.styles.length; i < c.traces.length; i++) {
        const t = c.traces[i];
        if (t && renderer) renderer.releaseGpu(t);
      }
      c.traces.length = Math.min(c.traces.length, c.styles.length);
      markDirty(c);
      break;
    }
    case 'view': {
      c.view = m.view;
      c.frameId = m.frameId;
      c.dirty = true;
      if (!c.shown && c.traces.some((t) => t?.ready)) frameNow();
      else requestFrame();
      break;
    }
    case 'pause': {
      c.paused = m.paused;
      if (!m.paused) markDirty(c);
      break;
    }
    case 'hover': {
      const ok = renderer && c.view && renderer.programsReady();
      const hit = ok ? renderer!.pick(c.view!, c.traces, c.styles, m.px, m.py, m.radius, c.serial) : null;
      post({ t: 'hover', chart: c.id, id: m.id, hit });
      requestResiduals(c);
      break;
    }
  }
};

/// <reference lib="webworker" />
import type { MainToWorker, TraceStyle, ViewState, WorkerToMain } from '../engine/protocol';
import { Renderer, analyse, emptyTrace, type TraceData } from './renderer';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

/** Max time per background slice so frames keep flowing. */
const SLICE_MS = 6;

let renderer: Renderer | null = null;
const traces: (TraceData | undefined)[] = [];
let styles: TraceStyle[] = [];
let view: ViewState | null = null;
let frameId = 0;
let frameQueued = false;

function post(m: WorkerToMain) {
  ctx.postMessage(m);
}

const raf: (cb: () => void) => void =
  typeof ctx.requestAnimationFrame === 'function'
    ? (cb) => ctx.requestAnimationFrame(cb)
    : (cb) => setTimeout(cb, 16);

function requestFrame() {
  if (frameQueued) return;
  frameQueued = true;
  raf(frame);
}

function frame() {
  frameQueued = false;
  if (!renderer || !view || !renderer.alive) return;
  const t0 = performance.now();
  const { lod, pending } = renderer.render(view, traces, styles);
  post({ t: 'frame', info: { frameId, cpuMs: performance.now() - t0, lod, gpu: { ...renderer.gpuMs } } });
  if (pending) schedulePump();
}

// Background work (incremental M4) in short slices between frames.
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
  if (renderer.work(traces, performance.now() + SLICE_MS)) requestFrame();
  if (renderer.hasPendingWork(traces)) schedulePump();
}

function traceFor(index: number, gen: number, total: number): TraceData {
  let t = traces[index];
  if (!t || t.gen !== gen) {
    if (t && renderer) renderer.releaseGpu(t);
    t = traces[index] = emptyTrace(gen, total);
  }
  return t;
}

function maybeFinalize(index: number, t: TraceData) {
  if (t.ready || t.gotX < t.n || t.gotY < t.n) return;
  t.ready = true;
  t.ext = analyse(t, index);
  post({ t: 'extents', ext: t.ext });
  requestFrame();
}

ctx.onmessage = (e: MessageEvent<MainToWorker>) => {
  const m = e.data;
  switch (m.t) {
    case 'init': {
      try {
        renderer = new Renderer(m.canvas, () => {
          for (const t of traces) if (t) renderer!.forgetGpu(t);
          requestFrame();
        });
        post({ t: 'ready', renderer: renderer.rendererName, maxPointSize: renderer.maxPointSize });
      } catch (err) {
        post({ t: 'fatal', message: String((err as Error)?.message ?? err) });
      }
      break;
    }
    case 'column': {
      const t = traceFor(m.trace, m.gen, m.total);
      const key = m.col;
      if (m.offset === 0 && m.data.length === m.total) {
        t[key] = m.data;
      } else {
        if (!t[key]) t[key] = new Float64Array(m.total);
        t[key]!.set(m.data, m.offset);
      }
      if (key === 'x') t.gotX += m.data.length;
      else t.gotY += m.data.length;
      maybeFinalize(m.trace, t);
      break;
    }
    case 'implicit': {
      const t = traceFor(m.trace, m.gen, m.total);
      const arr = new Float64Array(m.total);
      for (let i = 0; i < m.total; i++) arr[i] = m.v0 + m.dv * i;
      t[m.col] = arr;
      if (m.col === 'x') t.gotX = m.total;
      else t.gotY = m.total;
      maybeFinalize(m.trace, t);
      break;
    }
    case 'traces': {
      styles = m.styles;
      for (let i = styles.length; i < traces.length; i++) {
        const t = traces[i];
        if (t && renderer) renderer.releaseGpu(t);
      }
      traces.length = Math.min(traces.length, styles.length);
      requestFrame();
      break;
    }
    case 'view': {
      view = m.view;
      frameId = m.frameId;
      requestFrame();
      break;
    }
    case 'hover': {
      const hit = renderer && view ? renderer.pick(view, traces, styles, m.px, m.py, m.radius) : null;
      post({ t: 'hover', id: m.id, hit });
      break;
    }
    case 'dispose': {
      if (renderer) for (const t of traces) if (t) renderer.releaseGpu(t);
      traces.length = 0;
      renderer = null;
      ctx.close();
      break;
    }
  }
};

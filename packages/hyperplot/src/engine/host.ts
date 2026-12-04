/**
 * Main-thread side of the shared render worker. One worker (and one WebGL2
 * context) serves every chart on the page, so charts after the first start
 * instantly and dashboards are not limited by the browser's context cap.
 *
 * Columns move to the worker in chunks, yielding between them so no single
 * task exceeds a few ms no matter how large the input is (PRD 6.2).
 */
import workerSource from 'virtual:hyperplot-worker';
import type { Column, FrameInfo, HoverHit, MainToWorker, TraceExtents, TraceStyle, ViewState, WorkerToMain } from './protocol';
import { cleanNumber } from '../layout/defaults';

/** Main-thread slice budget before yielding back to the app. */
const SLICE_MS = 4;
const TYPED_CHUNK = 1 << 20;
const ARRAY_CHUNK = 1 << 17;

const DISPOSED_FRAME: FrameInfo = { frameId: -1, cpuMs: 0, lod: [] };

type TrustedTypesLike = {
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): { createScriptURL(url: string): unknown };
};
let policy: { createScriptURL(url: string): unknown } | null | undefined;

/**
 * Pages enforcing Trusted Types (require-trusted-types-for 'script') reject
 * plain string worker URLs. Allow-list the policy with CSP `trusted-types hyperplot`.
 */
function scriptUrl(url: string): string {
  const tt = (globalThis as { trustedTypes?: TrustedTypesLike }).trustedTypes;
  if (!tt) return url;
  if (policy === undefined) {
    try {
      policy = tt.createPolicy('hyperplot', { createScriptURL: (u) => u });
    } catch {
      policy = null; // policy name not allowed; the Worker call decides
    }
  }
  return (policy ? policy.createScriptURL(url) : url) as string;
}

type SchedulerLike = { yield?: () => Promise<void> };
export function yieldToMain(): Promise<void> {
  const s = (globalThis as { scheduler?: SchedulerLike }).scheduler;
  if (s && typeof s.yield === 'function') return s.yield();
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });
}

export interface ColumnSource {
  values?: ArrayLike<unknown> | null;
  /** implicit coordinates (x0/dx) when values are absent */
  v0: number;
  dv: number;
  /** convert each value (e.g. date strings to ms); defaults to cleanNumber */
  convert?: (v: unknown) => number;
}

interface ReadyInfo {
  renderer: string;
  maxPointSize: number;
}

/** The page-wide worker. Recreated only if the first one failed to start. */
class SharedEngine {
  worker: Worker | null = null;
  readonly ready: Promise<ReadyInfo>;
  private routes = new Map<number, EngineHost>();
  private blobUrl: string | null = null;
  failed: Error | null = null;

  constructor(workerUrl?: string, warm = false) {
    let resolve!: (v: ReadyInfo) => void;
    let reject!: (e: Error) => void;
    this.ready = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.ready.catch(() => {});
    try {
      if (workerUrl) this.worker = new Worker(scriptUrl(workerUrl));
      else {
        this.blobUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
        this.worker = new Worker(scriptUrl(this.blobUrl));
      }
    } catch (err) {
      // CSP worker-src or Trusted Types blocked the worker: charts fall back to Plotly
      this.failed = new Error(
        `worker blocked (${(err as Error)?.message ?? err}); allow worker-src blob: and trusted-types hyperplot, or set config.hyperplot.workerUrl`,
      );
      reject(this.failed);
      return;
    }
    this.worker.onmessage = (e: MessageEvent<WorkerToMain>) => {
      const m = e.data;
      if (m.t === 'ready') return resolve({ renderer: m.renderer, maxPointSize: m.maxPointSize });
      if (m.t === 'fatal') {
        this.failed = new Error(m.message);
        reject(this.failed);
        for (const h of this.routes.values()) h.onFatal(m.message);
        return;
      }
      this.routes.get(m.chart)?.receive(m);
    };
    this.worker.onerror = (e) => {
      this.failed = new Error(e.message || 'worker failed to start');
      reject(this.failed);
      for (const h of this.routes.values()) h.onFatal(this.failed.message);
    };
    this.post({ t: 'init', warm });
  }

  post(m: MainToWorker, transfer: Transferable[] = []) {
    this.worker?.postMessage(m, transfer);
  }

  attach(id: number, host: EngineHost) {
    this.routes.set(id, host);
    this.post({ t: 'chart', chart: id, op: 'create' });
  }

  detach(id: number) {
    this.routes.delete(id);
    this.post({ t: 'chart', chart: id, op: 'dispose' });
  }
}

let shared: SharedEngine | null = null;
let nextChartId = 1;

/** Page-wide options (Hyperplot.configure). */
export const engineOptions: { workerUrl?: string; prewarm: boolean } = { prewarm: true };

function engine(workerUrl?: string, warm = false): SharedEngine {
  if (!shared || shared.failed) shared = new SharedEngine(workerUrl ?? engineOptions.workerUrl, warm);
  return shared;
}

/**
 * Start the shared worker, its WebGL context, the shader compiles and a
 * warm-up draw now, so the first chart only pays for its own data. Runs
 * automatically when the browser is idle after import, unless
 * `configure({ prewarm: false })` is called first.
 */
export function prewarm(): boolean {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return false;
  if (shared && !shared.failed) return true;
  return !engine(undefined, true).failed;
}

let prewarmScheduled = false;
/** Schedule the automatic pre-warm (browser main thread only). */
export function schedulePrewarm() {
  if (prewarmScheduled || typeof window === 'undefined' || typeof document === 'undefined') return;
  prewarmScheduled = true;
  const run = () => {
    if (engineOptions.prewarm) prewarm();
  };
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(run, { timeout: 2000 });
  else setTimeout(run, 200);
}

/** Per-chart handle on the shared worker. */
export class EngineHost {
  readonly id = nextChartId++;
  private engine: SharedEngine;
  private frameId = 0;
  private lastFrame = 0;
  private lastInfo: FrameInfo = DISPOSED_FRAME;
  private frameWaiters: { id: number; resolve: (f: FrameInfo) => void }[] = [];
  private hoverSeq = 0;
  private hoverWaiters = new Map<number, (h: HoverHit | null) => void>();
  readonly ready: Promise<ReadyInfo>;
  onExtents: (ext: TraceExtents) => void = () => {};
  onFrame: (info: FrameInfo, bitmap: ImageBitmap | null) => void = () => {};
  onFatal: (message: string) => void = () => {};
  /** replace a hit's worker-side (float32-derived) values with exact ones */
  refineHit: (hit: HoverHit) => void = () => {};
  /** the worker needs float64 data for a trace (deep zoom): re-send its columns with `lo` */
  onPrecise: (trace: number, gen: number) => void = () => {};
  disposed = false;

  constructor(opts: { workerUrl?: string } = {}) {
    this.engine = engine(opts.workerUrl);
    this.ready = this.engine.ready;
    if (!this.engine.failed) this.engine.attach(this.id, this);
  }

  /** Called by the shared engine with messages for this chart. */
  receive(m: WorkerToMain) {
    if (this.disposed) {
      if (m.t === 'frame') m.bitmap?.close();
      return;
    }
    switch (m.t) {
      case 'extents':
        this.onExtents(m.ext);
        break;
      case 'precise':
        this.onPrecise(m.trace, m.gen);
        break;
      case 'frame': {
        this.lastFrame = m.info.frameId;
        this.lastInfo = m.info;
        this.onFrame(m.info, m.bitmap);
        const keep: typeof this.frameWaiters = [];
        for (const w of this.frameWaiters) {
          if (w.id <= m.info.frameId) w.resolve(m.info);
          else keep.push(w);
        }
        this.frameWaiters = keep;
        break;
      }
      case 'hover': {
        const w = this.hoverWaiters.get(m.id);
        this.hoverWaiters.delete(m.id);
        if (m.hit) this.refineHit(m.hit);
        if (w) w(m.hit);
        break;
      }
    }
  }

  private post(m: MainToWorker, transfer: Transferable[] = []) {
    if (!this.disposed) this.engine.post(m, transfer);
  }

  /** Start a new generation of a scatter trace: the columns that will follow. */
  begin(trace: number, gen: number, n: number, cols: Column[]) {
    this.post({ t: 'begin', chart: this.id, trace, gen, n, cols });
  }

  /**
   * Send one column. Resolves when every chunk has been posted.
   * `isCurrent` lets a newer upload of the same trace cancel this one.
   */
  async sendColumn(trace: number, gen: number, col: Column, src: ColumnSource, total: number, isCurrent: () => boolean, lo = false) {
    const v = src.values;
    if (!v) {
      this.post({ t: 'implicit', chart: this.id, trace, gen, col, v0: src.v0, dv: src.dv, lo });
      return;
    }
    let sliceStart = performance.now();
    const typed = ArrayBuffer.isView(v);
    const convert = src.convert;
    const chunk = typed && !convert ? TYPED_CHUNK : ARRAY_CHUNK;
    for (let off = 0; off < total; off += chunk) {
      if (!isCurrent() || this.disposed) return;
      const end = Math.min(total, off + chunk);
      let out: Float64Array;
      if (v instanceof Float64Array && !convert) {
        out = v.slice(off, end);
      } else if (typed && !convert) {
        out = new Float64Array(end - off);
        out.set((v as unknown as Float32Array).subarray(off, end));
      } else {
        out = new Float64Array(end - off);
        const arr = v as ArrayLike<unknown>;
        const f = convert ?? cleanNumber;
        for (let i = off; i < end; i++) {
          const e = arr[i];
          out[i - off] = typeof e === 'number' && !convert ? e : f(e);
        }
      }
      this.post({ t: 'column', chart: this.id, trace, gen, col, offset: off, data: out, lo }, [out.buffer]);
      if (performance.now() - sliceStart > SLICE_MS) {
        await yieldToMain();
        sliceStart = performance.now();
      }
    }
  }

  /** Send a heatmap matrix (already flattened) and its cell edges. */
  sendGrid(trace: number, gen: number, rows: number, cols: number, z: Float32Array, xEdges: Float64Array, yEdges: Float64Array, method?: 'fast' | 'default') {
    this.post({ t: 'grid', chart: this.id, trace, gen, rows, cols, z, xEdges, yEdges, method }, [z.buffer, xEdges.buffer, yEdges.buffer]);
  }

  setStyles(styles: TraceStyle[], order?: number[]) {
    // lookup tables are copied (structured clone) so styles stay reusable on the main thread
    this.post({ t: 'traces', chart: this.id, styles, order });
  }

  setView(view: ViewState): number {
    const id = ++this.frameId;
    this.post({ t: 'view', chart: this.id, view, frameId: id });
    return id;
  }

  setPaused(paused: boolean) {
    this.post({ t: 'pause', chart: this.id, paused });
  }

  /** Resolves when the worker has rendered frame `id` (or a later one). */
  waitFrame(id: number): Promise<FrameInfo> {
    return new Promise((resolve) => {
      if (this.disposed) resolve(DISPOSED_FRAME);
      // already shown: don't wait for a frame that will never come
      else if (this.lastFrame >= id) resolve(this.lastInfo);
      else this.frameWaiters.push({ id, resolve });
    });
  }

  get renderedFrame() {
    return this.lastFrame;
  }

  hover(px: number, py: number, radius: number): Promise<HoverHit | null> {
    const id = ++this.hoverSeq;
    return new Promise((resolve) => {
      if (this.disposed) return resolve(null);
      this.hoverWaiters.set(id, resolve);
      this.post({ t: 'hover', chart: this.id, id, px, py, radius });
    });
  }

  dispose() {
    if (this.disposed) return;
    this.engine.detach(this.id);
    this.disposed = true;
    for (const w of this.hoverWaiters.values()) w(null);
    this.hoverWaiters.clear();
    // settle pending plots so callers can observe the purge instead of hanging
    for (const w of this.frameWaiters) w.resolve(DISPOSED_FRAME);
    this.frameWaiters = [];
  }
}

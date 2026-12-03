/**
 * Main-thread side of the render worker. Moves columns to the worker in
 * chunks, yielding between them so no single task exceeds a few ms no matter
 * how large the input is (PRD 6.2: no long tasks on the main thread).
 */
import workerSource from 'virtual:hyperplot-worker';
import type { FrameInfo, HoverHit, MainToWorker, TraceExtents, TraceStyle, ViewState, WorkerToMain } from './protocol';
import { cleanNumber } from '../layout/defaults';

/** Main-thread slice budget before yielding back to the app. */
const SLICE_MS = 4;
const TYPED_CHUNK = 1 << 20;
const ARRAY_CHUNK = 1 << 17;

const DISPOSED_FRAME: FrameInfo = { frameId: -1, cpuMs: 0, lod: [] };

let blobUrl: string | null = null;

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

function createWorker(url?: string): Worker {
  if (url) return new Worker(scriptUrl(url));
  if (!blobUrl) blobUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  return new Worker(scriptUrl(blobUrl));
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
}

export class EngineHost {
  private worker: Worker;
  private frameId = 0;
  private lastFrame = 0;
  private frameWaiters: { id: number; resolve: (f: FrameInfo) => void }[] = [];
  private hoverSeq = 0;
  private hoverWaiters = new Map<number, (h: HoverHit | null) => void>();
  readonly ready: Promise<{ renderer: string; maxPointSize: number }>;
  onExtents: (ext: TraceExtents) => void = () => {};
  onFrame: (info: FrameInfo) => void = () => {};
  onFatal: (message: string) => void = () => {};
  disposed = false;

  constructor(canvas: OffscreenCanvas, opts: { workerUrl?: string } = {}) {
    let resolveReady!: (v: { renderer: string; maxPointSize: number }) => void;
    let rejectReady!: (e: Error) => void;
    this.ready = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    this.ready.catch(() => {});
    try {
      this.worker = createWorker(opts.workerUrl);
    } catch (err) {
      // CSP worker-src or Trusted Types blocked the worker: the API layer falls back to Plotly
      this.worker = null as unknown as Worker;
      this.disposed = true;
      rejectReady(new Error(`worker blocked (${(err as Error)?.message ?? err}); allow worker-src blob: and trusted-types hyperplot, or set config.hyperplot.workerUrl`));
      return;
    }
    this.worker.onmessage = (e: MessageEvent<WorkerToMain>) => {
      const m = e.data;
      switch (m.t) {
        case 'ready':
          resolveReady({ renderer: m.renderer, maxPointSize: m.maxPointSize });
          break;
        case 'fatal':
          rejectReady(new Error(m.message));
          this.onFatal(m.message);
          break;
        case 'extents':
          this.onExtents(m.ext);
          break;
        case 'frame': {
          this.lastFrame = m.info.frameId;
          this.onFrame(m.info);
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
          if (w) w(m.hit);
          break;
        }
      }
    };
    this.worker.onerror = (e) => {
      const msg = e.message || 'worker failed to start';
      rejectReady(new Error(msg));
      this.onFatal(msg);
    };
    this.post({ t: 'init', canvas }, [canvas]);
  }

  private post(m: MainToWorker, transfer: Transferable[] = []) {
    if (!this.disposed) this.worker.postMessage(m, transfer);
  }

  /**
   * Send one coordinate column. Resolves when every chunk has been posted.
   * `isCurrent` lets a newer upload of the same trace cancel this one.
   */
  async sendColumn(trace: number, gen: number, col: 'x' | 'y', src: ColumnSource, total: number, isCurrent: () => boolean) {
    const v = src.values;
    if (!v) {
      this.post({ t: 'implicit', trace, gen, col, total, v0: src.v0, dv: src.dv });
      return;
    }
    let sliceStart = performance.now();
    const typed = ArrayBuffer.isView(v);
    const chunk = typed ? TYPED_CHUNK : ARRAY_CHUNK;
    for (let off = 0; off < total; off += chunk) {
      if (!isCurrent() || this.disposed) return;
      const end = Math.min(total, off + chunk);
      let out: Float64Array;
      if (v instanceof Float64Array) {
        out = v.slice(off, end);
      } else if (typed) {
        out = new Float64Array(end - off);
        out.set((v as unknown as Float32Array).subarray(off, end));
      } else {
        out = new Float64Array(end - off);
        const arr = v as ArrayLike<unknown>;
        for (let i = off; i < end; i++) {
          const e = arr[i];
          out[i - off] = typeof e === 'number' ? e : cleanNumber(e);
        }
      }
      this.post({ t: 'column', trace, gen, col, offset: off, total, data: out }, [out.buffer]);
      if (performance.now() - sliceStart > SLICE_MS) {
        await yieldToMain();
        sliceStart = performance.now();
      }
    }
  }

  setStyles(styles: TraceStyle[]) {
    this.post({ t: 'traces', styles });
  }

  setView(view: ViewState): number {
    const id = ++this.frameId;
    this.post({ t: 'view', view, frameId: id });
    return id;
  }

  /** Resolves when the worker has rendered frame `id` (or a later one). */
  waitFrame(id: number): Promise<FrameInfo> {
    return new Promise((resolve) => {
      if (this.disposed) resolve(DISPOSED_FRAME);
      else this.frameWaiters.push({ id, resolve });
    });
  }

  get renderedFrame() {
    return this.lastFrame;
  }

  hover(px: number, py: number, radius: number): Promise<HoverHit | null> {
    const id = ++this.hoverSeq;
    return new Promise((resolve) => {
      this.hoverWaiters.set(id, resolve);
      this.post({ t: 'hover', id, px, py, radius });
    });
  }

  dispose() {
    if (this.disposed) return;
    this.post({ t: 'dispose' });
    this.disposed = true;
    setTimeout(() => this.worker.terminate(), 50);
    for (const w of this.hoverWaiters.values()) w(null);
    this.hoverWaiters.clear();
    // settle pending plots so callers can observe the purge instead of hanging
    for (const w of this.frameWaiters) w.resolve(DISPOSED_FRAME);
    this.frameWaiters = [];
  }
}

/**
 * Messages exchanged between the main thread (EngineHost) and the render
 * worker. Everything that crosses this boundary is structured-clonable; large
 * columns travel as transferred Float64Array chunks.
 */

export type RGBA = [number, number, number, number];

export interface TraceStyle {
  /** curveNumber in the figure */
  index: number;
  visible: boolean;
  lines: boolean;
  markers: boolean;
  marker: { size: number; color: RGBA; opacity: number };
  line: { width: number; color: RGBA };
  /** trace-level opacity */
  opacity: number;
}

export interface PlotRect {
  /** CSS px from the canvas top-left */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ViewState {
  /** CSS px size of the whole canvas */
  width: number;
  height: number;
  dpr: number;
  plot: PlotRect;
  /** data-space ranges; may be reversed (r0 > r1) */
  xr: [number, number];
  yr: [number, number];
}

export type MainToWorker =
  | { t: 'init'; canvas: OffscreenCanvas }
  | {
      t: 'column';
      trace: number;
      gen: number;
      col: 'x' | 'y';
      offset: number;
      total: number;
      data: Float64Array;
    }
  | { t: 'implicit'; trace: number; gen: number; col: 'x' | 'y'; total: number; v0: number; dv: number }
  | { t: 'traces'; styles: TraceStyle[] }
  | { t: 'view'; view: ViewState; frameId: number }
  | { t: 'hover'; id: number; px: number; py: number; radius: number }
  | { t: 'dispose' };

export interface TraceExtents {
  trace: number;
  gen: number;
  count: number;
  /** number of points where both x and y are finite */
  finite: number;
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
  /** x is finite everywhere and non-decreasing */
  xSorted: boolean;
}

export interface HoverHit {
  trace: number;
  index: number;
  x: number;
  y: number;
  /** CSS px relative to the plot area */
  px: number;
  py: number;
  dist: number;
}

export interface FrameInfo {
  frameId: number;
  /** CPU time spent encoding the frame in the worker */
  cpuMs: number;
  /** per-trace description of the level of detail used */
  lod: string[];
  /** smoothed GPU time per pass in ms, when EXT_disjoint_timer_query_webgl2 is available */
  gpu?: Record<string, number>;
}

export type WorkerToMain =
  | { t: 'ready'; renderer: string; maxPointSize: number }
  | { t: 'fatal'; message: string }
  | { t: 'extents'; ext: TraceExtents }
  | { t: 'frame'; info: FrameInfo }
  | { t: 'hover'; id: number; hit: HoverHit | null };

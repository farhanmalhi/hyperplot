/**
 * Messages exchanged between the main thread and the shared render worker.
 * One worker and one WebGL2 context serve every chart on the page; each
 * message names its chart. Frames come back as ImageBitmaps.
 */

import type { AxisView } from '../worker/views';

export type RGBA = [number, number, number, number];

/** A colour scale resolved on the main thread: 256 RGBA entries plus the value range. */
export interface ScaleStyle {
  lut: Uint8Array;
  min: number;
  max: number;
}

export interface TraceStyle {
  /** curveNumber in the figure */
  index: number;
  kind: 'scatter' | 'heatmap';
  visible: boolean;
  lines: boolean;
  markers: boolean;
  /** `scale` set: per-point colours from the trace's `c` column */
  marker: { size: number; color: RGBA; opacity: number; scale: ScaleStyle | null };
  line: { width: number; color: RGBA };
  /** trace-level opacity */
  opacity: number;
  heatmap: { scale: ScaleStyle; smooth: boolean } | null;
  /** axis ids the trace is drawn on ('x', 'y2'); only read once the view carries `axes` */
  xaxis: string;
  yaxis: string;
  /** layer class rank (engine/order.ts LAYER_RANK; GL_RANK for scattergl) */
  rank: number;
}

export interface PlotRect {
  /** CSS px from the canvas top-left */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ViewState {
  /** CSS px size of the whole chart */
  width: number;
  height: number;
  dpr: number;
  plot: PlotRect;
  /** data-space ranges (dates in ms); may be reversed (r0 > r1) */
  xr: [number, number];
  yr: [number, number];
  /** document CSS px of the chart's top-left (where the svg and canvas start before the browser snaps them) */
  page?: [number, number];
  /** per-axis geometry; only present with more than one subplot (then plot/xr/yr are the first subplot's) */
  axes?: Record<string, AxisView>;
}

export type Column = 'x' | 'y' | 'c';

export type MainToWorker =
  /** `warm`: run the synthetic warm-up draws once the shaders are ready (pre-warm) */
  | { t: 'init'; warm?: boolean }
  | { t: 'chart'; chart: number; op: 'create' | 'dispose' }
  /** start a new generation of a scatter trace's data: which columns will follow */
  | { t: 'begin'; chart: number; trace: number; gen: number; n: number; cols: Column[] }
  /** `lo`: a deep-zoom re-send; the worker keeps only the float32 residuals */
  | { t: 'column'; chart: number; trace: number; gen: number; col: Column; offset: number; data: Float64Array; lo?: boolean }
  | { t: 'implicit'; chart: number; trace: number; gen: number; col: Column; v0: number; dv: number; lo?: boolean }
  /** a heatmap's z matrix (row-major, NaN = gap) and cell edges in data space */
  | {
      t: 'grid';
      chart: number;
      trace: number;
      gen: number;
      rows: number;
      cols: number;
      z: Float32Array;
      xEdges: Float64Array;
      yEdges: Float64Array;
      /**
       * how Plotly draws it (traces/heatmap/plot.js): 'fast' (regular cells: an n x m image the browser
       * stretches) or 'default' (a W x H image of bricks rounded to CSS px); absent: find cells in data space
       */
      method?: 'fast' | 'default';
    }
  /** `order`: trace indices in paint order, bottom first (absent = index order) */
  | { t: 'traces'; chart: number; styles: TraceStyle[]; order?: number[] }
  | { t: 'view'; chart: number; view: ViewState; frameId: number }
  | { t: 'hover'; chart: number; id: number; px: number; py: number; radius: number }
  | { t: 'pause'; chart: number; paused: boolean };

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
  /** finite range of the colour column / heatmap z, when present */
  cmin?: number;
  cmax?: number;
}

export interface HoverHit {
  trace: number;
  index: number;
  x: number;
  y: number;
  /** colour value of the point, when the trace has a `c` column */
  c?: number;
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
  /** bytes held for this chart: worker typed arrays and GPU resources */
  mem?: { cpu: number; gpu: number };
}

export type WorkerToMain =
  | { t: 'ready'; renderer: string; maxPointSize: number }
  | { t: 'fatal'; message: string }
  | { t: 'extents'; chart: number; ext: TraceExtents }
  /** the view zoomed past float32 precision: re-send x/y with `lo: true` */
  | { t: 'precise'; chart: number; trace: number; gen: number }
  | { t: 'frame'; chart: number; info: FrameInfo; bitmap: ImageBitmap | null }
  | { t: 'hover'; chart: number; id: number; hit: HoverHit | null };

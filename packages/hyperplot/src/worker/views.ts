/**
 * Per-trace views for multi-subplot charts (pure; the renderer's draw code only
 * ever sees the ViewState of the trace's own subplot).
 */
import type { PlotRect } from '../engine/protocol';

export interface AxisView {
  /** CSS px of the axis' plot edge from the canvas top-left (x._offset / y._offset) */
  offset: number;
  /** CSS px length (x._length / y._length) */
  length: number;
  /** data-space range, may be reversed */
  r: [number, number];
}

/** ViewState plus the optional per-axis map (only present with more than one subplot) */
export interface ViewLike {
  width: number;
  height: number;
  dpr: number;
  plot: PlotRect;
  xr: [number, number];
  yr: [number, number];
  axes?: Record<string, AxisView>;
}

/**
 * The view a trace on axes (xaxis, yaxis) draws with. Without `view.axes` this
 * is `view` itself (single subplot); with it a view of that subplot; null when
 * an axis is not laid out (the trace is skipped). `cache` keeps object identity
 * stable within one render/pick call.
 */
export function traceView<V extends ViewLike>(view: V, xaxis = 'x', yaxis = 'y', cache?: Map<string, V>): V | null {
  if (!view.axes) return view;
  const key = xaxis + yaxis;
  const hit = cache?.get(key);
  if (hit) return hit;
  const xa = view.axes[xaxis];
  const ya = view.axes[yaxis];
  if (!xa || !ya) return null;
  const { axes: _axes, ...rest } = view;
  const v = { ...rest, plot: { x: xa.offset, y: ya.offset, w: xa.length, h: ya.length }, xr: xa.r, yr: ya.r } as unknown as V;
  cache?.set(key, v);
  return v;
}

/** per-subplot change key `(plot, dpr, xr, yr)`: the worker bumps the subplot's version when it changes */
export function subplotKey(v: Pick<ViewLike, 'plot' | 'dpr' | 'xr' | 'yr'>): string {
  const p = v.plot;
  return `${p.x},${p.y},${p.w},${p.h},${v.dpr},${v.xr[0]},${v.xr[1]},${v.yr[0]},${v.yr[1]}`;
}

/** keys of every subplot the view lays out: `{xy: key, x2y: key}`; one implicit 'xy' without axes */
export function subplotKeys(view: ViewLike, subplots?: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!view.axes) {
    out.xy = subplotKey(view);
    return out;
  }
  const cache = new Map<string, ViewLike>();
  for (const sp of subplots ?? []) {
    const m = /^(x\d*)(y\d*)$/.exec(sp);
    const tv = m ? traceView(view, m[1], m[2], cache) : null;
    if (tv) out[sp] = subplotKey(tv);
  }
  return out;
}

/** device-pixel rectangle of a plot rect at `dpr`, rounded like the renderer's plotViewport */
export function deviceRect(r: PlotRect, dpr: number): { x: number; y: number; w: number; h: number } {
  const x = Math.round(r.x * dpr);
  const y = Math.round(r.y * dpr);
  return { x, y, w: Math.round((r.x + r.w) * dpr) - x, h: Math.round((r.y + r.h) * dpr) - y };
}

/**
 * Viewport of a trace's plot rect inside a region layer whose snapped origin is
 * (layer.x, layer.y) in device px: x from the left, `y` from the canvas bottom
 * (GL), canvas `height` in device px.
 */
export function regionViewport(plot: PlotRect, layer: PlotRect, dpr: number, canvasHeight: number): { x: number; y: number; w: number; h: number } {
  const L = deviceRect(layer, dpr);
  const p = deviceRect(plot, dpr);
  const x = p.x - L.x;
  const top = p.y - L.y;
  return { x, y: canvasHeight - top - p.h, w: p.w, h: p.h };
}

/** CSS offset of a region layer's canvas from its rect origin: its snapped corner minus the rect corner */
export function regionOffset(layer: PlotRect, dpr: number): { x: number; y: number } {
  const L = deviceRect(layer, dpr);
  return { x: L.x / dpr - layer.x, y: L.y / dpr - layer.y };
}

/** worker canvas size class: round up to a multiple of 128 device px */
export function sizeClass(px: number): number {
  return Math.max(128, Math.ceil(px / 128) * 128);
}

/**
 * The plot rect scattergl draws into in Plotly (traces/scattergl/plot.js
 * getViewport, pixel ratio = dpr): the viewport is computed in fractional
 * device px from the bottom-left and WebGL truncates each of x, y, width and
 * height. Returned in CSS px from the top-left, in whole device px. `eps`
 * keeps products that are whole numbers up to rounding (domain * size) whole.
 */
export function glPlotRect(plot: PlotRect, chartHeight: number, dpr: number): PlotRect {
  const eps = 1e-6;
  const x = Math.trunc(plot.x * dpr + eps);
  const w = Math.trunc(plot.w * dpr + eps);
  const yb = Math.trunc((chartHeight - (plot.y + plot.h)) * dpr + eps);
  const h = Math.trunc(plot.h * dpr + eps);
  const top = Math.round(chartHeight * dpr) - yb - h;
  return { x: x / dpr, y: top / dpr, w: w / dpr, h: h / dpr };
}

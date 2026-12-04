/**
 * Layer plan of a multi-subplot chart: which canvases the worker renders and
 * which traces each draws. Pure (see design section 4.4).
 */
import type { SubplotLayout } from '../layout/subplots';
import type { PlotRect } from './protocol';
import { isGLType, subplotOf, type OrderTrace } from './order';

export interface LayerDef {
  index: number;
  /** 'chart': one full-chart canvas; 'region': a canvas sized to one subplot rectangle */
  mode: 'chart' | 'region';
  subplot: string | null;
  rect: PlotRect;
  traces: number[];
}

export const MAX_LAYERS = 32;

type LayersLayout = Pick<SubplotLayout, '_subplots' | '_plots' | '_size'>;

interface Entry {
  subplot: string;
  traces: number[];
}

/** consecutive traces of `order` on one subplot make one entry */
export function layerEntries(fd: readonly OrderTrace[], order: readonly number[]): Entry[] {
  const entries: Entry[] = [];
  for (const i of order) {
    const sp = subplotOf(fd[i]);
    const last = entries[entries.length - 1];
    if (last && last.subplot === sp) last.traces.push(i);
    else entries.push({ subplot: sp, traces: [i] });
  }
  return entries;
}

function rectOf(fl: LayersLayout, sp: string): PlotRect {
  const r = fl._plots[sp]?.rect;
  return r ? { x: r.x, y: r.y, w: r.w, h: r.h } : { x: fl._size.l, y: fl._size.t, w: fl._size.w, h: fl._size.h };
}

/** the rectangles of the regular (non-overlay) subplots, in subplot order */
export function regularRects(fl: LayersLayout): { id: string; rect: PlotRect }[] {
  const out: { id: string; rect: PlotRect }[] = [];
  for (const id of fl._subplots.cartesian) {
    const p = fl._plots[id];
    if (p && !p.mainplot) out.push({ id, rect: rectOf(fl, id) });
  }
  return out;
}

export function planLayers(fl: LayersLayout, fd: readonly OrderTrace[], order: readonly number[]): LayerDef[] {
  const entries = layerEntries(fd, order);
  if (entries.length <= 1) {
    const sp = entries[0]?.subplot ?? null;
    return [{ index: 0, mode: 'chart', subplot: sp, rect: sp ? rectOf(fl, sp) : { x: fl._size.l, y: fl._size.t, w: fl._size.w, h: fl._size.h }, traces: order.slice() }];
  }
  if (entries.length <= MAX_LAYERS) {
    return entries.map((e, index) => ({ index, mode: 'region' as const, subplot: e.subplot, rect: rectOf(fl, e.subplot), traces: e.traces }));
  }
  const rects = regularRects(fl).map((r) => r.rect);
  return [{ index: 0, mode: 'chart', subplot: null, rect: boundingRect(rects, fl), traces: order.slice() }];
}

function boundingRect(rects: PlotRect[], fl: LayersLayout): PlotRect {
  if (!rects.length) return { x: fl._size.l, y: fl._size.t, w: fl._size.w, h: fl._size.h };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** `clip-path: path(...)` value for the collapsed chart layer: the union of the regular subplot rects (relative to `origin`) */
export function unionClipPath(fl: LayersLayout, origin: { x: number; y: number } = { x: 0, y: 0 }): string {
  const parts = regularRects(fl).map(({ rect: r }) => {
    const x0 = r.x - origin.x, y0 = r.y - origin.y, x1 = x0 + r.w, y1 = y0 + r.h;
    return `M${x0},${y0}H${x1}V${y1}H${x0}Z`;
  });
  return `path('${parts.join('')}')`;
}

function overlaps(a: PlotRect, b: PlotRect, eps = 1e-6): boolean {
  return a.x < b.x + b.w - eps && b.x < a.x + a.w - eps && a.y < b.y + b.h - eps && b.y < a.y + a.h - eps;
}

/**
 * Insets (a regular subplot whose rectangle intersects an earlier regular one)
 * are accelerated only when the lower subplot (and its overlays) has no
 * SVG-pass traces, since Plotly's GL canvas sits above every inset background
 * and axis. Returns the reason to fall back, or null.
 */
export function insetFallback(fl: LayersLayout, fd: readonly OrderTrace[]): string | null {
  const regular = regularRects(fl);
  for (let j = 1; j < regular.length; j++) {
    for (let i = 0; i < j; i++) {
      if (!overlaps(regular[i].rect, regular[j].rect)) continue;
      const lower = regular[i].id;
      const group = new Set([lower, ...(fl._plots[lower]?.overlays ?? [])]);
      for (const t of fd) {
        if (t.visible === true && !isGLType(t.type) && group.has(subplotOf(t))) return `inset subplot ${regular[j].id} over ${lower}, which has SVG-pass traces`;
      }
    }
  }
  return null;
}

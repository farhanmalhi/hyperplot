/**
 * Paint order of the traces of a multi-subplot chart: the order Plotly paints
 * them, i.e. its DOM order for the SVG pass followed by the order
 * redrawReglTraces draws the regl scenes. Pure; checked against recorded
 * Plotly 4.3.1 orders (test/draworder.test.ts, bench/gen-fixtures-draworder.mjs).
 */
import type { SubplotLayout } from '../layout/subplots';

/** index of the trace's layer class in plots/cartesian/constants.js traceLayerClasses (imagelayer is 0) */
export const LAYER_RANK = { heatmap: 1, bar: 6, histogram: 6, box: 9, scatter: 12 } as const;
/** `TraceStyle.rank` of a scattergl trace: it paints after the whole SVG pass */
export const GL_RANK = 100;

/** the subset of Plotly's fullData entries the order depends on */
export interface OrderTrace {
  type: string;
  visible: unknown;
  /** axis ids ('x', 'y2') */
  xaxis: string;
  yaxis: string;
  /** calc length (trace._length); 0 traces get no GL slot */
  _length: number | null | undefined;
}

export function isGLType(type: string): boolean {
  return type === 'scattergl';
}

/** layer rank of a trace type (GL_RANK for scattergl, the scatter layer for unknown types) */
export function layerRank(type: string): number {
  if (isGLType(type)) return GL_RANK;
  return (LAYER_RANK as Record<string, number>)[type] ?? LAYER_RANK.scatter;
}

export function subplotOf(t: { xaxis: string; yaxis: string }): string {
  return t.xaxis + t.yaxis;
}

/**
 * Trace indices in paint order (bottom first). Invisible traces are left out.
 *
 * SVG pass: each regular subplot in subplot order, then its overlays (they live
 * in its overplot); inside one subplot the layer class decides, then the trace
 * index. GL pass: subplots by the first appearance of a visible, non-empty
 * scattergl trace; each subplot draws all its scattergl traces in index order.
 */
export function paintOrder(fl: Pick<SubplotLayout, '_subplots' | '_plots'>, fd: readonly OrderTrace[]): number[] {
  const out: number[] = [];
  for (const R of fl._subplots.cartesian) {
    const main = fl._plots[R];
    if (!main || main.mainplot) continue;
    for (const sp of [R, ...main.overlays]) {
      const idx: number[] = [];
      for (let i = 0; i < fd.length; i++) {
        const t = fd[i];
        if (!isGLType(t.type) && t.visible === true && subplotOf(t) === sp) idx.push(i);
      }
      idx.sort((a, b) => layerRank(fd[a].type) - layerRank(fd[b].type) || a - b);
      for (const i of idx) out.push(i);
    }
  }
  const glSubplots: string[] = [];
  for (const t of fd) {
    if (isGLType(t.type) && t.visible === true && t._length !== 0 && !glSubplots.includes(subplotOf(t))) glSubplots.push(subplotOf(t));
  }
  for (const sp of glSubplots) {
    for (let i = 0; i < fd.length; i++) {
      const t = fd[i];
      if (isGLType(t.type) && t.visible === true && subplotOf(t) === sp) out.push(i);
    }
  }
  return out;
}

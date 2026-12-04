/**
 * Which subplots a hover covers (plotly.js 4.3.1 components/fx/hover.js
 * `_hover`, line numbers below refer to that file), as pure functions.
 *
 * - `hoverSubplots`: the hovered subplot's list (hover.js 292-383): the
 *   subplots sharing the hovered axis (`hoversubplots: 'axis'` in x / y
 *   modes), then the overlaid subplots of the hovered one unless 'single'.
 *   Duplicates are kept: Plotly does not deduplicate the overlay concat, so
 *   `xaxes` can be `[x, x]`.
 * - `hoverPointer`: the cursor as data values on every axis of the list, the
 *   event's `pointerX` / `pointerY`, and the bounds check (476-521).
 * - `sortHoverData`: the sort of the hover points (838-864): points on the
 *   first axes first, each group by distance, then `orderRangePoints`.
 *
 * Nothing here reads the DOM or a chart; subplots and axes are the plain
 * shapes below (SubplotLayout satisfies them).
 */

/** the axis fields the list reads */
export interface HoverSubplotAxis {
  _id: string;
  /** subplots using this axis (SubplotAxis._subplotsWith) */
  _subplotsWith?: readonly string[];
}

/** fullLayout._plots[id] as the hover reads it; `overlays` are subplot ids (SubplotInfo.overlays) */
export interface HoverSubplotInfo<A extends HoverSubplotAxis = HoverSubplotAxis> {
  xaxis: A;
  yaxis: A;
  overlays: readonly string[];
}

export interface HoverSubplotLayout<A extends HoverSubplotAxis = HoverSubplotAxis> {
  _plots: Readonly<Record<string, HoverSubplotInfo<A> | undefined>>;
}

export type HoverSubplotsSetting = 'single' | 'overlaying' | 'axis';

export interface HoverSubplotList<A extends HoverSubplotAxis = HoverSubplotAxis> {
  /** subplot ids, duplicates kept */
  subplots: string[];
  /** xaArray / yaArray: the axes of each subplot in the list */
  xa: A[];
  ya: A[];
  /** the first axes: set only in x / y modes with hoversubplots 'axis' (selection and sorting restrict to them) */
  firstX?: A;
  firstY?: A;
}

/** the zindex suffix of a subplot id (constants.zindexSeparator) */
const ZINDEX_SEPARATOR = 'z';

/**
 * The subplots a hover on `hovered` (a subplot id, or the list the caller
 * passes to Fx.hover) covers. Returns null for an unknown subplot id, where
 * Plotly warns and gives up (the caller unhovers).
 *
 * @param hovermode the mode in effect (`evt.hovermode || layout.hovermode`)
 */
export function hoverSubplots<A extends HoverSubplotAxis>(
  fl: HoverSubplotLayout<A>,
  hovered: string | readonly string[],
  hovermode: string | false,
  hoversubplots: HoverSubplotsSetting,
): HoverSubplotList<A> | null {
  const id0 = typeof hovered === 'string' ? hovered.split(ZINDEX_SEPARATOR)[0] : hovered[0];
  let subplots: string[] = typeof hovered === 'string' ? [id0] : hovered.slice();
  const plots = fl._plots;
  const plotinfo = plots[id0];
  const mode = hovermode || '';
  const hasX = mode.charAt(0) === 'x';
  const hasY = mode.charAt(0) === 'y';

  let firstX: A | undefined;
  let firstY: A | undefined;
  if ((hasX || hasY) && hoversubplots === 'axis') {
    // the loop bound is the length before pushing: only the hovered subplots seed the list
    const n = subplots.length;
    for (let p = 0; p < n; p++) {
      const sp = plots[subplots[p]];
      if (sp) {
        // the last seeded subplot's axes are the "first" axes (Plotly reassigns per iteration)
        firstX = sp.xaxis;
        firstY = sp.yaxis;
        const subplotsWith = (hasX ? firstX : firstY)._subplotsWith;
        if (subplotsWith && subplotsWith.length) {
          for (const w of subplotsWith) if (!subplots.includes(w)) subplots.push(w);
        }
      }
    }
  }

  // all overlaid subplots to look at: appended without deduplication
  if (plotinfo && hoversubplots !== 'single') subplots = subplots.concat(plotinfo.overlays);

  const xa: A[] = [];
  const ya: A[] = [];
  for (const id of subplots) {
    const sp = plots[id];
    if (!sp) return null;
    xa.push(sp.xaxis);
    ya.push(sp.yaxis);
  }
  return { subplots, xa, ya, firstX, firstY };
}

/** hover.js getSubplot + isTraceInSubplots for cartesian traces: the subplot id of a trace's axes ('x' + 'y2' -> 'xy2') */
export function traceSubplotId(trace: { xaxis?: string; yaxis?: string }): string {
  return (trace.xaxis ?? 'x') + (trace.yaxis ?? 'y');
}

/** the index of the trace's subplot in the list (the first one when duplicated), or -1 when the trace is not on any listed subplot */
export function traceSubplotIndex(subplots: readonly string[], trace: { xaxis?: string; yaxis?: string }): number {
  return subplots.indexOf(traceSubplotId(trace));
}

/** the axis conversions the pointer math reads */
export interface HoverPointerAxis {
  _offset: number;
  _length: number;
  /** pixel on the axis (from its start) -> calc value */
  p2c(px: number): number;
  /** calc value -> data value (absent: the value itself) */
  c2d?(v: number): unknown;
}

export interface HoverPointer {
  /** the cursor relative to the first subplot's plot area */
  xpx: number;
  ypx: number;
  /** evt.pointerX / pointerY: relative to the graph div */
  pointerX: number;
  pointerY: number;
  /** p2c per axis of the list */
  xvals: number[];
  yvals: number[];
}

/** is (xpx, ypx) outside the first subplot's plot area? (the unhover test, 546) */
export function pointerOutside(xpx: number, ypx: number, xa0: Pick<HoverPointerAxis, '_length'>, ya0: Pick<HoverPointerAxis, '_length'>): boolean {
  return xpx < 0 || xpx > xa0._length || ypx < 0 || ypx > ya0._length;
}

/**
 * The cursor on every subplot of the list: the same local px in each
 * (Plotly maps it through each axis' p2c) and the pointer position relative
 * to the graph div (offset of the first subplot's axes).
 */
export function hoverPointer(xa: readonly HoverPointerAxis[], ya: readonly HoverPointerAxis[], xpx: number, ypx: number): HoverPointer {
  return {
    xpx,
    ypx,
    pointerX: xpx + xa[0]._offset,
    pointerY: ypx + ya[0]._offset,
    xvals: xa.map((a) => a.p2c(xpx)),
    yvals: ya.map((a) => a.p2c(ypx)),
  };
}

/** helpers.c2dApply: calc values -> data values per axis (the event's xvals / yvals) */
export function c2dApply(axes: readonly Pick<HoverPointerAxis, 'c2d'>[], vals: readonly number[]): unknown[] {
  return vals.map((v, i) => {
    const ax = axes[i];
    return ax && ax.c2d ? ax.c2d(v) : v;
  });
}

/** the fields the sort reads; traces that sort after the points (hover.js orderRangePoints) carry `rangeOrder` */
export interface SortableHoverPoint {
  xa: { _id: string };
  ya: { _id: string };
  distance: number;
  /** bar-like and box-violin traces: 'last'; traces with a period on the hover axis: 'period' */
  rangeOrder?: 'period' | 'last';
}

/**
 * sortHoverData (838-864): points on the first subplot's axes go first, then
 * the rest, each group by distance (stable); then period-aligned points, then
 * bar-like and box-violin points move to the end. Without first axes (any
 * mode other than 'axis' hoversubplots in x / y) every point is "outside" and
 * the whole list is sorted by distance.
 */
export function sortHoverData<P extends SortableHoverPoint>(pts: readonly P[], firstX?: { _id: string }, firstY?: { _id: string }, orderRange = true): P[] {
  const inSubplot = (a: P) => !!firstX && firstX._id === a.xa._id && !!firstY && firstY._id === a.ya._id;
  const byDistance = (a: P, b: P) => a.distance - b.distance;
  const inside = pts.filter(inSubplot).sort(byDistance);
  const outside = pts.filter((a) => !inSubplot(a)).sort(byDistance);
  const sorted = inside.concat(outside);
  if (!orderRange) return sorted;
  const first: P[] = [];
  const second: P[] = [];
  const last: P[] = [];
  for (const d of sorted) {
    if (d.rangeOrder === 'last') last.push(d);
    else if (d.rangeOrder === 'period') second.push(d);
    else first.push(d);
  }
  return first.concat(second, last);
}

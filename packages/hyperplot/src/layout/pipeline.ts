/**
 * The pure part of the chart's layout pipeline (plot_api.js _doPlot steps
 * after calc): traces' extremes keyed by axis id, then autorange and
 * constraints, the initial-range bookkeeping, axis shifts and axis-line
 * positions. Runs headless in the unit tests against Plotly's recorded
 * layouts; api/chart.ts calls it with the extents the worker reported.
 */
import { scatterExtremes } from './autorange';
import { CategoryBuilder, categoryOrderDefaults, type CategoryList } from './category';
import { saveRangeInitial, saveShowSpikeInitial } from './initial';
import {
  allAxes,
  attachCategoryLists,
  categorySeed,
  computeAxisShifts,
  computeLinePositions,
  doAutoRangeAndConstraints,
  getAxis,
  idSort,
  traceAxisId,
  type SubplotAxis,
  type SubplotLayout,
  type TraceExtremes,
} from './subplots';

/** what the worker measured for a trace (engine/protocol.ts TraceExtents) */
export interface ExtentsLike {
  finite: number;
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

/** the part of a full trace its extremes depend on */
export interface ExtremesTrace {
  type: string;
  visible: boolean | 'legendonly';
  mode: string;
  xaxis: string;
  yaxis: string;
  _length: number;
  marker: { size: number };
}

/**
 * A trace's `_extremes` by axis id: heatmaps autorange tightly to their cell
 * edges, scatter traces add marker padding. null for traces that are not
 * visible: true or have no finite point (concatExtremes reads only the rest).
 */
export function traceExtremes(t: ExtremesTrace, e: ExtentsLike | null | undefined): TraceExtremes | null {
  if (t.visible !== true || !e || e.finite === 0) return null;
  if (t.type === 'heatmap') {
    const ext = (lo: number, hi: number) => ({ min: [{ val: lo, pad: 0, extrapad: false }], max: [{ val: hi, pad: 0, extrapad: false }] });
    return { [t.xaxis]: ext(e.xmin, e.xmax), [t.yaxis]: ext(e.ymin, e.ymax) };
  }
  const markers = t.mode.split('+').includes('markers');
  const ex = scatterExtremes(e, { markers, markerSize: t.marker.size, count: t._length });
  return { [t.xaxis]: { min: [ex.x.min], max: [ex.x.max] }, [t.yaxis]: { min: [ex.y.min], max: [ex.y.max] } };
}

export interface PlanOptions {
  /** the first plot of an empty graph: store the initial ranges and spike flags (axes.saveRangeInitial) */
  graphWasEmpty?: boolean;
  /** measured axis depth for autoshift */
  depth?: (ax: SubplotAxis) => number;
  staticPlot?: boolean;
}

/**
 * Everything after the margins are final (`fl._size` set, axes not rescaled
 * yet): autorange + constraints (rescales every axis and subplot rect), the
 * initial ranges (after the constraints were enforced, as in plot_api.js),
 * axis shifts and line positions.
 */
export function planSubplots(fl: SubplotLayout, extremes: ReadonlyArray<TraceExtremes | null | undefined>, opts: PlanOptions = {}): void {
  doAutoRangeAndConstraints(fl, extremes);
  if (opts.graphWasEmpty) {
    saveRangeInitial(fl);
    saveShowSpikeInitial(fl);
  }
  computeAxisShifts(fl, opts.depth);
  computeLinePositions(fl, { staticPlot: opts.staticPlot });
}

/** values per category-building slice check */
const CATEGORY_CHUNK = 1 << 15;

/** how a long build gives the main thread back (the chart yields after 4 ms; tests never yield) */
export interface SliceControl {
  due(): boolean;
  yield(): Promise<void>;
}

/**
 * The category lists of a figure (Plotly's calc order): one per match group
 * under the group's first axis id, built from the traces on any axis of the
 * group in fullData order and seeded with the group's categoryarrays. A list
 * equal to the previous one keeps its identity (so traces are not re-sent).
 * Attached to the axes with attachCategoryLists.
 */
export async function buildAxisCategories(
  fl: SubplotLayout,
  data: ReadonlyArray<Record<string, any> | null | undefined>,
  prev: Record<string, CategoryList> = {},
  ctl?: SliceControl,
): Promise<Record<string, CategoryList>> {
  const keyOf = (ax: SubplotAxis) => (ax._matchGroup ? Object.keys(ax._matchGroup).sort(idSort)[0] : ax._id);
  const keys = [...new Set(allAxes(fl).filter((a) => a.type === 'category').map(keyOf))];
  const next: Record<string, CategoryList> = {};
  for (const key of keys) {
    const kax = getAxis(fl, key)!;
    const group = new Set(kax._matchGroup ? Object.keys(kax._matchGroup) : [key]);
    let spec = categoryOrderDefaults(kax as unknown as Record<string, unknown>);
    // the seed holds what Plotly starts the list with: the categoryarrays, or the sorted names of 'category ascending / descending'
    if (spec.categoryorder === 'array' || spec.categoryorder === 'category ascending' || spec.categoryorder === 'category descending') {
      spec = { categoryorder: 'array', categoryarray: categorySeed(fl, key) };
    }
    const b = new CategoryBuilder(spec);
    for (const t of data) {
      if (!t) continue;
      for (const letter of ['x', 'y'] as const) {
        if (!group.has(traceAxisId(t[`${letter}axis`], letter))) continue;
        const vals = t[letter] as ArrayLike<unknown> | undefined;
        const visible = t.visible === undefined ? true : t.visible;
        const src = { values: vals, v0: t[`${letter}0`] ?? 0, visible };
        const n = vals ? vals.length : 0;
        if (!n) b.addChunk(src);
        for (let i = 0; i < n; i += CATEGORY_CHUNK) {
          b.addChunk(src, i, Math.min(n, i + CATEGORY_CHUNK));
          if (ctl?.due()) await ctl.yield();
        }
      }
    }
    const list = b.finish();
    const old = prev[key];
    const same = old && old.categories.length === list.categories.length && old.categories.every((c, i) => c === list.categories[i]);
    next[key] = same ? old : list;
  }
  attachCategoryLists(fl, next);
  return next;
}

/**
 * Category axis bookkeeping, ported from plotly.js v4.3.1
 * (src/plots/cartesian/set_convert.js setCategoryIndex / getCategoryIndex /
 * getCategoryPosition / getCategoryName, category_order_defaults.js,
 * src/plots/plots.js sortAxisCategoriesByValue, src/lib/stats.js).
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * How Plotly orders categories: `_initialCategories` come from the layout
 * (categoryarray for 'array', every value of every trace on the axis sorted as
 * strings for 'category ascending/descending', nothing otherwise); then calc
 * walks the visible traces in order and appends each value it has not seen.
 * The value orders ('total ascending', 'median descending', ...) re-sort that
 * list by an aggregate of the other coordinate afterwards.
 */
import { isNumeric } from './dates';

type Obj = Record<string, any>;

export const CATEGORY_ORDERS = [
  'trace',
  'category ascending',
  'category descending',
  'array',
  'total ascending',
  'total descending',
  'min ascending',
  'min descending',
  'max ascending',
  'max descending',
  'sum ascending',
  'sum descending',
  'mean ascending',
  'mean descending',
  'geometric mean ascending',
  'geometric mean descending',
  'median ascending',
  'median descending',
] as const;

export type CategoryOrder = (typeof CATEGORY_ORDERS)[number];

/** plots.js sortAxisCategoriesByValueRegex */
const VALUE_ORDER = /(total|sum|min|max|mean|geometric mean|median) (ascending|descending)/;

export interface CategoryOrderSpec {
  categoryorder: CategoryOrder;
  /** only for 'array' */
  categoryarray?: unknown[];
}

/**
 * category_order_defaults: a non-empty categoryarray makes 'array' the
 * default order; 'array' without a valid array falls back to 'trace'.
 * (Plotly also accepts typed-array specs {dtype, bdata}; those are treated
 * as invalid here.)
 */
export function categoryOrderDefaults(axIn: Obj | undefined): CategoryOrderSpec {
  const a = axIn || {};
  const arrayIn = a.categoryarray;
  const isValidArray = Array.isArray(arrayIn) && arrayIn.length > 0;
  const dflt: CategoryOrder = isValidArray ? 'array' : 'trace';
  let order = (CATEGORY_ORDERS as readonly string[]).includes(a.categoryorder) ? (a.categoryorder as CategoryOrder) : dflt;
  if (!isValidArray && order === 'array') order = 'trace';
  return order === 'array' ? { categoryorder: order, categoryarray: (arrayIn as unknown[]).slice() } : { categoryorder: order };
}

/** Is this order one of the aggregate ('total ascending', 'median descending', ...) orders? */
export function isValueOrder(order: string): boolean {
  return VALUE_ORDER.test(order);
}

/** Plotly keys _categoriesMap by the value as a property name. */
function key(v: unknown): string {
  return typeof v === 'string' ? v : String(v);
}

/**
 * An axis' categories (ax._categories) and their index lookup
 * (ax._categoriesMap). Category i sits at linearized position i.
 */
export class CategoryList {
  /** ax._categories: names in axis order; numbers are stored as strings, like Plotly */
  readonly categories: unknown[] = [];
  /** ax._categoriesMap: name (as a property key) → index; no prototype, so any name is safe */
  readonly map: Record<string, number> = Object.create(null);

  constructor(initial?: ArrayLike<unknown>) {
    if (initial) for (let i = 0; i < initial.length; i++) this.add(initial[i]);
  }

  get length(): number {
    return this.categories.length;
  }

  /**
   * set_convert setCategoryIndex (d2c / d2l): the index of `v`, appending it
   * as a new category when it is not there yet. null/undefined → NaN.
   */
  add(v: unknown): number {
    if (v === null || v === undefined) return NaN;
    const k = key(v);
    const found = this.map[k];
    return found !== undefined ? found : this.insert(v, k);
  }

  private insert(v: unknown, k: string): number {
    const n = this.categories.length;
    this.categories.push(typeof v === 'number' ? String(v) : v);
    this.map[k] = n;
    return n;
  }

  /** add() for values[start, end) — call it chunk by chunk to keep slices short. */
  addValues(values: ArrayLike<unknown>, start = 0, end = values.length): void {
    const e = Math.min(end, values.length);
    const map = this.map;
    for (let i = start; i < e; i++) {
      const v = values[i];
      if (v === null || v === undefined) continue;
      const k = key(v);
      if (map[k] === undefined) this.insert(v, k);
    }
  }

  /**
   * The calcdata value (index) of a data value without adding it: what
   * setCategoryIndex returns once every value is registered. null, undefined
   * and unknown values → NaN (a gap).
   */
  index(v: unknown): number {
    if (v === null || v === undefined) return NaN;
    const i = this.map[key(v)];
    return i === undefined ? NaN : i;
  }

  /**
   * Data values → category indices (NaN for gaps) for values[start, end),
   * written to out[outOffset...]. Adds nothing: build the list first.
   */
  indices(
    values: ArrayLike<unknown>,
    start = 0,
    end = values.length,
    out: Float64Array | Float32Array = new Float64Array(Math.max(0, Math.min(end, values.length) - start)),
    outOffset = 0,
  ): Float64Array | Float32Array {
    const e = Math.min(end, values.length);
    const map = this.map;
    for (let i = start; i < e; i++) {
      const v = values[i];
      let idx: number | undefined;
      if (v !== null && v !== undefined) idx = map[typeof v === 'string' ? v : String(v)];
      out[outOffset + i - start] = idx === undefined ? NaN : idx;
    }
    return out;
  }

  /** getCategoryIndex: the index of a known category, NaN otherwise (no null special case). */
  indexOf(v: unknown): number {
    const i = this.map[key(v)];
    return i === undefined ? NaN : i;
  }

  /**
   * getCategoryPosition (d2l_noadd / d2r): a category's index, or the value
   * itself when it is numeric (a position between categories). NaN otherwise.
   */
  position(v: unknown): number {
    const i = this.map[key(v)];
    if (i !== undefined) return i;
    return isNumeric(v) ? Number(v) : NaN;
  }

  /**
   * getRangePosition (r2l): numbers are positions, anything else is looked up
   * as a category name. NaN when neither.
   */
  rangePosition(v: unknown): number {
    if (isNumeric(v)) return Number(v);
    const i = this.map[key(v)];
    return i === undefined ? NaN : i;
  }

  /** getCategoryName (l2d / c2d): the category at round(i), undefined off the list. */
  name(i: number): unknown {
    return this.categories[Math.round(i)];
  }
}

/**
 * One trace's coordinate array on the axis being built, in Plotly's fullData
 * order. Mirrors what calc (ax.makeCalcdata) and findCategories read.
 */
export interface CategorySource {
  /** the trace's x (or y) array; null/undefined when the trace has none */
  values: ArrayLike<unknown> | null | undefined;
  /** points calc converts (trace._length); defaults to values.length */
  length?: number;
  /**
   * For traces without an array: x0 (y0). Scatter calc converts it with d2c,
   * which adds it as a category (scatter's default x0 is 0, so pass
   * `input.x0 ?? 0`). Leave undefined for heatmaps, which add nothing.
   */
  v0?: unknown;
  /**
   * The trace's visible: only `true` traces add categories in calc;
   * 'legendonly' traces still count for 'category ascending/descending';
   * false traces count for nothing. Defaults to true.
   */
  visible?: boolean | 'legendonly';
}

/**
 * Builds an axis' category list in Plotly's order, a chunk at a time so a
 * big column never blocks the main thread for long:
 *
 *   const b = new CategoryBuilder(spec);
 *   for (const src of sources)            // fullData order
 *     for (let i = 0; i < len; i += CHUNK) b.addChunk(src, i, i + CHUNK);
 *   const list = b.finish();              // then sortCategoriesByValue for value orders
 *
 * addChunk with the default start/end takes a whole source at once.
 */
export class CategoryBuilder {
  readonly order: CategoryOrder;
  private list: CategoryList;
  /** 'category ascending/descending': every non-null value seen (findCategories) */
  private seen: CategoryList | null;
  /** v0 categories from array-less traces, added after the sorted ones */
  private extras: unknown[] = [];

  constructor(spec: CategoryOrderSpec) {
    this.order = spec.categoryorder;
    const sorted = this.order === 'category ascending' || this.order === 'category descending';
    this.seen = sorted ? new CategoryList() : null;
    this.list = new CategoryList(this.order === 'array' ? spec.categoryarray : undefined);
  }

  /**
   * Register src.values[start, end). Sources must come in fullData order, and
   * each source's chunks in index order. For an array-less source, any call
   * registers its v0.
   */
  addChunk(src: CategorySource, start = 0, end = Infinity): void {
    const visible = src.visible === undefined ? true : src.visible;
    if (visible === false) return;
    const vals = src.values;
    const hasArray = !!vals && (Array.isArray(vals) || ArrayBuffer.isView(vals));
    if (!hasArray) {
      if (visible === true && start === 0 && src.v0 !== undefined && src.v0 !== null) {
        if (this.seen) this.extras.push(src.v0);
        else this.list.add(src.v0);
      }
      return;
    }
    if (this.seen) {
      // findCategories reads every value of the array, whatever the trace length
      this.seen.addValues(vals!, start, end);
      return;
    }
    if (visible !== true) return;
    const len = src.length ?? vals!.length;
    this.list.addValues(vals!, start, Math.min(end, len));
  }

  /** The finished list (Plotly's ax._categories after calc, before value orders). */
  finish(): CategoryList {
    if (!this.seen) return this.list;
    // Object.keys(lookup).sort(): property names in UTF-16 code unit order
    const names = this.seen.categories.map((c) => key(c)).sort();
    if (this.order === 'category descending') names.reverse();
    const list = new CategoryList(names);
    for (const v of this.extras) list.add(v);
    return list;
  }
}

/** All sources at once (see CategoryBuilder for the chunked version). */
export function buildCategories(spec: CategoryOrderSpec, sources: Iterable<CategorySource>): CategoryList {
  const b = new CategoryBuilder(spec);
  for (const s of sources) b.addChunk(s);
  return b.finish();
}

// --------------------------------------------------------------------------
// value orders: plots.js sortAxisCategoriesByValue
// --------------------------------------------------------------------------

/** Lib.aggNums */
function aggNums(f: (a: number, b: number) => number, v: unknown, a: ArrayLike<unknown>): unknown {
  const len = a.length;
  if (!isNumeric(v)) v = false;
  for (let i = 0; i < len; i++) {
    if (!isNumeric(v)) v = a[i];
    else if (isNumeric(a[i])) v = f(+(v as number), +(a[i] as number));
  }
  return v;
}

function statLen(data: ArrayLike<unknown>): number {
  return aggNums((a) => a + 1, 0, data) as number;
}

const AGG: Record<string, (values: unknown[]) => unknown> = {
  min: (values) => aggNums(Math.min, null, values),
  max: (values) => aggNums(Math.max, null, values),
  sum: (values) => aggNums((a, b) => a + b, null, values),
  total: (values) => aggNums((a, b) => a + b, null, values),
  // Lib.mean / Lib.geometricMean: non-numbers are skipped, in the sum and the count
  mean: (values) => (aggNums((a, b) => a + b, 0, values) as number) / statLen(values),
  'geometric mean': (values) => Math.pow(aggNums((a, b) => a * b, 1, values) as number, 1 / statLen(values)),
  median: (values) => {
    // Lib.median sorts with the default (string) comparison, as Plotly does
    const b = values.slice().sort();
    const n = 0.5 * b.length - 0.5;
    if (n < 0) return b[0];
    if (n > b.length - 1) return b[b.length - 1];
    const frac = n % 1;
    return frac * (b[Math.ceil(n)] as number) + (1 - frac) * (b[Math.floor(n)] as number);
  },
};

/**
 * Collects the values of the other coordinate per category for the value
 * orders, chunk by chunk (sortAxisCategoriesByValue reads calcdata after calc).
 * Feed visible === true traces only, in any order.
 */
export class CategoryValueAggregator {
  readonly values: unknown[][];

  constructor(readonly list: CategoryList) {
    this.values = list.categories.map(() => []);
  }

  /**
   * Points of a scatter/scattergl trace. `cats` are the category indices
   * (CategoryList.indices output), `vals` the other coordinate's calcdata
   * (numbers, NaN where invalid). SVG scatter only keeps points where both
   * are valid (scatter calc blanks the rest); scattergl keeps every point
   * with a category (`skipInvalid` false).
   */
  addPoints(cats: ArrayLike<number>, vals: ArrayLike<number>, start = 0, end = cats.length, skipInvalid = true): void {
    const e = Math.min(end, cats.length, vals.length);
    for (let i = start; i < e; i++) {
      const c = cats[i];
      if (!(c >= 0) || c >= this.values.length) continue;
      const v = vals[i];
      const ok = typeof v === 'number' && v - v === 0;
      if (skipInvalid && !ok) continue;
      // BADNUM is undefined in Plotly; it sorts last in Lib.median
      this.values[c].push(ok ? v : undefined);
    }
  }

  /**
   * A heatmap's z (rows of columns): column o belongs to category o on an x
   * axis, row l to category l on a y axis.
   */
  addGrid(z: ArrayLike<ArrayLike<unknown>>, letter: 'x' | 'y'): void {
    for (let l = 0; l < z.length; l++) {
      const row = z[l];
      if (!row) continue;
      for (let o = 0; o < row.length; o++) {
        const c = letter === 'y' ? l : o;
        if (c < this.values.length) this.values[c].push(row[o]);
      }
    }
  }

  /**
   * The re-sorted category list for a value order, plus `remap[oldIndex] =
   * newIndex` for index columns converted with the old list. For other orders
   * the list comes back unchanged.
   */
  finish(order: string): { list: CategoryList; remap: Int32Array } {
    const n = this.list.length;
    const identity = () => {
      const r = new Int32Array(n);
      for (let i = 0; i < n; i++) r[i] = i;
      return r;
    };
    const match = order.match(VALUE_ORDER);
    if (!match) return { list: this.list, remap: identity() };
    const agg = AGG[match[1]];
    const aggregated: [unknown, unknown, number][] = this.list.categories.map((c, i) => [c, agg(this.values[i]), i]);
    aggregated.sort(
      match[2] === 'descending'
        ? (a, b) => (b[1] as number) - (a[1] as number)
        : (a, b) => (a[1] as number) - (b[1] as number),
    );
    const list = new CategoryList(aggregated.map((c) => c[0]));
    const remap = new Int32Array(n);
    aggregated.forEach((c, i) => {
      remap[c[2]] = i;
    });
    return { list, remap };
  }
}

/**
 * heatmap/clean_2d_array.js axisMapping: on a category axis a heatmap gets one
 * column (x) or row (y) per axis category, in axis order. Returns, for each
 * axis category index, the trace's column (row) index holding it, or -1 when
 * the trace has no cell for that category (a gap). With repeated values the
 * last occurrence wins. A trace without an x (y) array maps index i to i.
 */
export function categoryGridMap(list: CategoryList, traceValues: ArrayLike<unknown> | null | undefined): Int32Array {
  const n = list.length;
  const out = new Int32Array(n);
  if (!traceValues || traceValues.length === 0) {
    for (let i = 0; i < n; i++) out[i] = i;
    return out;
  }
  const lookup: Record<string, number> = Object.create(null);
  for (let i = 0; i < traceValues.length; i++) lookup[key(traceValues[i])] = i;
  for (let i = 0; i < n; i++) {
    const j = lookup[key(list.categories[i])];
    out[i] = j === undefined ? -1 : j;
  }
  return out;
}

/**
 * Box traces as a pure module (no DOM): defaults, statistics, cross-trace
 * positions, autorange extremes, plot geometry, point jitter, hover and event
 * data. Ported from plotly.js v4.3.1 (src/traces/box/attributes.js,
 * defaults.js, layout_attributes.js, layout_defaults.js, calc.js,
 * cross_trace_calc.js, plot.js, style.js, hover.js, event_data.js;
 * src/traces/scatter/grouping_defaults.js; src/lib/search.js findBin /
 * distinctVals, src/lib/stats.js mean / variance / interp, src/lib/index.js
 * constrain / seedPseudoRandom / pseudoRandom / fillText, src/lib/coerce.js;
 * src/plots/cartesian/autorange.js findExtremes, axes.js minDtick,
 * set_convert.js makeCalcdata, type_defaults.js (box positions);
 * src/components/fx/hover.js (closest-mode search, cleanPoint,
 * getHoverLabelText, plainText, the hovertemplate pick in _hover),
 * src/components/fx/calc.js (per-box `ht`), src/components/fx/helpers.js
 * (inbox, getClosest, quadrature, makeEventData);
 * src/components/drawing/index.js translatePoint
 * and singlePointStyle; src/components/color addOpacity / opacity).
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * Units follow Plotly: calcdata (c) values are data for linear and log axes,
 * ms for dates and the category index for categories; linearized (l) values
 * are log10 on log axes and c otherwise. Plotly's invalid marker (BADNUM,
 * `undefined`) is NaN here, except in path strings, where it prints as
 * `undefined` exactly as Plotly's do.
 *
 * Statistics: for a box of up to SORT_LIMIT values (and whenever every point
 * is shown) the values are sorted and every statistic uses Plotly's exact
 * arithmetic, sums in sorted order included. Larger boxes use selection
 * (Floyd-Rivest) for the order statistics, so min/max/quartiles/median/fences/
 * notches/outliers are bit-identical to a sort; only mean and sd are summed in
 * input order with compensated (Neumaier) sums instead of Plotly's naive
 * sorted-order sum. The difference is Plotly's own rounding error: at most
 * about N·2.2e-16·mean(|v|) absolute (≈3e-11·mean(|v|) at 150k values), so
 * the relative difference grows when the mean is near zero. Boxes whose sums
 * could overflow use Plotly's sorted sums (and its aggNums overflow restart).
 */
import type { Extreme } from './autorange';
import { resolveAxisType } from './axistype';
import { dateHoverText, isDateArray, isDateTime, isNumeric, type DateTickAxis } from './dates';
import { cleanNumber } from './defaults';
import { NAME_ALLOWED_TAGS, appendArrayPointValue, templateString } from './hovertemplate';
import { plainText } from '../overlay/styledtext';
import { categoryHoverText, logHoverText, numFormat, toLogClipped, type LogTickAxis, type NumFormatAxis } from './ticks';
import { parseColor } from '../util/color';

type Obj = Record<string, any>;

// ===========================================================================
// constants
// ===========================================================================

/** plot.js: points either side to include in the dynamic jitter density */
const JITTERCOUNT = 5;
/** plot.js: fraction of IQR to count as "dense" */
const JITTERSPREAD = 0.01;
/** lib/search.js roundingError */
const ROUNDING_ERROR = 1e-9;
/** constants/numerical.js FP_SAFE */
const FP_SAFE = Number.MAX_VALUE * 1e-4;
/** components/color/attributes.js defaultLine */
const DEFAULT_LINE = '#444';
/** Boxes up to this many values are sorted (Plotly's exact arithmetic); larger ones use selection. */
export const SORT_LIMIT = 100_000;

/** The statistics a hover label can show (calc.js cdi keys). */
export type BoxStat = 'max' | 'uf' | 'q3' | 'med' | 'mean' | 'q1' | 'lf' | 'min';

/** calc.js t.labels (English locale strings; pass translations to calcBox). */
export const BOX_LABELS: Readonly<Record<BoxStat, string>> = {
  med: 'median:',
  min: 'min:',
  q1: 'q1:',
  q3: 'q3:',
  max: 'max:',
  mean: 'mean:',
  lf: 'lower fence:',
  uf: 'upper fence:',
};
const MEAN_SD_LABEL = 'mean ± σ:';

// ===========================================================================
// small Lib helpers
// ===========================================================================

function isArrayOrTypedArray(v: unknown): v is ArrayLike<any> {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}

function isTypedArray(v: unknown): v is Float64Array | Float32Array | Int32Array | Uint32Array | Int16Array | Uint16Array | Int8Array | Uint8Array | Uint8ClampedArray {
  return ArrayBuffer.isView(v) && !(v instanceof DataView);
}

/** Lib.constrain */
export function constrain(v: number, v0: number, v1: number): number {
  if (v0 > v1) return Math.max(v1, Math.min(v0, v));
  return Math.max(v0, Math.min(v1, v));
}

/**
 * Lib.seedPseudoRandom / Lib.pseudoRandom: Plotly's repeatable LCG, which
 * skips values too close to the previous one. plot.js seeds it once per trace.
 */
export class PseudoRandom {
  private seed = 2000000000;

  reset(): void {
    this.seed = 2000000000;
  }

  next(): number {
    for (;;) {
      const lastVal = this.seed;
      this.seed = (69069 * this.seed + 1) % 4294967296;
      // don't let consecutive vals be too close together
      if (!(Math.abs(this.seed - lastVal) < 429496729)) return this.seed / 4294967296;
    }
  }
}

const lessThan = (a: number, b: number) => a < b;
const lessOrEqual = (a: number, b: number) => a <= b;
const greaterThan = (a: number, b: number) => a > b;
const greaterOrEqual = (a: number, b: number) => a >= b;

/**
 * Lib.findBin for explicit (monotonic array) bins: the bin index of val
 * (-1 below the first edge, bins.length - 1 past the last). `linelow`
 * attributes a value on an edge to the lower bin.
 */
export function findBin(val: number, bins: ArrayLike<number>, linelow = false): number {
  let n1 = 0;
  let n2 = bins.length;
  let c = 0;
  const binSize = n2 > 1 ? (bins[n2 - 1] - bins[0]) / (n2 - 1) : 1;
  let test: (a: number, b: number) => boolean;
  if (binSize >= 0) test = linelow ? lessThan : lessOrEqual;
  else test = linelow ? greaterOrEqual : greaterThan;
  val += binSize * ROUNDING_ERROR * (linelow ? -1 : 1) * (binSize >= 0 ? 1 : -1);
  // c is just to avoid infinite loops if there's an error
  while (n1 < n2 && c++ < 100) {
    const n = Math.floor((n1 + n2) / 2);
    if (test(bins[n], val)) n1 = n + 1;
    else n2 = n;
  }
  return n1 - 1;
}

/** distinct exact values are collected in a Set up to this many, then by sorting a copy */
const DISTINCT_SET_CAP = 1 << 14;

/**
 * Lib.distinctVals: the distinct values (lumping values closer than a
 * rounding error) and the smallest gap between them. Invalid entries (NaN,
 * Plotly's BADNUM) are skipped. Runs in O(n) for few distinct values.
 *
 * `rawTyped`: valsIn is the user's own typed array (makeCalcdata hands
 * linear / log typed arrays through unconverted). Its NaN entries are not
 * BADNUM to Plotly: it sorts a copy with (a, b) => a - b, whose NaN results
 * leave NaN (and its neighbours) wherever the engine's sort puts them, and
 * then reads the first and last entries and diffs against NaN. That case
 * runs Plotly's exact code (same engine sort), see distinctValsTypedNaN.
 */
export function distinctVals(valsIn: ArrayLike<number>, rawTyped = false): { vals: number[]; minDiff: number } {
  if (rawTyped && (valsIn instanceof Float64Array || valsIn instanceof Float32Array) && hasNaN(valsIn)) {
    return distinctValsTypedNaN(valsIn);
  }
  const n = valsIn.length;
  let count = 0;
  let lo = Infinity;
  let hi = -Infinity;
  let set: Set<number> | null = new Set<number>();
  for (let i = 0; i < n; i++) {
    const v = valsIn[i];
    if (v !== v) continue;
    count++;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    if (set) {
      set.add(v);
      if (set.size > DISTINCT_SET_CAP) set = null;
    }
  }
  if (count === 0) return { vals: [], minDiff: 1 };
  let sorted: Float64Array;
  if (set) sorted = Float64Array.from(set).sort();
  else {
    sorted = new Float64Array(count);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const v = valsIn[i];
      if (v === v) sorted[k++] = v;
    }
    sorted.sort();
  }
  const last = count - 1;
  let minDiff = hi - lo || 1;
  const errDiff = minDiff / (last || 1) / 10000;
  const newVals: number[] = [];
  let preV: number | undefined;
  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i];
    if (preV === undefined) {
      newVals.push(v);
      preV = v;
    } else {
      const diff = v - preV;
      // make sure values aren't just off by a rounding error
      if (diff > errDiff) {
        minDiff = Math.min(minDiff, diff);
        newVals.push(v);
        preV = v;
      }
    }
  }
  return { vals: newVals, minDiff };
}

function hasNaN(a: Float64Array | Float32Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== a[i]) return true;
  return false;
}

/**
 * search.js distinctVals verbatim, for a float typed array holding NaN.
 * Typed arrays never hold BADNUM (`undefined`), so `last` is the final
 * index; a NaN first or last entry makes minDiff 1, a leading NaN swallows
 * every later value, and an unsorted stretch (the comparator's NaN makes
 * the sort inconsistent) drops values below the running maximum.
 */
function distinctValsTypedNaN(valsIn: Float64Array | Float32Array): { vals: number[]; minDiff: number } {
  const vals = valsIn.slice();
  vals.sort((a, b) => a - b);
  const last = vals.length - 1;
  let minDiff = vals[last] - vals[0] || 1;
  const errDiff = minDiff / (last || 1) / 10000;
  const newVals: number[] = [];
  let preV: number | undefined;
  for (let i = 0; i <= last; i++) {
    const v = vals[i];
    if (preV === undefined) {
      newVals.push(v);
      preV = v;
    } else {
      const diff = v - preV;
      if (diff > errDiff) {
        minDiff = Math.min(minDiff, diff);
        newVals.push(v);
        preV = v;
      }
    }
  }
  return { vals: newVals, minDiff };
}

/** calc.js makeBins */
function makeBins(x: number[], dx: number): number[] {
  const len = x.length;
  const bins = new Array<number>(len + 1);
  for (let i = 0; i < len; i++) bins[i] = x[i] - dx;
  bins[len] = x[len - 1] + dx;
  return bins;
}

/**
 * Lib.interp: the n-quantile of a sorted array (method #10, ends clipped).
 * An empty array gives NaN (Plotly: undefined).
 */
export function interp(arr: ArrayLike<number>, n: number): number {
  n = n * arr.length - 0.5;
  if (n < 0) return arr.length ? arr[0] : NaN;
  if (n > arr.length - 1) return arr[arr.length - 1];
  const frac = n % 1;
  return frac * arr[Math.ceil(n)] + (1 - frac) * arr[Math.floor(n)];
}

/** Color.addOpacity (culori formatRgb): `rgba(r, g, b, a)` with alpha rounded to 2 decimals. */
export function addOpacity(cstr: unknown, op: number): string {
  const c = parseColor(cstr) ?? [0, 0, 0, 1];
  const snap = (v: number) => Math.round(Math.max(0, Math.min(1, Math.round(v * 255e6) / 255e6)) * 255);
  const a = Math.max(0, Math.min(1, op || 0));
  const r = snap(c[0]);
  const g = snap(c[1]);
  const b = snap(c[2]);
  return a === 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`;
}

/** Color.opacity: the alpha channel (0 for an empty specifier, 1 for unparsable ones). */
export function colorOpacity(cstr: unknown): number {
  if (!cstr) return 0;
  const c = parseColor(cstr);
  return c ? c[3] : 1;
}

// ===========================================================================
// defaults (defaults.js, layout_defaults.js, grouping_defaults.js)
// ===========================================================================

export type BoxPointsMode = 'all' | 'outliers' | 'suspectedoutliers' | false;

export interface BoxMarker {
  outliercolor: string;
  symbol: string | number;
  opacity: number;
  size: number;
  angle: number | 'auto';
  color: string;
  line: { color: string; width: number; outliercolor?: string; outlierwidth?: number };
}

/** A box trace after supplyDefaults (the attributes the rest of this module reads). */
export interface BoxTrace {
  type: 'box';
  index: number;
  _input: Obj;
  visible: boolean | 'legendonly';
  name: string;
  uid: string;
  xaxis: string;
  yaxis: string;
  opacity: number;
  /** a flaglist, or an array of them (one per box; fx/calc.js 'hi') */
  hoverinfo: string | unknown[];
  /** the default each array hoverinfo item is coerced with */
  _hoverinfoDflt?: string;
  _length: number;
  _hasPreCompStats: boolean;
  orientation: 'v' | 'h';
  x?: ArrayLike<unknown>;
  y?: ArrayLike<unknown>;
  x0?: unknown;
  y0?: unknown;
  dx?: number;
  dy?: number;
  q1?: ArrayLike<unknown>;
  median?: ArrayLike<unknown>;
  q3?: ArrayLike<unknown>;
  lowerfence?: ArrayLike<unknown>;
  upperfence?: ArrayLike<unknown>;
  mean?: ArrayLike<unknown>;
  sd?: ArrayLike<unknown>;
  notchspan?: ArrayLike<unknown>;
  xhoverformat?: string;
  yhoverformat?: string;
  line: { color: string; width: number };
  fillcolor: string;
  whiskerwidth: number;
  sizemode: 'quartiles' | 'sd';
  /** only coerced in sizemode 'quartiles' */
  boxmean?: boolean | 'sd';
  showwhiskers: boolean;
  /** only coerced when sizemode or boxmean is 'sd' (calc multiplies sd by it: NaN otherwise) */
  sdmultiple?: number;
  width: number;
  quartilemethod: 'linear' | 'exclusive' | 'inclusive';
  notched: boolean;
  notchwidth?: number;
  boxpoints: BoxPointsMode;
  jitter?: number;
  pointpos?: number;
  /** deleted when boxpoints is false */
  marker?: BoxMarker;
  text?: unknown;
  hovertext?: unknown;
  hoveron: string;
  hovertemplate?: unknown;
  hovertemplatefallback?: unknown;
  zorder: number;
  /** boxmode 'group' only (crossTraceDefaults) */
  alignmentgroup?: string;
  offsetgroup?: string;
  _offsetIndex?: number;
  customdata?: ArrayLike<unknown>;
  ids?: ArrayLike<unknown>;
  meta?: unknown;
  [key: string]: unknown;
}

export interface BoxLayout {
  boxmode: 'group' | 'overlay';
  boxgap: number;
  boxgroupgap: number;
}

export interface BoxDefaultsOptions {
  /** position in the data array (traceInIndex; also the default name `trace N`) */
  index: number;
  /** the colorway colour for this trace (colorIndex counts traces whose input isn't visible: false) */
  defaultColor: string;
  /** layout._dataLength: a single trace hides the name in hover */
  dataLength: number;
  /** layout.autotypenumbers ('convert types' by default) */
  autotypenumbers?: 'convert types' | 'strict';
  /** layout._traceWord */
  traceWord?: string;
}

const isColor = (v: unknown) => typeof v === 'string' && parseColor(v) !== null;

/** coerce for valType 'number' */
function cNum(v: unknown, dflt: number, min?: number, max?: number): number;
function cNum(v: unknown, dflt: number | undefined, min?: number, max?: number): number | undefined;
function cNum(v: unknown, dflt: number | undefined, min?: number, max?: number): number | undefined {
  if (!isNumeric(v)) return dflt;
  const n = +(v as number);
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) return dflt;
  return n;
}
/** coerce for valType 'enumerated' */
function cEnum<T>(v: unknown, values: readonly T[], dflt: T): T {
  return values.indexOf(v as T) === -1 ? dflt : (v as T);
}
/** coerce for valType 'boolean' */
function cBool(v: unknown, dflt: boolean): boolean {
  return v === true || v === false ? v : dflt;
}
/** coerce for valType 'color' */
function cColor(v: unknown, dflt: string): string;
function cColor(v: unknown, dflt: string | undefined): string | undefined;
function cColor(v: unknown, dflt: string | undefined): string | undefined {
  return isColor(v) ? (v as string) : dflt;
}
/** coerce for valType 'string' (numbers become strings) */
function cStr(v: unknown, dflt: string): string;
function cStr(v: unknown, dflt: string | undefined): string | undefined;
function cStr(v: unknown, dflt: string | undefined): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return dflt;
}
const SPEC_DTYPES: Record<string, any> = {
  f8: Float64Array, float64: Float64Array, f4: Float32Array, float32: Float32Array,
  i4: Int32Array, int32: Int32Array, u4: Uint32Array, uint32: Uint32Array,
  i2: Int16Array, int16: Int16Array, u2: Uint16Array, uint16: Uint16Array,
  i1: Int8Array, int8: Int8Array, u1: Uint8Array, uint8: Uint8Array, u1c: Uint8ClampedArray, uint8c: Uint8ClampedArray,
};
/** lib/array.js isTypedArraySpec */
function isTypedArraySpec(v: unknown): v is { dtype: string; bdata: string | ArrayBuffer; shape?: string | number } {
  if (!v || typeof v !== 'object' || Array.isArray(v) || ArrayBuffer.isView(v)) return false;
  const o = v as Obj;
  const proto = Object.getPrototypeOf(o);
  if (proto !== Object.prototype && proto !== null) return false;
  return (
    typeof o.dtype === 'string' &&
    Object.prototype.hasOwnProperty.call(o, 'bdata') &&
    (typeof o.bdata === 'string' || o.bdata instanceof ArrayBuffer) &&
    (o.shape === undefined || typeof o.shape === 'string' || typeof o.shape === 'number')
  );
}
/** lib/array.js decodeTypedArraySpec: 1-D typed array, or rows (2-D) / rows of rows (3-D) by `shape` */
function decodeTypedArraySpec(v: { dtype: string; bdata: string | ArrayBuffer; shape?: string | number }): unknown {
  const T = SPEC_DTYPES[v.dtype];
  if (!T) throw new Error(`Error in dtype: "${v.dtype}"`);
  let buffer: ArrayBuffer;
  if (typeof v.bdata === 'string') {
    const bin = atob(v.bdata);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    buffer = u8.buffer;
  } else buffer = v.bdata;
  const shape = v.shape === undefined ? [buffer.byteLength / T.BYTES_PER_ELEMENT] : ('' + v.shape).split(',');
  shape.reverse();
  const ni = +shape[0];
  const rowBytes = T.BYTES_PER_ELEMENT * ni;
  let pos = 0;
  if (shape.length === 1) return new T(buffer);
  const out: unknown[] = [];
  if (shape.length === 2) {
    for (let j = 0; j < +shape[1]; j++, pos += rowBytes) out[j] = new T(buffer, pos, ni);
  } else if (shape.length === 3) {
    for (let k = 0; k < +shape[2]; k++) {
      const plane: unknown[] = [];
      for (let j = 0; j < +shape[1]; j++, pos += rowBytes) plane[j] = new T(buffer, pos, ni);
      out[k] = plane;
    }
  } else throw new Error(`ndim: ${shape.length}is not supported with the shape:"${v.shape}"`);
  return out;
}
const SPEC_ATTRS = ['x', 'y', 'q1', 'median', 'q3', 'lowerfence', 'upperfence', 'mean', 'sd', 'notchspan', 'customdata', 'ids', 'text', 'hovertext', 'hovertemplate', 'hoverinfo'] as const;
/**
 * The trace with its data_array attributes decoded: Plotly's coerce turns a typed-array
 * spec { dtype, bdata, shape? } into a typed array for data_array attributes and for every
 * arrayOk attribute (lib/coerce.js exports.coerce: text, hovertext, hovertemplate, hoverinfo).
 */
export function decodeBoxSpecs(t: Obj): Obj {
  let out: Obj | undefined;
  for (const k of SPEC_ATTRS) {
    const v = t[k];
    if (isTypedArraySpec(v)) {
      out = out || { ...t };
      out[k] = decodeTypedArraySpec(v);
    }
  }
  return out || t;
}
/** coerce for valType 'data_array' */
function cArr(v: unknown): ArrayLike<unknown> | undefined {
  return isArrayOrTypedArray(v) ? v : undefined;
}
/** coerce for valType 'flaglist' */
function cFlags(v: unknown, flags: readonly string[], extras: readonly string[], dflt: string): string {
  if (extras.indexOf(v as string) !== -1) return v as string;
  if (typeof v !== 'string') return dflt;
  const parts = v.split('+');
  let i = 0;
  while (i < parts.length) {
    const p = parts[i];
    if (flags.indexOf(p) === -1 || parts.indexOf(p) < i) parts.splice(i, 1);
    else i++;
  }
  return parts.length ? parts.join('+') : dflt;
}
const HOVERINFO_FLAGS = ['x', 'y', 'z', 'text', 'name'] as const;
const HOVERINFO_EXTRAS = ['all', 'none', 'skip'] as const;
/** Lib.coerceHoverinfo for one value (a nested array is kept, as arrayOk coerce does) */
function coerceHoverinfo(v: unknown, dflt: string): string | unknown[] {
  if (Array.isArray(v)) return v;
  return cFlags(v, HOVERINFO_FLAGS, HOVERINFO_EXTRAS, dflt);
}
/** components/drawing/symbol_defs.js: [name, n, noDot] */
const SYMBOL_DEFS: ReadonlyArray<readonly [string, number, number]> = [['circle', 0, 0], ['square', 1, 0], ['diamond', 2, 0], ['cross', 3, 0], ['x', 4, 0], ['triangle-up', 5, 0], ['triangle-down', 6, 0], ['triangle-left', 7, 0], ['triangle-right', 8, 0], ['triangle-ne', 9, 0], ['triangle-se', 10, 0], ['triangle-sw', 11, 0], ['triangle-nw', 12, 0], ['pentagon', 13, 0], ['hexagon', 14, 0], ['hexagon2', 15, 0], ['octagon', 16, 0], ['star', 17, 0], ['hexagram', 18, 0], ['star-triangle-up', 19, 0], ['star-triangle-down', 20, 0], ['star-square', 21, 0], ['star-diamond', 22, 0], ['diamond-tall', 23, 0], ['diamond-wide', 24, 0], ['hourglass', 25, 1], ['bowtie', 26, 1], ['circle-cross', 27, 1], ['circle-x', 28, 1], ['square-cross', 29, 1], ['square-x', 30, 1], ['diamond-cross', 31, 1], ['diamond-x', 32, 1], ['cross-thin', 33, 1], ['x-thin', 34, 1], ['asterisk', 35, 1], ['hash', 36, 0], ['y-up', 37, 1], ['y-down', 38, 1], ['y-left', 39, 1], ['y-right', 40, 1], ['line-ew', 41, 1], ['line-ns', 42, 1], ['line-ne', 43, 1], ['line-nw', 44, 1], ['arrow-up', 45, 1], ['arrow-down', 46, 1], ['arrow-left', 47, 1], ['arrow-right', 48, 1], ['arrow-bar-up', 49, 1], ['arrow-bar-down', 50, 1], ['arrow-bar-left', 51, 1], ['arrow-bar-right', 52, 1], ['arrow', 53, 1], ['arrow-wide', 54, 1]];
/** drawing.symbolList: names and numbers (also as strings), with -open / -dot / -open-dot variants */
const SYMBOL_LIST: Set<string | number> = (() => {
  const set = new Set<string | number>();
  for (const [k, n, noDot] of SYMBOL_DEFS) {
    set.add(n); set.add(String(n)); set.add(k);
    set.add(n + 100); set.add(String(n + 100)); set.add(`${k}-open`);
    if (!noDot) {
      set.add(n + 200); set.add(String(n + 200)); set.add(`${k}-dot`);
      set.add(n + 300); set.add(String(n + 300)); set.add(`${k}-open-dot`);
    }
  }
  return set;
})();
/** coerce for valType 'angle': degrees in [-180, 180), or 'auto' */
function cAngle(v: unknown, dflt: number): number | 'auto' {
  if (v === 'auto') return 'auto';
  if (!isNumeric(v)) return dflt;
  const n = +(v as number);
  return Math.abs(n) > 180 ? n - Math.round(n / 360) * 360 : n;
}
/** Lib.minRowLength */
function minRowLength(z: ArrayLike<unknown> | undefined): number {
  if (!isArrayOrTypedArray(z)) return 0;
  if (isArrayOrTypedArray(z[0])) {
    let len = Infinity;
    for (let i = 0; i < z.length; i++) len = Math.min(len, (z[i] as ArrayLike<unknown>).length);
    return len;
  }
  return z.length;
}
const SUBPLOT_X = /^x([2-9]|[1-9][0-9]+)?$/;
const SUBPLOT_Y = /^y([2-9]|[1-9][0-9]+)?$/;

/**
 * axis_autotype.js autoType(x[i]) === 'category' for one row of a 2-D x / y
 * (defaults.js '22' case; noMultiCategory unset, so a row of two arrays is
 * multicategory, not category). autoType indexes whatever it gets: a string
 * row is read as its characters (so 'z' is category), and a number has no
 * length (never category).
 */
function autoTypeIsCategory(row: unknown, autotypenumbers: string | undefined): boolean {
  const arr = typeof row === 'string' ? row.split('') : row;
  if (!isArrayOrTypedArray(arr)) return false;
  return resolveAxisType('x', [{ x: arr }], { autotypenumbers }) === 'category';
}

/**
 * box supplyDefaults (defaults.js handleSampleDefaults + handlePointsDefaults)
 * plus the base trace attributes plots.supplyTraceDefaults coerces for a box.
 * Calendars and x/yperiod alignment are not ported (Gregorian, no periods).
 */
export function supplyBoxDefaults(traceIn: Obj, opts: BoxDefaultsOptions): BoxTrace {
  const tIn = decodeBoxSpecs(traceIn || {});
  const traceWord = opts.traceWord ?? 'trace';
  const visibleIn = cEnum<boolean | 'legendonly'>(tIn.visible, [true, false, 'legendonly'], true);
  const out = {
    type: 'box',
    index: opts.index,
    _input: traceIn || tIn,
    visible: visibleIn,
    name: cStr(tIn.name, `${traceWord} ${opts.index}`),
    uid: typeof tIn.uid === 'string' || typeof tIn.uid === 'number' ? String(tIn.uid) : `hp-${opts.index}`,
    xaxis: typeof tIn.xaxis === 'string' && SUBPLOT_X.test(tIn.xaxis) ? tIn.xaxis : 'x',
    yaxis: typeof tIn.yaxis === 'string' && SUBPLOT_Y.test(tIn.yaxis) ? tIn.yaxis : 'y',
    opacity: 1,
    hoverinfo: 'all',
    _length: 0,
    _hasPreCompStats: false,
    orientation: 'v',
    line: { color: opts.defaultColor, width: 2 },
    fillcolor: addOpacity(opts.defaultColor, 0.5),
    whiskerwidth: 0.5,
    sizemode: 'quartiles',
    showwhiskers: true,
    width: 0,
    quartilemethod: 'linear',
    notched: false,
    boxpoints: 'outliers',
    hoveron: 'boxes+points',
    zorder: 0,
  } as BoxTrace;
  if (visibleIn === false) return out;

  // plots.supplyTraceDefaults: customdata / ids / meta before the module defaults
  const customdata = cArr(tIn.customdata);
  if (customdata) out.customdata = customdata;
  const ids = cArr(tIn.ids);
  if (ids) out.ids = ids;
  if (tIn.meta !== undefined && tIn.meta !== null) out.meta = tIn.meta;

  handleSampleDefaults(tIn, out, opts);
  if (out.visible === false) {
    // no usable data: plots.supplyTraceDefaults still coerces opacity and hoverinfo (its `visible`
    // is the input's), after the module defaults left the trace invisible
    out.opacity = cNum(tIn.opacity, 1, 0, 1);
    out._hoverinfoDflt = opts.dataLength === 1 ? 'x+y+z+text' : 'all';
    out.hoverinfo = isArrayOrTypedArray(tIn.hoverinfo) ? (tIn.hoverinfo as unknown[]) : coerceHoverinfo(tIn.hoverinfo, out._hoverinfoDflt);
    return out;
  }

  if (typeof tIn.xhoverformat === 'string') out.xhoverformat = tIn.xhoverformat;
  if (typeof tIn.yhoverformat === 'string') out.yhoverformat = tIn.yhoverformat;

  const hasPreCompStats = out._hasPreCompStats;
  if (hasPreCompStats) {
    const lf = cArr(tIn.lowerfence);
    if (lf) out.lowerfence = lf;
    const uf = cArr(tIn.upperfence);
    if (uf) out.upperfence = uf;
  }

  const markerIn: Obj = tIn.marker && typeof tIn.marker === 'object' ? tIn.marker : {};
  const lineIn: Obj = tIn.line && typeof tIn.line === 'object' ? tIn.line : {};
  // line.color defaults to the raw input marker.color (not validated), then the colorway
  out.line = { color: cColor(lineIn.color, markerIn.color || opts.defaultColor), width: cNum(lineIn.width, 2, 0) };
  out.fillcolor = cColor(tIn.fillcolor, addOpacity(out.line.color, 0.5));

  let boxmeanDflt: boolean | 'sd' = false;
  if (hasPreCompStats) {
    const mean = cArr(tIn.mean);
    const sd = cArr(tIn.sd);
    if (mean) out.mean = mean;
    if (sd) out.sd = sd;
    if (mean && mean.length) {
      boxmeanDflt = true;
      if (sd && sd.length) boxmeanDflt = 'sd';
    }
  }

  out.whiskerwidth = cNum(tIn.whiskerwidth, 0.5, 0, 1);
  out.sizemode = cEnum(tIn.sizemode, ['quartiles', 'sd'] as const, 'quartiles');
  if (out.sizemode === 'quartiles') out.boxmean = cEnum<boolean | 'sd'>(tIn.boxmean, [true, 'sd', false], boxmeanDflt);
  out.showwhiskers = cBool(tIn.showwhiskers, out.sizemode === 'quartiles');
  if (out.sizemode === 'sd' || out.boxmean === 'sd') out.sdmultiple = cNum(tIn.sdmultiple, 1, 0);
  out.width = cNum(tIn.width, 0, 0);
  out.quartilemethod = cEnum(tIn.quartilemethod, ['linear', 'exclusive', 'inclusive'] as const, 'linear');

  let notchedDflt = false;
  if (hasPreCompStats) {
    const notchspan = cArr(tIn.notchspan);
    if (notchspan) out.notchspan = notchspan;
    if (notchspan && notchspan.length) notchedDflt = true;
  } else if (cNum(tIn.notchwidth, undefined, 0, 0.5) !== undefined) {
    notchedDflt = true;
  }
  out.notched = cBool(tIn.notched, notchedDflt);
  if (out.notched) out.notchwidth = cNum(tIn.notchwidth, 0.25, 0, 0.5);

  handlePointsDefaults(tIn, out, markerIn);
  out.zorder = isNumeric(tIn.zorder) && +tIn.zorder % 1 === 0 ? +tIn.zorder : 0;

  // plots.supplyTraceDefaults after the module: opacity and (without a hovertemplate) hoverinfo
  out.opacity = cNum(tIn.opacity, 1, 0, 1);
  if (!out.hovertemplate) {
    // Lib.coerceHoverinfo: hoverinfo is arrayOk (an array is kept as given; fx/calc.js coerces each box's item)
    out._hoverinfoDflt = opts.dataLength === 1 ? 'x+y+z+text' : 'all';
    out.hoverinfo = isArrayOrTypedArray(tIn.hoverinfo) ? (tIn.hoverinfo as unknown[]) : coerceHoverinfo(tIn.hoverinfo, out._hoverinfoDflt);
  }
  return out;
}

function handleSampleDefaults(tIn: Obj, out: BoxTrace, opts: BoxDefaultsOptions) {
  const getDims = (arr: ArrayLike<unknown> | undefined) => {
    let dims = 0;
    if (arr && arr.length) {
      dims += 1;
      const a0 = arr[0];
      if (isArrayOrTypedArray(a0) && a0.length) dims += 1;
    }
    return dims;
  };
  // Lib.validate for x0/y0 (valType any: anything but undefined) and dx/dy (numbers)
  const validAny = (v: unknown) => v !== undefined;

  const y = cArr(tIn.y);
  const x = cArr(tIn.x);
  if (y) out.y = y;
  if (x) out.x = x;

  const q1 = cArr(tIn.q1);
  const median = cArr(tIn.median);
  const q3 = cArr(tIn.q3);
  if (q1) out.q1 = q1;
  if (median) out.median = median;
  if (q3) out.q3 = q3;
  out._hasPreCompStats = !!(q1 && q1.length && median && median.length && q3 && q3.length);
  const sLen = Math.min(minRowLength(q1), minRowLength(median), minRowLength(q3));

  const yDims = getDims(y);
  const xDims = getDims(x);
  const yLen = yDims && minRowLength(y);
  const xLen = xDims && minRowLength(x);

  let defaultOrientation: 'v' | 'h' | undefined;
  let len = 0;
  if (out._hasPreCompStats) {
    switch (String(xDims) + String(yDims)) {
      case '00': {
        const setInX = validAny(tIn.x0) || isNumeric(tIn.dx);
        const setInY = validAny(tIn.y0) || isNumeric(tIn.dy);
        defaultOrientation = setInY && !setInX ? 'h' : 'v';
        len = sLen;
        break;
      }
      case '10':
        defaultOrientation = 'v';
        len = Math.min(sLen, xLen);
        break;
      case '20':
        defaultOrientation = 'h';
        len = Math.min(sLen, x!.length);
        break;
      case '01':
        defaultOrientation = 'h';
        len = Math.min(sLen, yLen);
        break;
      case '02':
        defaultOrientation = 'v';
        len = Math.min(sLen, y!.length);
        break;
      case '12':
        defaultOrientation = 'v';
        len = Math.min(sLen, xLen, y!.length);
        break;
      case '21':
        defaultOrientation = 'h';
        len = Math.min(sLen, x!.length, yLen);
        break;
      case '11':
        // this one is ill-defined
        len = 0;
        break;
      case '22': {
        let hasCategories = false;
        for (let i = 0; i < x!.length; i++) {
          if (autoTypeIsCategory(x![i], opts.autotypenumbers)) {
            hasCategories = true;
            break;
          }
        }
        if (hasCategories) {
          defaultOrientation = 'v';
          len = Math.min(sLen, xLen, y!.length);
        } else {
          for (let i = 0; i < y!.length; i++) {
            if (autoTypeIsCategory(y![i], opts.autotypenumbers)) {
              hasCategories = true;
              break;
            }
          }
          if (hasCategories) {
            defaultOrientation = 'h';
            len = Math.min(sLen, x!.length, yLen);
          } else {
            defaultOrientation = 'v';
            len = Math.min(sLen, xLen, y!.length);
          }
        }
        break;
      }
    }
  } else if (yDims > 0) {
    defaultOrientation = 'v';
    len = xDims > 0 ? Math.min(xLen, yLen) : yLen;
  } else if (xDims > 0) {
    defaultOrientation = 'h';
    len = xLen;
  } else {
    len = 0;
  }

  if (!len) {
    out.visible = false;
    return;
  }
  out._length = len;
  out.orientation = cEnum(tIn.orientation, ['v', 'h'] as const, defaultOrientation as 'v' | 'h');

  // these are just used for positioning, they never define the sample
  const setPos0 = (letter: 'x' | 'y', dflt0: unknown, dfltStep: number | undefined) => {
    const v0 = tIn[`${letter}0`];
    const p0 = v0 === undefined ? dflt0 : v0;
    // nestedProperty.set deletes undefined and null
    if (p0 !== undefined && p0 !== null) out[`${letter}0`] = p0;
    if (dfltStep !== undefined) out[`d${letter}`] = cNum(tIn[`d${letter}`], dfltStep);
  };
  if (out._hasPreCompStats) {
    if (out.orientation === 'v' && xDims === 0) setPos0('x', 0, 1);
    else if (out.orientation === 'h' && yDims === 0) setPos0('y', 0, 1);
  } else {
    if (out.orientation === 'v' && xDims === 0) setPos0('x', undefined, undefined);
    else if (out.orientation === 'h' && yDims === 0) setPos0('y', undefined, undefined);
  }
}

function handlePointsDefaults(tIn: Obj, out: BoxTrace, markerIn: Obj) {
  const lineIn: Obj = markerIn.line && typeof markerIn.line === 'object' ? markerIn.line : {};
  // Lib.coerce2: false unless the user set it (the coerced value is kept either way)
  const outliercolor = cColor(markerIn.outliercolor, 'rgba(0, 0, 0, 0)');
  const outlierColorDflt = markerIn.outliercolor !== undefined && markerIn.outliercolor !== null ? outliercolor : false;
  const lineoutliercolor = cColor(lineIn.outliercolor, undefined);

  let modeDflt: BoxPointsMode = 'outliers';
  if (out._hasPreCompStats) modeDflt = 'all';
  else if (outlierColorDflt || lineoutliercolor) modeDflt = 'suspectedoutliers';

  const mode = cEnum<BoxPointsMode>(tIn.boxpoints, ['all', 'outliers', 'suspectedoutliers', false], modeDflt);
  out.boxpoints = mode;

  if (mode) {
    out.jitter = cNum(tIn.jitter, mode === 'all' ? 0.3 : 0, 0, 1);
    out.pointpos = cNum(tIn.pointpos, mode === 'all' ? -1.5 : 0, -2, 2);
    const symbol = markerIn.symbol;
    const color = cColor(markerIn.color, out.line.color);
    const marker: BoxMarker = {
      outliercolor,
      symbol: (typeof symbol === 'string' || typeof symbol === 'number') && SYMBOL_LIST.has(symbol) ? symbol : 'circle',
      opacity: cNum(markerIn.opacity, 1, 0, 1),
      size: cNum(markerIn.size, 6, 0),
      angle: cAngle(markerIn.angle, 0),
      color,
      line: { color: cColor(lineIn.color, DEFAULT_LINE), width: cNum(lineIn.width, 0, 0) },
    };
    if (lineoutliercolor) marker.line.outliercolor = lineoutliercolor;
    if (mode === 'suspectedoutliers') {
      marker.line.outliercolor = cColor(lineIn.outliercolor, color);
      marker.line.outlierwidth = cNum(lineIn.outlierwidth, 1, 0);
    }
    out.marker = marker;
    if (tIn.text !== undefined && tIn.text !== null && (typeof tIn.text === 'string' || typeof tIn.text === 'number' || isArrayOrTypedArray(tIn.text))) {
      out.text = typeof tIn.text === 'number' ? String(tIn.text) : tIn.text;
    }
    if (tIn.hovertext !== undefined && tIn.hovertext !== null && (typeof tIn.hovertext === 'string' || typeof tIn.hovertext === 'number' || isArrayOrTypedArray(tIn.hovertext))) {
      out.hovertext = typeof tIn.hovertext === 'number' ? String(tIn.hovertext) : tIn.hovertext;
    }
  } else {
    delete out.marker;
  }

  out.hoveron = cFlags(tIn.hoveron, ['boxes', 'points'], [], 'boxes+points');
  if (out.hoveron === 'all' || out.hoveron.indexOf('points') !== -1) {
    if (typeof tIn.hovertemplate === 'string' || isArrayOrTypedArray(tIn.hovertemplate)) out.hovertemplate = tIn.hovertemplate;
    if (tIn.hovertemplatefallback !== undefined) out.hovertemplatefallback = tIn.hovertemplatefallback;
  }
}

/**
 * box layout_defaults: boxmode / boxgap / boxgroupgap, only when the figure
 * has a box trace (null otherwise).
 */
export function supplyBoxLayoutDefaults(layoutIn: Obj | undefined, fullData: ReadonlyArray<{ type?: string }>): BoxLayout | null {
  if (!fullData.some((t) => t && t.type === 'box')) return null;
  const l = layoutIn || {};
  return {
    boxmode: cEnum(l.boxmode, ['group', 'overlay'] as const, 'overlay'),
    boxgap: cNum(l.boxgap, 0.3, 0, 1),
    boxgroupgap: cNum(l.boxgroupgap, 0.3, 0, 1),
  };
}

export interface AlignmentGroup {
  traces: BoxTrace[];
  alignmentIndex: number;
  offsetGroups: Record<string, { offsetIndex: number }>;
}
/** fullLayout._alignmentOpts: groupId (axis id + orientation) → alignmentgroup → info */
export type AlignmentOpts = Record<string, Record<string, AlignmentGroup>>;

/**
 * box crossTraceDefaults (+ scatter/grouping_defaults.js): in boxmode 'group'
 * coerce alignmentgroup / offsetgroup and number the offset groups. Traces
 * without an offsetgroup keep _offsetIndex 0. Axis match groups are not
 * ported (the group id is the position axis id + orientation).
 */
export function boxCrossTraceDefaults(fullData: ReadonlyArray<BoxTrace>, layout: BoxLayout | null, alignmentOpts: AlignmentOpts = {}): AlignmentOpts {
  if (!layout || layout.boxmode !== 'group') return alignmentOpts;
  for (const trace of fullData) {
    if (!trace || trace.type !== 'box') continue;
    const tIn = trace._input || {};
    const orientation = trace.visible === false ? undefined : trace.orientation;
    const posAxId = orientation === 'h' ? trace.yaxis : orientation === 'v' ? trace.xaxis : undefined;
    const groupId = String(posAxId) + String(orientation);
    const alignmentgroup = cStr(tIn.alignmentgroup, '');
    trace.alignmentgroup = alignmentgroup;
    const alignmentGroups = alignmentOpts[groupId] || (alignmentOpts[groupId] = {});
    let alignmentGroupOpts = alignmentGroups[alignmentgroup];
    if (alignmentGroupOpts) alignmentGroupOpts.traces.push(trace);
    else {
      alignmentGroupOpts = alignmentGroups[alignmentgroup] = {
        traces: [trace],
        alignmentIndex: Object.keys(alignmentGroups).length,
        offsetGroups: {},
      };
    }
    const offsetgroup = cStr(tIn.offsetgroup, '') || '';
    trace.offsetgroup = offsetgroup;
    const offsetGroups = alignmentGroupOpts.offsetGroups;
    trace._offsetIndex = 0;
    // in group mode only traces with an offsetgroup get their own offset group
    if (offsetgroup) {
      let offsetGroupOpts = offsetGroups[offsetgroup];
      if (!offsetGroupOpts) offsetGroupOpts = offsetGroups[offsetgroup] = { offsetIndex: Object.keys(offsetGroups).length };
      trace._offsetIndex = offsetGroupOpts.offsetIndex;
    }
  }
  return alignmentOpts;
}

/** layout_attributes.js axis `type` values; anything else is coerced to '-' */
const AXIS_TYPES = ['-', 'linear', 'log', 'date', 'category', 'multicategory'];

/** axis_autotype.js getIncrement */
const autotypeIncrement = (len: number) => Math.max(1, (len - 1) / 1000);

/**
 * axis_autotype.js autoType with noMultiCategory (the value axis of a
 * precomputed-stats box): Array rows are flattened one level (typed rows
 * inside them too), a leading typed row is not, and no multicategory check
 * runs. Then dates, categories, else linear ('-' becomes linear).
 */
function autoTypeNoMultiCategory(values: ArrayLike<unknown>, convertNumeric: boolean): 'linear' | 'date' | 'category' {
  let a = values;
  if (Array.isArray(a[0])) {
    const flat: unknown[] = [];
    for (let i = 0; i < a.length; i++) {
      const row = a[i];
      if (isArrayOrTypedArray(row)) for (let j = 0; j < row.length; j++) flat.push(row[j]);
    }
    a = flat;
  }
  if (isTypedArray(a) || !a.length) return 'linear';
  if (isDateArray(a, { noMultiCategory: true })) return 'date';
  // axis_autotype.js category(): distinct values on an evenly spaced sample
  const inc = autotypeIncrement(a.length);
  let nums = 0;
  let cats = 0;
  const seen = new Set<string>();
  for (let f = 0; f < a.length; f += inc) {
    const ai = a[Math.round(f)];
    const stri = String(ai);
    if (seen.has(stri)) continue;
    seen.add(stri);
    const t = typeof ai;
    if (t === 'boolean') cats++;
    else if (convertNumeric ? Number.isFinite(cleanNumber(ai)) : t === 'number') nums++;
    else if (t === 'string') cats++;
  }
  return cats > nums * 2 ? 'category' : 'linear';
}

/**
 * type_defaults.js handleTypeDefaults + setAutoType for an axis that carries
 * box traces: an explicit type outside Plotly's enumeration is coerced to
 * '-' and autotyped. Box traces without position coordinates are positioned
 * by name, so the position axis is typed from every box's first position or
 * name. Other cases autotype the first non-empty trace's data (the value
 * axis of a precomputed-stats box skips the multicategory rule; any other
 * data with two leading array rows, e.g. 2-D samples, is 'multicategory').
 * `traces` are full traces (box or not) in data order. 'multicategory' is
 * not supported downstream: callers must fall back to Plotly on it.
 */
export function boxAxisType(
  letter: 'x' | 'y',
  traces: ReadonlyArray<Obj>,
  layout: Obj | undefined,
): 'linear' | 'log' | 'date' | 'category' | 'multicategory' {
  const axKey = `${letter}axis`;
  const axIn = layout?.[axKey];
  const axObj = axIn && typeof axIn === 'object' ? (axIn as Obj) : undefined;
  let explicit = axObj?.type;
  if (explicit !== undefined && !AXIS_TYPES.includes(explicit)) explicit = '-';
  if (explicit === 'multicategory') return 'multicategory';
  if (explicit !== undefined && explicit !== '-') return explicit;
  // resolveAxisType only autotypes: hand it the axis with type '-'
  const lay: Obj = { ...(layout || {}), [axKey]: { ...(axObj || {}), type: '-' } };
  const resolve = (data: unknown[]) => {
    const k = resolveAxisType(letter, data, lay);
    // resolveAxisType reports multicategory data as 'other'
    return k === 'other' ? 'multicategory' : k;
  };
  const posLetterOf = (t: Obj) => (t.orientation === 'h' ? 'y' : 'x');
  const isBoxWithoutPos = (t: Obj) => t.type === 'box' && letter === posLetterOf(t) && t[letter] === undefined && t[`${letter}0`] === undefined;
  const onAxis = (t: Obj) => (t[axKey] || letter) === letter;
  let d0: Obj | undefined;
  for (const t0 of traces) {
    // layout_defaults ax2traces lists invisible traces too (their subplot ids are always coerced)
    if (!t0 || !onAxis(t0)) continue;
    const t = decodeBoxSpecs(t0);
    const arr = t[letter];
    if (isBoxWithoutPos(t) || (isArrayOrTypedArray(arr) && arr.length) || t[`${letter}0`]) {
      d0 = t;
      break;
    }
  }
  if (!d0) return resolve([]);
  if (isBoxWithoutPos(d0)) {
    const posLetter = posLetterOf(d0);
    const positions: unknown[] = [];
    for (const t1 of traces) {
      if (!t1 || t1.type !== 'box' || !onAxis(t1)) continue;
      const t = decodeBoxSpecs(t1);
      if (t[posLetter] !== undefined) positions.push((t[posLetter] as ArrayLike<unknown>)[0]);
      else if (t.name !== undefined) positions.push(t.name);
      else positions.push('text');
    }
    return resolve([{ [letter]: positions }]);
  }
  const values: ArrayLike<unknown> = isArrayOrTypedArray(d0[letter]) ? d0[letter] : [d0[`${letter}0`]];
  // the value axis of a precomputed-stats box: 2-D x / y are per-box samples (noMultiCategory)
  if (d0.type === 'box' && d0._hasPreCompStats && letter === (d0.orientation === 'h' ? 'x' : 'y')) {
    const atn = axObj?.autotypenumbers ?? layout?.autotypenumbers;
    return autoTypeNoMultiCategory(values, atn !== 'strict');
  }
  return resolve([{ [letter]: values }]);
}

// ===========================================================================
// calc (calc.js)
// ===========================================================================

/** The axis conversions calc needs (FullAxis provides them). */
export interface BoxCalcAxis {
  type: string;
  /** data → calcdata: dates to ms, categories to their index (adding new ones); NaN when invalid */
  d2c(v: unknown): number;
  /** calcdata → linearized (log10 on log axes) */
  c2l(v: number, clip?: boolean): number;
}

/** The points a box draws (Plotly's pts2), ascending by value; ties keep input order. */
export interface BoxPoints {
  /** calcdata values */
  v: Float64Array;
  /** Plotly pt.i: the input index (precomputed-stats signature: the box index) */
  i: Int32Array;
  /** precomputed-stats signature only: the sample index within its box (pt.i = [i, j]) */
  j?: Int32Array;
}

export interface BoxCalcItem {
  /** position (calcdata units of the position axis) */
  pos: number;
  q1: number;
  med: number;
  q3: number;
  min: number;
  max: number;
  mean: number;
  /** sample signature: stdev × sdmultiple (NaN when sdmultiple wasn't coerced, as in Plotly) */
  sd: number;
  /** lower / upper fence */
  lf: number;
  uf: number;
  /** outlier bounds (absent on an invalid precomputed box, as in Plotly) */
  lo?: number;
  uo?: number;
  /** notch ends */
  ln: number;
  un: number;
  /** number of numeric sample values */
  N: number;
  /** the drawn points (Plotly pts2): every point with boxpoints 'all', otherwise those beyond the fences */
  pts: BoxPoints;
}

/** cd[0].t: trace-wide calc results; crossTraceCalcBoxes fills the positions. */
export interface BoxCalcT {
  num: number;
  dPos: number;
  posLetter: 'x' | 'y';
  valLetter: 'x' | 'y';
  labels: Record<BoxStat, string>;
  /** box centre offset, half width, hover half width (crossTraceCalcBoxes) */
  bPos: number;
  bdPos: number;
  wHover: number;
  /** whisker cap half width: bdPos × whiskerwidth (plot.js) */
  wdPos: number;
}

export interface Extremes {
  min: Extreme[];
  max: Extreme[];
}

export interface BoxCalc {
  /** one item per box (empty for a trace with nothing to draw) */
  cd: BoxCalcItem[];
  /** null for an empty trace (Plotly: [{t: {empty: true}}]) */
  t: BoxCalcT | null;
  /** trace._extremes on the value axis */
  valExtremes: Extremes | null;
  /** trace._extremes on the position axis (crossTraceCalcBoxes) */
  posExtremes: Extremes | null;
}

export interface CalcBoxOptions {
  /** fullLayout._numBoxes so far: box traces earlier in the data that produced boxes */
  num: number;
  /** translated labels (defaults to English) */
  labels?: Partial<Record<BoxStat | 'meanSd', string>>;
}

const EMPTY_I = new Int32Array(0);
const EMPTY_V = new Float64Array(0);
const EMPTY_PTS: BoxPoints = { v: EMPTY_V, i: EMPTY_I };

/**
 * Box calc for one trace. `xa` / `ya` are the trace's axes (only d2c and c2l
 * are used; category axes collect categories through d2c, so calc traces in
 * data order). Statistics follow Plotly exactly; see the file header for the
 * large-sample path.
 */
export function calcBox(trace: BoxTrace, xa: BoxCalcAxis, ya: BoxCalcAxis, opts: CalcBoxOptions): BoxCalc {
  const empty: BoxCalc = { cd: [], t: null, valExtremes: null, posExtremes: null };
  if (trace.visible !== true || !trace._length) return empty;
  const isH = trace.orientation === 'h';
  const valAxis = isH ? xa : ya;
  const posAxis = isH ? ya : xa;
  const valLetter: 'x' | 'y' = isH ? 'x' : 'y';
  const posLetter: 'x' | 'y' = isH ? 'y' : 'x';

  const posArray = getPosArray(trace, posLetter, posAxis, opts.num);
  const res = trace._hasPreCompStats
    ? calcPreComputed(trace, posArray, valAxis, valLetter)
    : calcSamples(trace, posArray, valAxis, valLetter);
  // no boxes (Plotly: [{t: {empty: true}}]), but the value-axis extremes still count for autorange
  if (!res.cd.length) return { ...empty, valExtremes: res.valExtremes };

  const L = { ...BOX_LABELS, ...(opts.labels || {}) };
  const meanSd = opts.labels?.meanSd ?? MEAN_SD_LABEL;
  const labels: Record<BoxStat, string> = {
    med: L.med,
    min: L.min,
    q1: L.q1,
    q3: L.q3,
    max: L.max,
    mean:
      trace.boxmean === 'sd' || trace.sizemode === 'sd'
        ? meanSd.replace('σ', trace.sdmultiple === 1 ? 'σ' : trace.sdmultiple + 'σ')
        : L.mean,
    lf: L.lf,
    uf: L.uf,
  };
  return {
    cd: res.cd,
    t: { num: opts.num, dPos: res.dPos, posLetter, valLetter, labels, bPos: 0, bdPos: 0, wHover: 0, wdPos: 0 },
    valExtremes: res.valExtremes,
    posExtremes: null,
  };
}

/**
 * Box calc for every trace in data order (counting _numBoxes like
 * plots.doCalcdata): non-box entries give null.
 */
export function calcBoxes(traces: ReadonlyArray<BoxTrace | Obj>, xa: BoxCalcAxis, ya: BoxCalcAxis, labels?: CalcBoxOptions['labels']): { calcs: (BoxCalc | null)[]; numBoxes: number } {
  let num = 0;
  const calcs = traces.map((t) => {
    if (!t || t.type !== 'box') return null;
    const c = calcBox(t as BoxTrace, xa, ya, { num, labels });
    if (c.t) num++;
    return c;
  });
  return { calcs, numBoxes: num };
}

/** set_convert.js makeCalcdata for a box coordinate */
function makeCalcdata(trace: BoxTrace, letter: 'x' | 'y', ax: BoxCalcAxis, len: number): ArrayLike<number> {
  const arrayIn = trace[letter];
  if (arrayIn !== undefined) {
    if (isTypedArray(arrayIn) && (ax.type === 'linear' || ax.type === 'log')) {
      return arrayIn.length === len ? arrayIn : arrayIn.subarray(0, len);
    }
    const out = new Float64Array(len);
    for (let i = 0; i < len; i++) out[i] = ax.d2c(arrayIn[i]);
    return out;
  }
  const v0 = `${letter}0` in trace && trace[`${letter}0`] !== undefined ? ax.d2c(trace[`${letter}0`]) : 0;
  const d = trace[`d${letter}`];
  const dv = d ? Number(d) : 1;
  const out = new Float64Array(len);
  for (let i = 0; i < len; i++) out[i] = v0 + i * dv;
  return out;
}

/**
 * a constant position (one box per trace) or one position per value;
 * `raw`: the array is the user's typed array (NaN is not BADNUM there)
 */
type PosArray = { constant: number; array: ArrayLike<number> | null; raw?: boolean };

/**
 * calc.js getPosArrays: the position array, or (no position array, x0+dx
 * pair) x0, the name when the axis can hold it, else the box number.
 */
function getPosArray(trace: BoxTrace, posLetter: 'x' | 'y', posAxis: BoxCalcAxis, num: number): PosArray {
  const hasPosArray = trace[posLetter] !== undefined;
  const hasPos0 = trace[`${posLetter}0`] !== undefined;
  const hasPosStep = trace[`d${posLetter}`] !== undefined;
  if (hasPosArray || (hasPos0 && hasPosStep)) {
    // period alignment is not ported (alignPeriod is a no-op without x/yperiodalignment)
    const raw = hasPosArray && isTypedArray(trace[posLetter]) && (posAxis.type === 'linear' || posAxis.type === 'log');
    return { constant: NaN, array: makeCalcdata(trace, posLetter, posAxis, trace._length), raw };
  }
  let pos0: unknown;
  const name = trace.name;
  if (hasPos0) pos0 = trace[`${posLetter}0`];
  else if (
    posAxis.type === 'category' ||
    (isNumeric(name) && (posAxis.type === 'linear' || posAxis.type === 'log')) ||
    (isDateTime(name) && posAxis.type === 'date')
  ) {
    pos0 = name;
  } else pos0 = num;
  return { constant: posAxis.d2c(pos0), array: null };
}

interface CalcResult {
  cd: BoxCalcItem[];
  dPos: number;
  valExtremes: Extremes | null;
}

/** Plotly's isNumeric on a calcdata number: finite */
const finite = (v: number) => v - v === 0;

/** findExtremes(valAxis, data, {padded: true}) for the value axis (min/max scan done by the caller) */
function paddedValueExtremes(axType: string, c2l: (v: number) => number, vmin: number, vmax: number): Extremes {
  return extremesFromMinMax(axType, c2l, vmin, vmax, { padded: true });
}

function calcSamples(trace: BoxTrace, pos: PosArray, valAxis: BoxCalcAxis, valLetter: 'x' | 'y'): CalcResult {
  const len = trace._length;
  const valArray = makeCalcdata(trace, valLetter, valAxis, len);
  const isLog = valAxis.type === 'log';
  const mode = trace.boxpoints;
  const needAllPts = mode === 'all';

  // positions: distinct values and bins
  const dv = pos.array ? distinctVals(pos.array, pos.raw) : distinctVals([pos.constant]);
  const posDistinct = dv.vals;
  const dPos = dv.minDiff / 2;
  const pLen = posDistinct.length;
  const posBins = pLen ? makeBins(posDistinct, dPos) : [];

  // pass 1: bin every numeric value; value-axis extremes scan every value (findExtremes)
  let vmin = Infinity;
  let vmax = -Infinity;
  const counts = new Float64Array(pLen);
  let binOf: Int32Array | null = null;
  let constBin = -1;
  if (!pos.array) {
    const n = pLen ? findBin(pos.constant, posBins) : -1;
    constBin = n >= 0 && n < pLen ? n : -1;
  } else {
    binOf = new Int32Array(len);
  }
  const posArr = pos.array;
  // findExtremes skips nonpositive values on log axes
  const lowBound = isLog ? 0 : -FP_SAFE;
  // findBin(p, posBins) inlined: the bins ascend (makeBins of sorted distinct values),
  // except after distinctValsTypedNaN put NaN in them: then Plotly's findBin as is
  const nBins = posBins.length;
  const bins = Float64Array.from(posBins);
  const binShift = nBins > 1 ? ((bins[nBins - 1] - bins[0]) / (nBins - 1)) * ROUNDING_ERROR : ROUNDING_ERROR;
  let binsAscend = true;
  for (let m = 0; m < nBins; m++) if (!(bins[m] === bins[m]) || (m > 0 && bins[m] < bins[m - 1])) binsAscend = false;
  for (let i = 0; i < len; i++) {
    const v = valArray[i];
    if (v < vmin && v > lowBound) vmin = v;
    if (v > vmax && v < FP_SAFE) vmax = v;
    let b = -1;
    if (posArr) {
      const p = posArr[i];
      if (!binsAscend) {
        if (finite(v)) {
          const n = findBin(p, posBins);
          if (n >= 0 && n < pLen) b = n;
        }
      } else if (finite(v) && p === p) {
        const w = p + binShift;
        let lo = 0;
        let hi = nBins;
        while (lo < hi) {
          const m = (lo + hi) >>> 1;
          if (bins[m] <= w) lo = m + 1;
          else hi = m;
        }
        if (lo >= 1 && lo <= pLen) b = lo - 1;
      }
      binOf![i] = b;
    } else if (finite(v)) b = constBin;
    if (b >= 0) counts[b]++;
  }

  // gather each bin's values (and input indices when every point is shown)
  const offsets = new Float64Array(pLen + 1);
  for (let b = 0; b < pLen; b++) offsets[b + 1] = offsets[b] + counts[b];
  const total = offsets[pLen];
  const gv = new Float64Array(total);
  const gi = needAllPts ? new Int32Array(total) : null;
  const fill = offsets.slice(0, pLen);
  for (let i = 0; i < len; i++) {
    const b = binOf ? binOf[i] : finite(valArray[i]) ? constBin : -1;
    if (b < 0) continue;
    const k = fill[b]++;
    gv[k] = valArray[i];
    if (gi) gi[k] = i;
  }

  const cd: BoxCalcItem[] = [];
  const sdmultiple = trace.sdmultiple as number;
  const usesExclusive = trace.quartilemethod === 'exclusive';
  const usesInclusive = trace.quartilemethod === 'inclusive';
  let minLowerNotch = Infinity;
  let maxUpperNotch = -Infinity;
  const binItems: (BoxCalcItem | null)[] = new Array(pLen).fill(null);
  for (let b = 0; b < pLen; b++) {
    const N = counts[b];
    if (!(N > 0)) continue;
    const vals = gv.subarray(offsets[b], offsets[b + 1]);
    const idx = gi ? gi.subarray(offsets[b], offsets[b + 1]) : null;
    const item = sampleStats(vals, idx, N, sdmultiple, usesExclusive, usesInclusive, needAllPts);
    item.pos = posDistinct[b];
    minLowerNotch = Math.min(minLowerNotch, item.ln);
    maxUpperNotch = Math.max(maxUpperNotch, item.un);
    binItems[b] = item;
    cd.push(item);
  }

  // pass 2 (boxpoints other than 'all'): the points beyond each box's fences, in input order
  if (!needAllPts && cd.length) {
    collectOutliers(valArray, binOf, constBin, binItems, len);
  }

  // calc.js sets trace._extremes whether or not any box was made (min/max lower/upper notch stay
  // ±Infinity without boxes, which findExtremes ignores)
  let valExtremes: Extremes;
  {
    if (trace.notched && cd.length) {
      // valArray.concat([minLowerNotch, maxUpperNotch])
      const consider = (v: number) => {
        if (isLog) {
          if (v < vmin && v > 0) vmin = v;
          if (v > vmax && v < FP_SAFE) vmax = v;
        } else {
          if (v < vmin && v > -FP_SAFE) vmin = v;
          if (v > vmax && v < FP_SAFE) vmax = v;
        }
      };
      consider(minLowerNotch);
      consider(maxUpperNotch);
    }
    valExtremes = paddedValueExtremes(valAxis.type, (v) => valAxis.c2l(v), vmin, vmax);
  }
  return { cd, dPos, valExtremes };
}

/** order statistics plan for Lib.interp on a slice [start, start + len) of the sorted values */
interface InterpPlan {
  r0: number;
  r1: number;
  frac: number;
  /** -1 empty (NaN), 0 a single rank (clipped end), 1 interpolate */
  kind: -1 | 0 | 1;
}
function planInterp(len: number, start: number, n: number): InterpPlan {
  if (len === 0) return { r0: 0, r1: 0, frac: 0, kind: -1 };
  const x = n * len - 0.5;
  if (x < 0) return { r0: start, r1: start, frac: 0, kind: 0 };
  if (x > len - 1) return { r0: start + len - 1, r1: start + len - 1, frac: 0, kind: 0 };
  return { r0: start + Math.floor(x), r1: start + Math.ceil(x), frac: x % 1, kind: 1 };
}
function evalInterp(p: InterpPlan, a: ArrayLike<number>): number {
  if (p.kind === -1) return NaN;
  if (p.kind === 0) return a[p.r0];
  return p.frac * a[p.r1] + (1 - p.frac) * a[p.r0];
}

/**
 * The statistics of one box from its values (input order). With every point
 * shown (or up to SORT_LIMIT values) the values are sorted and the arithmetic
 * is Plotly's; otherwise order statistics come from selection.
 */
function sampleStats(
  vals: Float64Array,
  idx: Int32Array | null,
  N: number,
  sdmultiple: number,
  usesExclusive: boolean,
  usesInclusive: boolean,
  needAllPts: boolean,
): BoxCalcItem {
  // quantile plans (calc.js: odd N with exclusive/inclusive splits at the median)
  const medPlan = planInterp(N, 0, 0.5);
  let q1Plan: InterpPlan;
  let q3Plan: InterpPlan;
  if (N % 2 && (usesExclusive || usesInclusive)) {
    const k = Math.floor(N / 2);
    if (usesExclusive) {
      // do NOT include the median in either half
      q1Plan = planInterp(k, 0, 0.5);
      q3Plan = planInterp(N - (k + 1), k + 1, 0.5);
    } else {
      // include the median in either half
      q1Plan = planInterp(k + 1, 0, 0.5);
      q3Plan = planInterp(N - k, k, 0.5);
    }
  } else {
    q1Plan = planInterp(N, 0, 0.25);
    q3Plan = planInterp(N, 0, 0.75);
  }

  let min: number;
  let max: number;
  let mean: number;
  let stdev: number;
  let med: number;
  let q1: number;
  let q3: number;
  let lf: number;
  let uf: number;
  let pts: BoxPoints = EMPTY_PTS;

  if (needAllPts || N <= SORT_LIMIT) {
    let sorted: Float64Array;
    if (needAllPts) {
      const order = stableArgsort(vals);
      sorted = new Float64Array(N);
      const pi = new Int32Array(N);
      for (let k = 0; k < N; k++) {
        const o = order[k];
        sorted[k] = vals[o];
        pi[k] = idx![o];
      }
      pts = { v: sorted, i: pi };
    } else {
      sorted = vals; // sorted in place: the input order is not needed again
      sorted.sort();
    }
    min = sorted[0];
    max = sorted[N - 1];
    // Lib.mean / Lib.stdev: naive sums in sorted order
    mean = aggMean(sorted, N);
    stdev = aggStdev(sorted, N, mean);
    med = evalInterp(medPlan, sorted);
    q1 = evalInterp(q1Plan, sorted);
    q3 = evalInterp(q3Plan, sorted);
    lf = computeLowerFence(q1, q3, sorted, N);
    uf = computeUpperFence(q1, q3, sorted, N);
  } else {
    // input-order passes first (selection permutes `vals`)
    min = Infinity;
    max = -Infinity;
    let s = 0;
    let c = 0;
    for (let k = 0; k < N; k++) {
      const v = vals[k];
      if (v < min) min = v;
      if (v > max) max = v;
      const t = s + v;
      c += Math.abs(s) >= Math.abs(v) ? s - t + v : v - t + s;
      s = t;
    }
    mean = (s + c) / N;
    s = 0;
    c = 0;
    for (let k = 0; k < N; k++) {
      const d = vals[k] - mean;
      const v = d * d;
      const t = s + v;
      c += s >= v ? s - t + v : v - t + s;
      s = t;
    }
    stdev = Math.sqrt((s + c) / N);
    // Plotly's sums restart after overflowing (aggNums); when a running sum could get near
    // Number.MAX_VALUE, sum a sorted copy exactly as Plotly does instead
    const span = max - min;
    const big = Math.max(Math.abs(min), Math.abs(max));
    if (!(big * N < 1e307) || !(span * span * N < 1e307)) {
      const sortedCopy = Float64Array.from(vals).sort();
      mean = aggMean(sortedCopy, N);
      stdev = aggStdev(sortedCopy, N, mean);
    }
    const ranks = new Set<number>();
    for (const p of [medPlan, q1Plan, q3Plan]) {
      if (p.kind >= 0) {
        ranks.add(p.r0);
        ranks.add(p.r1);
      }
    }
    const sortedRanks = [...ranks].sort((a, b) => a - b);
    multiSelect(vals, sortedRanks, 0, N - 1, 0, sortedRanks.length - 1);
    med = evalInterp(medPlan, vals);
    q1 = evalInterp(q1Plan, vals);
    q3 = evalInterp(q3Plan, vals);
    lf = lowerFenceScan(q1, q3, vals, N, min, max);
    uf = upperFenceScan(q1, q3, vals, N, min, max);
  }

  // notches: 95% confidence interval of the median
  const mci = N === 0 ? 0 : (1.57 * (q3 - q1)) / Math.sqrt(N);
  return {
    pos: 0,
    q1,
    med,
    q3,
    min,
    max,
    mean,
    sd: stdev * sdmultiple,
    lf,
    uf,
    lo: 4 * q1 - 3 * q3,
    uo: 4 * q3 - 3 * q1,
    ln: med - mci,
    un: med + mci,
    N,
    pts,
  };
}

/**
 * lib/stats.js Lib.mean(data, N) through aggNums: a naive sum in the given
 * order (every value here is finite). aggNums restarts a running sum that is
 * no longer numeric (overflowed to ±Infinity) at the next value.
 */
function aggMean(a: ArrayLike<number>, N: number): number {
  let s = 0;
  for (let k = 0; k < N; k++) s = finite(s) ? s + a[k] : a[k];
  return s / N;
}

/**
 * lib/stats.js Lib.stdev(data, N, mean): sqrt(variance), the variance summed
 * through aggNums (an overflowed sum restarts at the next raw value, not its
 * squared deviation); a non-numeric mean is recomputed first.
 */
function aggStdev(a: ArrayLike<number>, N: number, mean: number): number {
  if (!finite(mean)) mean = aggMean(a, N);
  let s = 0;
  for (let k = 0; k < N; k++) s = finite(s) ? s + Math.pow(a[k] - mean, 2) : a[k];
  return Math.sqrt(s / N);
}

/** calc.js computeLowerFence: the last point below 1.5 × IQR (on sorted values) */
function computeLowerFence(q1: number, q3: number, sorted: ArrayLike<number>, N: number): number {
  if (N === 0) return q1;
  return Math.min(q1, sorted[Math.min(findBin(2.5 * q1 - 1.5 * q3, sorted, true) + 1, N - 1)]);
}

/** calc.js computeUpperFence: the last point above 1.5 × IQR (on sorted values) */
function computeUpperFence(q1: number, q3: number, sorted: ArrayLike<number>, N: number): number {
  if (N === 0) return q3;
  return Math.max(q3, sorted[Math.max(findBin(2.5 * q3 - 1.5 * q1, sorted), 0)]);
}

/**
 * computeLowerFence without sorting: findBin(val, sorted, true) + 1 is the
 * number of values below val - binSize·1e-9, so the fence is the smallest
 * value not below that (or the max when every value is).
 */
function lowerFenceScan(q1: number, q3: number, vals: ArrayLike<number>, N: number, min: number, max: number): number {
  const binSize = N > 1 ? (max - min) / (N - 1) : 1;
  const val = 2.5 * q1 - 1.5 * q3 + binSize * ROUNDING_ERROR * -1 * (binSize >= 0 ? 1 : -1);
  let count = 0;
  let minGE = Infinity;
  for (let k = 0; k < N; k++) {
    const v = vals[k];
    if (v < val) count++;
    else if (v < minGE) minGE = v;
  }
  return Math.min(q1, count < N ? minGE : max);
}

/** computeUpperFence without sorting: the largest value not above val + binSize·1e-9 (or the min). */
function upperFenceScan(q1: number, q3: number, vals: ArrayLike<number>, N: number, min: number, max: number): number {
  const binSize = N > 1 ? (max - min) / (N - 1) : 1;
  const val = 2.5 * q3 - 1.5 * q1 + binSize * ROUNDING_ERROR * 1 * (binSize >= 0 ? 1 : -1);
  let count = 0;
  let maxLE = -Infinity;
  for (let k = 0; k < N; k++) {
    const v = vals[k];
    if (v <= val) {
      count++;
      if (v > maxLE) maxLE = v;
    }
  }
  return Math.max(q3, count >= 1 ? maxLE : min);
}

/** pass 2: points beyond the fences (pts2 for boxpoints 'outliers' / 'suspectedoutliers' / false) */
function collectOutliers(valArray: ArrayLike<number>, binOf: Int32Array | null, constBin: number, binItems: (BoxCalcItem | null)[], len: number) {
  const nb = binItems.length;
  const lists: { v: number[]; i: number[] }[] = [];
  const lfs = new Float64Array(nb);
  const ufs = new Float64Array(nb);
  for (let b = 0; b < nb; b++) {
    lists.push({ v: [], i: [] });
    const it = binItems[b];
    lfs[b] = it ? it.lf : NaN;
    ufs[b] = it ? it.uf : NaN;
  }
  for (let i = 0; i < len; i++) {
    const b = binOf ? binOf[i] : constBin;
    if (b < 0) continue;
    const v = valArray[i];
    if (!finite(v)) continue;
    // ptFilterFn: pt.v < cdi.lf || pt.v > cdi.uf
    if (v < lfs[b] || v > ufs[b]) {
      lists[b].v.push(v);
      lists[b].i.push(i);
    }
  }
  for (let b = 0; b < nb; b++) {
    const it = binItems[b];
    if (!it || !lists[b].v.length) continue;
    const v = Float64Array.from(lists[b].v);
    const order = stableArgsort(v);
    const sv = new Float64Array(v.length);
    const si = new Int32Array(v.length);
    for (let k = 0; k < v.length; k++) {
      sv[k] = v[order[k]];
      si[k] = lists[b].i[order[k]];
    }
    it.pts = { v: sv, i: si };
  }
}

/** precomputed-stats signature (q1 / median / q3 given): one box per position */
function calcPreComputed(trace: BoxTrace, pos: PosArray, valAxis: BoxCalcAxis, valLetter: 'x' | 'y'): CalcResult {
  const len = trace._length;
  const posArray: ArrayLike<number> = pos.array ?? new Float64Array(len).fill(pos.constant);
  const dv = distinctVals(posArray, pos.raw);
  const dPos = dv.minDiff / 2;
  const valArrayRaw = trace[valLetter] as ArrayLike<unknown> | undefined;
  const all = trace.boxpoints === 'all';
  const cd: BoxCalcItem[] = [];
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < len; i++) {
    const posi = posArray[i];
    if (!finite(posi)) continue;
    const d2c = (k: string) => {
      const arr = trace[k] as ArrayLike<unknown> | undefined;
      return valAxis.d2c(arr ? arr[i] : undefined);
    };
    let q1 = d2c('q1');
    let med = d2c('median');
    let q3 = d2c('q3');

    // samples (2-D value array), sorted with ties in input order
    const row = valArrayRaw && isArrayOrTypedArray(valArrayRaw[i]) ? (valArrayRaw[i] as ArrayLike<unknown>) : null;
    let sorted: Float64Array = EMPTY_V;
    let sj: Int32Array = EMPTY_I;
    if (row) {
      const vs: number[] = [];
      const js: number[] = [];
      for (let j = 0; j < row.length; j++) {
        const v = valAxis.d2c(row[j]);
        if (v === v) {
          vs.push(v);
          js.push(j);
        }
      }
      const v = Float64Array.from(vs);
      const order = stableArgsort(v);
      sorted = new Float64Array(v.length);
      sj = new Int32Array(v.length);
      for (let k = 0; k < v.length; k++) {
        sorted[k] = v[order[k]];
        sj[k] = js[order[k]];
      }
    }
    const N = sorted.length;
    let item: BoxCalcItem;
    if (med === med && q1 === q1 && q3 === q3 && med >= q1 && q3 >= med) {
      const lfIn = d2c('lowerfence');
      const lf = lfIn === lfIn && lfIn <= q1 ? lfIn : computeLowerFence(q1, q3, sorted, N);
      const ufIn = d2c('upperfence');
      const uf = ufIn === ufIn && ufIn >= q3 ? ufIn : computeUpperFence(q1, q3, sorted, N);
      const meanIn = d2c('mean');
      let mean: number;
      if (meanIn === meanIn) mean = meanIn;
      else if (N) mean = aggMean(sorted, N);
      else mean = (q1 + q3) / 2;
      const sdIn = d2c('sd');
      let sd: number;
      if (meanIn === meanIn && sdIn >= 0) sd = sdIn;
      else if (N) sd = aggStdev(sorted, N, mean);
      else sd = q3 - q1;
      const nsIn = d2c('notchspan');
      const ns = nsIn === nsIn && nsIn > 0 ? nsIn : N === 0 ? 0 : (1.57 * (q3 - q1)) / Math.sqrt(N);
      const ln = med - ns;
      const un = med + ns;
      let imin = lf;
      let imax = uf;
      if (trace.boxpoints && N) {
        imin = Math.min(imin, sorted[0]);
        imax = Math.max(imax, sorted[N - 1]);
      }
      if (trace.notched) {
        imin = Math.min(imin, ln);
        imax = Math.max(imax, un);
      }
      item = { pos: posi, q1, med, q3, min: imin, max: imax, mean, sd, lf, uf, lo: 4 * q1 - 3 * q3, uo: 4 * q3 - 3 * q1, ln, un, N, pts: EMPTY_PTS };
    } else {
      // invalid input (q1 <= median <= q3 broken): draw the box as a line segment
      let v0: number;
      if (med === med) v0 = med;
      else if (q1 === q1) v0 = q3 === q3 ? (q1 + q3) / 2 : q1;
      else if (q3 === q3) v0 = q3;
      else v0 = 0;
      med = q1 = q3 = v0;
      item = { pos: posi, q1: v0, med: v0, q3: v0, min: v0, max: v0, mean: v0, sd: v0, lf: v0, uf: v0, ln: v0, un: v0, N, pts: EMPTY_PTS };
    }
    minVal = Math.min(minVal, item.min);
    maxVal = Math.max(maxVal, item.max);
    // pts2
    if (N) {
      let keep: number[] | null = null;
      if (!all) {
        keep = [];
        for (let k = 0; k < N; k++) if (sorted[k] < item.lf || sorted[k] > item.uf) keep.push(k);
      }
      const n2 = keep ? keep.length : N;
      if (n2) {
        const v = new Float64Array(n2);
        const ii = new Int32Array(n2).fill(i);
        const jj = new Int32Array(n2);
        for (let k = 0; k < n2; k++) {
          const s = keep ? keep[k] : k;
          v[k] = sorted[s];
          jj[k] = sj[s];
        }
        item.pts = { v, i: ii, j: jj };
      } else item.pts = { v: EMPTY_V, i: EMPTY_I, j: EMPTY_I };
    } else item.pts = { v: EMPTY_V, i: EMPTY_I, j: EMPTY_I };
    cd.push(item);
  }
  // set even without boxes (then {min: [], max: []})
  const valExtremes = paddedValueExtremes(valAxis.type, (v) => valAxis.c2l(v), minVal, maxVal);
  return { cd, dPos, valExtremes };
}

// ---------------------------------------------------------------------------
// sorting / selection
// ---------------------------------------------------------------------------

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Permutation sorting `v` ascending; equal values (+0 and -0 included) keep
 * their order, like Plotly's stable `pts.sort(sortByVal)`. Comparison sort
 * for small arrays, LSD radix sort on the IEEE bits for big ones.
 */
export function stableArgsort(v: ArrayLike<number>): Uint32Array {
  const n = v.length;
  if (n <= 2048) {
    const order = new Array<number>(n);
    for (let k = 0; k < n; k++) order[k] = k;
    order.sort((a, b) => v[a] - v[b] || a - b);
    return Uint32Array.from(order);
  }
  const lo = new Uint32Array(n);
  const hi = new Uint32Array(n);
  const f = new Float64Array(1);
  const u = new Uint32Array(f.buffer);
  const iLo = LITTLE_ENDIAN ? 0 : 1;
  const iHi = 1 - iLo;
  for (let k = 0; k < n; k++) {
    const x = v[k];
    f[0] = x === 0 ? 0 : x;
    let h = u[iHi];
    let l = u[iLo];
    if (h & 0x80000000) {
      h = ~h >>> 0;
      l = ~l >>> 0;
    } else h = (h | 0x80000000) >>> 0;
    lo[k] = l;
    hi[k] = h;
  }
  // LSD radix sort on four 16-bit digits. Digit counts don't depend on the
  // order, so all four histograms come from one sequential pass; each pass
  // then moves the keys it still needs along with the indices.
  const hist = new Uint32Array(4 * 65536);
  for (let k = 0; k < n; k++) {
    const l = lo[k];
    const h = hi[k];
    hist[l & 0xffff]++;
    hist[65536 + (l >>> 16)]++;
    hist[131072 + (h & 0xffff)]++;
    hist[196608 + (h >>> 16)]++;
  }
  let idx: Uint32Array = new Uint32Array(n);
  for (let k = 0; k < n; k++) idx[k] = k;
  let keyLo: Uint32Array = lo;
  let keyHi: Uint32Array = hi;
  let tIdx: Uint32Array = new Uint32Array(n);
  let tLo: Uint32Array | null = new Uint32Array(n);
  let tHi: Uint32Array | null = new Uint32Array(n);
  for (let pass = 0; pass < 4; pass++) {
    const base = pass * 65536;
    const src = pass < 2 ? keyLo : keyHi;
    const shift = (pass & 1) * 16;
    // a digit every key shares leaves the order unchanged
    if (hist[base + ((src[0] >>> shift) & 0xffff)] === n) continue;
    const offs = new Uint32Array(65536);
    let sum = 0;
    for (let d = 0; d < 65536; d++) {
      offs[d] = sum;
      sum += hist[base + d];
    }
    const moveLo = pass === 0;
    const moveHi = pass < 3;
    for (let k = 0; k < n; k++) {
      const at = offs[(src[k] >>> shift) & 0xffff]++;
      tIdx[at] = idx[k];
      if (moveLo) tLo![at] = keyLo[k];
      if (moveHi) tHi![at] = keyHi[k];
    }
    let t: Uint32Array = idx;
    idx = tIdx;
    tIdx = t;
    if (moveLo) {
      t = keyLo;
      keyLo = tLo!;
      tLo = t;
    }
    if (moveHi) {
      t = keyHi;
      keyHi = tHi!;
      tHi = t;
    }
  }
  return idx;
}

function swap(a: Float64Array, i: number, j: number) {
  const t = a[i];
  a[i] = a[j];
  a[j] = t;
}

/** Floyd–Rivest selection: a[k] becomes the k-th smallest of a[left..right], smaller to its left. */
function selectK(a: Float64Array, k: number, left: number, right: number): void {
  while (right > left) {
    if (right - left > 600) {
      const n = right - left + 1;
      const m = k - left + 1;
      const z = Math.log(n);
      const s = 0.5 * Math.exp((2 * z) / 3);
      const sd = 0.5 * Math.sqrt((z * s * (n - s)) / n) * (m - n / 2 < 0 ? -1 : 1);
      const newLeft = Math.max(left, Math.floor(k - (m * s) / n + sd));
      const newRight = Math.min(right, Math.floor(k + ((n - m) * s) / n + sd));
      selectK(a, k, newLeft, newRight);
    }
    const t = a[k];
    let i = left;
    let j = right;
    swap(a, left, k);
    if (a[right] > t) swap(a, left, right);
    while (i < j) {
      swap(a, i, j);
      i++;
      j--;
      while (a[i] < t) i++;
      while (a[j] > t) j--;
    }
    if (a[left] === t) swap(a, left, j);
    else {
      j++;
      swap(a, j, right);
    }
    if (j <= k) left = j + 1;
    if (k <= j) right = j - 1;
  }
}

/** select every rank in ranks[rLo..rHi] (ascending) within a[lo..hi] */
function multiSelect(a: Float64Array, ranks: number[], lo: number, hi: number, rLo: number, rHi: number): void {
  if (rLo > rHi) return;
  const mid = (rLo + rHi) >> 1;
  const k = ranks[mid];
  if (lo < hi) selectK(a, k, lo, hi);
  multiSelect(a, ranks, lo, k - 1, rLo, mid - 1);
  multiSelect(a, ranks, k + 1, hi, mid + 1, rHi);
}

// ===========================================================================
// autorange extremes (autorange.js findExtremes) and minDtick (axes.js)
// ===========================================================================

export interface FindExtremesOptions {
  padded?: boolean;
  tozero?: boolean;
  vpad?: number;
  vpadplus?: number;
  vpadminus?: number;
  /** add vpad in linearized units (c2l(v) ± vpad) */
  vpadLinearized?: boolean;
  ppad?: number;
  ppadplus?: number;
  ppadminus?: number;
}

/**
 * set_convert toLog with `clip`: nonpositive values on a log axis go LOG_CLIP axis lengths past the
 * low end (needs `ax.range`, the calc-time range in calc, the final one when plotting). The shared
 * FullAxis log c2l ignores `clip`, so clip here when it returns nothing.
 */
function c2lClip(ax: { type?: string; range?: [number, number]; c2l(v: number, clip?: boolean): number }, v: number): number {
  const l = ax.c2l(v, true);
  if (!finite(l) && ax.type === 'log' && v <= 0 && ax.range) return toLogClipped(v, ax.range);
  return l;
}

/** The axis state findExtremes reads. */
export interface ExtremesAxis {
  type: string;
  /** linearized range; log axes clip nonpositive positions against it (calc-time range in calc) */
  range?: [number, number];
  c2l(v: number, clip?: boolean): number;
  /**
   * px per linearized unit as it was when calc ran (only its sign is used: it
   * picks which pixel pad goes on which side). That is NOT the final scale:
   * on a first draw Plotly's crossTraceCalc runs with the scale of the default,
   * unreversed range ([-1, 6] / [-1, 4]), so x is positive and y negative
   * even with autorange 'reversed'; on a later recalc it is the previous
   * draw's final _m (then negative for a reversed x axis, positive for a
   * reversed y axis).
   */
  _m: number;
}

/**
 * autorange.js findExtremes (no per-point pad arrays): the candidate range
 * ends with their pixel pads, in linearized units.
 */
export function findExtremes(ax: ExtremesAxis, data: ArrayLike<number>, opts: FindExtremesOptions = {}): Extremes {
  const isLog = ax.type === 'log';
  let vmin = Infinity;
  let vmax = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (isLog) {
      if (v < vmin && v > 0) vmin = v;
      if (v > vmax && v < FP_SAFE) vmax = v;
    } else {
      if (v < vmin && v > -FP_SAFE) vmin = v;
      if (v > vmax && v < FP_SAFE) vmax = v;
    }
  }
  return extremesFromMinMax(ax.type, (v) => ax.c2l(v), vmin, vmax, opts, ax._m);
}

function extremesFromMinMax(axType: string, c2l: (v: number) => number, vmin: number, vmax: number, opts: FindExtremesOptions, m = 1): Extremes {
  const minArray: Extreme[] = [];
  const maxArray: Extreme[] = [];
  const pad = (item: number | undefined) => Math.max(Number(item || 0), 0);
  const ppadplus = pad((m > 0 ? opts.ppadplus : opts.ppadminus) || opts.ppad || 0);
  const ppadminus = pad((m > 0 ? opts.ppadminus : opts.ppadplus) || opts.ppad || 0);
  const vpadplus = pad(opts.vpadplus || opts.vpad);
  const vpadminus = pad(opts.vpadminus || opts.vpad);
  const isLog = axType === 'log';
  const tozero = !!opts.tozero && (axType === 'linear' || axType === '-');
  const extrapad = opts.padded || false;
  const goodNumber = (v: number) => finite(v) && Math.abs(v) < FP_SAFE;
  for (const di of [vmin, vmax]) {
    if (!finite(di)) continue;
    let dmin: number;
    let dmax: number;
    if (opts.vpadLinearized) {
      dmin = c2l(di) - vpadminus;
      dmax = c2l(di) + vpadplus;
    } else {
      let lo = di - vpadminus;
      const hi = di + vpadplus;
      // log axes: if vpad makes this object span more than an order of mag, clip it to one order
      if (isLog && lo < hi / 10) lo = hi / 10;
      dmin = c2l(lo);
      dmax = c2l(hi);
    }
    if (tozero) {
      dmin = Math.min(0, dmin);
      dmax = Math.max(0, dmax);
    }
    if (goodNumber(dmin)) collapseArray(minArray, dmin, ppadminus, tozero, extrapad, lessOrEqual);
    if (goodNumber(dmax)) collapseArray(maxArray, dmax, ppadplus, tozero, extrapad, greaterOrEqual);
  }
  return { min: minArray, max: maxArray };
}

/** autorange.js collapseArray */
function collapseArray(array: Extreme[], newVal: number, newPad: number, tozero: boolean, extrapad: boolean, atLeastAsExtreme: (a: number, b: number) => boolean) {
  let includeThis = true;
  for (let j = 0; j < array.length && includeThis; j++) {
    const v = array[j];
    if (atLeastAsExtreme(v.val, newVal) && v.pad >= newPad && (v.extrapad || !extrapad)) {
      includeThis = false;
      break;
    } else if (atLeastAsExtreme(newVal, v.val) && v.pad <= newPad && (extrapad || !v.extrapad)) {
      array.splice(j, 1);
      j--;
    }
  }
  if (includeThis) {
    const clipAtZero = tozero && newVal === 0;
    array.push({ val: newVal, pad: clipAtZero ? 0 : newPad, extrapad: clipAtZero ? false : extrapad });
  }
}

/** Merge several traces' extremes into the lists getAutoRange takes (autorange.js concatExtremes). */
export function concatExtremes(list: ReadonlyArray<Extremes | null | undefined>): Extremes {
  const min: Extreme[] = [];
  const max: Extreme[] = [];
  for (const e of list) {
    if (!e) continue;
    for (const m of e.min) collapseArray(min, m.val, m.pad, false, m.extrapad, lessOrEqual);
    for (const m of e.max) collapseArray(max, m.val, m.pad, false, m.extrapad, greaterOrEqual);
  }
  return { min, max };
}

/** ax._minDtick / ax._forceTick0 (axes.js minDtick): a forced minimum tick step on the position axis. */
export interface MinDtickAxis {
  type: string;
  _minDtick?: number;
  _forceTick0?: number;
}

/**
 * axes.js minDtick. prepTicks then uses `if (ax._minDtick > 0 && ax.dtick <
 * ax._minDtick * 2) { ax.dtick = ax._minDtick; ax.tick0 = ax.l2r(ax._forceTick0); }`.
 * Reset `_minDtick` to undefined before each calc (set_convert does).
 */
export function minDtick(ax: MinDtickAxis, newDiff: number, newFirst: number, allow: boolean): void {
  if (ax.type === 'log' || ax.type === 'category' || ax.type === 'multicategory' || !allow) {
    ax._minDtick = 0;
  } else if (ax._minDtick === undefined) {
    ax._minDtick = newDiff;
    ax._forceTick0 = newFirst;
  } else if (ax._minDtick) {
    if (
      ((ax._minDtick / newDiff + 1e-6) % 1) < 2e-6 &&
      // existing minDtick is an integer multiple of newDiff and forceTick0 can be shifted to newFirst
      ((((newFirst - (ax._forceTick0 as number)) / newDiff) % 1) + 1.000001) % 1 < 2e-6
    ) {
      ax._minDtick = newDiff;
      ax._forceTick0 = newFirst;
    } else if (
      ((newDiff / ax._minDtick + 1e-6) % 1) > 2e-6 ||
      ((((newFirst - (ax._forceTick0 as number)) / ax._minDtick) % 1) + 1.000001) % 1 > 2e-6
    ) {
      ax._minDtick = 0;
    }
  }
}

// ===========================================================================
// cross-trace calc (cross_trace_calc.js)
// ===========================================================================

/** The position-axis state crossTraceCalcBoxes reads and writes. */
export interface BoxCrossAxis extends ExtremesAxis, MinDtickAxis {
  _id: string;
}

export interface BoxCrossLayout extends BoxLayout {
  /** fullLayout._numBoxes: box traces with calcdata */
  _numBoxes: number;
  _alignmentOpts?: AlignmentOpts;
}

/**
 * box crossTraceCalc for one subplot: per orientation, positions every box
 * trace on that subplot (t.dPos / bPos / bdPos / wHover), sets the position
 * axis' minimum dtick and each trace's posExtremes. `traces[i]` and
 * `calcs[i]` are aligned with the figure data (non-box entries: null).
 * The axes' `_m` must be the calc-time scale (see ExtremesAxis._m), not the
 * final one, or point pads land on the wrong side of a reversed position axis.
 */
export function crossTraceCalcBoxes(
  traces: ReadonlyArray<BoxTrace | null | undefined>,
  calcs: ReadonlyArray<BoxCalc | null | undefined>,
  layout: BoxCrossLayout,
  xa: BoxCrossAxis,
  ya: BoxCrossAxis,
): void {
  for (const orientation of ['v', 'h'] as const) {
    const posAxis = orientation === 'h' ? ya : xa;
    const boxList: number[] = [];
    for (let j = 0; j < calcs.length; j++) {
      const c = calcs[j];
      const trace = traces[j];
      if (
        trace && c && c.t &&
        trace.visible === true &&
        trace.type === 'box' &&
        (trace.orientation || 'v') === orientation &&
        trace.xaxis === xa._id &&
        trace.yaxis === ya._id
      ) {
        boxList.push(j);
      }
    }
    setPositionOffset(traces, calcs, boxList, posAxis, layout);
  }
}

function setPositionOffset(
  traces: ReadonlyArray<BoxTrace | null | undefined>,
  calcs: ReadonlyArray<BoxCalc | null | undefined>,
  boxList: number[],
  posAxis: BoxCrossAxis,
  layout: BoxCrossLayout,
) {
  const axLetter = posAxis._id.charAt(0);
  const pointList: number[] = [];
  let shownPts = 0;
  for (const j of boxList) {
    for (const d of calcs[j]!.cd) {
      pointList.push(c2lClip(posAxis, d.pos));
      shownPts += d.pts.v.length;
    }
  }
  if (!pointList.length) return;

  // box plots - update dPos based on multiple traces
  const boxdv = distinctVals(pointList);
  if (posAxis.type === 'category' || posAxis.type === 'multicategory') boxdv.minDiff = 1;
  const dPos0 = boxdv.minDiff / 2;

  // check for forced minimum dtick
  minDtick(posAxis, boxdv.minDiff, boxdv.vals[0], true);

  const numTotal = layout._numBoxes;
  const group = layout.boxmode === 'group' && numTotal > 1;
  const groupFraction = 1 - layout.boxgap;
  const groupGapFraction = 1 - layout.boxgroupgap;

  // N.B. declared once per call: Plotly's `var` pads carry over from one trace to the next
  let ppadplus: number | undefined;
  let ppadminus: number | undefined;
  for (const j of boxList) {
    const trace = traces[j]!;
    const calc = calcs[j]!;
    const t = calc.t!;
    const width = trace.width;
    let dPos: number;
    let bdPos: number;
    let bPos: number;
    let wHover: number;
    if (width) {
      dPos = bdPos = wHover = width / 2;
      bPos = 0;
    } else {
      dPos = dPos0;
      if (group) {
        const groupId = posAxis._id + trace.orientation;
        const alignmentGroups = (layout._alignmentOpts || {})[groupId] || {};
        const alignmentGroupOpts = alignmentGroups[trace.alignmentgroup as string] || ({} as Partial<AlignmentGroup>);
        const nOffsetGroups = Object.keys(alignmentGroupOpts.offsetGroups || {}).length;
        const num = nOffsetGroups || numTotal;
        const shift = nOffsetGroups ? (trace._offsetIndex as number) : t.num;
        bdPos = (dPos * groupFraction * groupGapFraction) / num;
        bPos = 2 * dPos * (-0.5 + (shift + 0.5) / num) * groupFraction;
        wHover = (dPos * groupFraction) / num;
      } else {
        bdPos = dPos * groupFraction * groupGapFraction;
        bPos = 0;
        wHover = dPos;
      }
    }
    t.dPos = dPos;
    t.bPos = bPos;
    t.bdPos = bdPos;
    t.wHover = wHover;
    t.wdPos = bdPos * trace.whiskerwidth;

    // box-only value-space push and pads (sides are a violin feature)
    const edge = bPos + bdPos;
    const pushplus = dPos;
    const pushminus = dPos;
    const edgeplus = edge;
    const edgeminus = edge;
    let vpadplus: number;
    let vpadminus: number;
    let padded = Boolean(width);
    const hasPts = !!trace.boxpoints && shownPts > 0;
    if (hasPts) {
      const pointpos = trace.pointpos as number;
      const jitter = trace.jitter as number;
      const ms = (trace.marker as BoxMarker).size / 2;
      let pp = 0;
      if (pointpos + jitter >= 0) {
        pp = edge * (pointpos + jitter);
        if (pp > pushplus) {
          // (++) beyond plus-value, use pp
          padded = true;
          ppadplus = ms;
          vpadplus = pp;
        } else if (pp > edgeplus) {
          // (+), use push-value (it's bigger), but add px-pad
          ppadplus = ms;
          vpadplus = pushplus;
        }
      }
      if (pp <= pushplus) vpadplus = pushplus;
      let pm = 0;
      if (pointpos - jitter <= 0) {
        pm = -edge * (pointpos - jitter);
        if (pm > pushminus) {
          padded = true;
          ppadminus = ms;
          vpadminus = pm;
        } else if (pm > edgeminus) {
          ppadminus = ms;
          vpadminus = pushminus;
        }
      }
      if (pm <= pushminus) vpadminus = pushminus;
    } else {
      vpadplus = pushplus;
      vpadminus = pushminus;
    }
    const pos = calc.cd.map((d) => d.pos);
    calc.posExtremes = findExtremes(posAxis, pos, {
      padded,
      vpadminus: vpadminus!,
      vpadplus: vpadplus!,
      vpadLinearized: true,
      // N.B. SVG px-space positive/negative
      ppadminus: axLetter === 'x' ? ppadminus : ppadplus,
      ppadplus: axLetter === 'x' ? ppadplus : ppadminus,
    });
  }
}

// ===========================================================================
// plot geometry (plot.js) and style (style.js)
// ===========================================================================

/** The axis conversions the geometry needs (FullAxis provides them). */
export interface BoxPixelAxis {
  type?: string;
  /** linearized range (log axes clip nonpositive positions against it) */
  range?: [number, number];
  c2l(v: number, clip?: boolean): number;
  l2p(v: number): number;
  c2p(v: number, clip?: boolean): number;
}

/** Plotly's l2p / c2p return BADNUM (undefined) for non-numeric input */
function lpx(ax: BoxPixelAxis, l: number): number | undefined {
  if (!finite(l)) return undefined;
  const p = ax.l2p(l);
  return finite(p) ? p : undefined;
}
function cpx(ax: BoxPixelAxis, c: number): number | undefined {
  if (!finite(c)) return undefined;
  const p = ax.c2p(c, true);
  return finite(p) ? p : undefined;
}
/** `undefined + 0` in Plotly's `l2p(...) + bPosPxOffset` */
const plus0 = (v: number | undefined) => (v === undefined ? NaN : v + 0);

/**
 * One box's pixel geometry (plot.js plotBoxAndWhiskers). Position-axis
 * values are NaN when off-axis; value-axis ones are undefined (Plotly's
 * BADNUM) when the statistic has no pixel.
 */
export interface BoxGeometry {
  pos0: number;
  pos1: number;
  posc: number;
  /** whisker cap ends */
  posw0: number;
  posw1: number;
  /** median line ends (narrower when notched) */
  posm0: number;
  posm1: number;
  /** box ends (q1/q3, or mean ∓ sd in sizemode 'sd') */
  q1: number | undefined;
  q3: number | undefined;
  /** median (kept at least 1px inside the box) */
  m: number;
  /** whisker ends */
  lf: number | undefined;
  uf: number | undefined;
  /** notch ends */
  ln: number | undefined;
  un: number | undefined;
  notched: boolean;
  showWhiskers: boolean;
  /** whisker caps are drawn (whiskerwidth > 0) */
  caps: boolean;
  horizontal: boolean;
}

/** plot.js plotBoxAndWhiskers: the pixel geometry of box `d` (rangebreaks not ported). */
export function boxGeometry(d: BoxCalcItem, t: BoxCalcT, trace: BoxTrace, posAxis: BoxPixelAxis, valAxis: BoxPixelAxis): BoxGeometry {
  const bPos = t.bPos;
  const wdPos = t.wdPos || 0;
  const whiskerWidth = trace.whiskerwidth || 0;
  const showWhiskers = trace.showwhiskers !== false;
  const notched = trace.notched || false;
  const nw = notched ? 1 - 2 * (trace.notchwidth as number) : 1;
  const bdPos0 = t.bdPos;
  const bdPos1 = t.bdPos;
  const lcenter = c2lClip(posAxis, d.pos + bPos);
  const pos0 = plus0(lpx(posAxis, lcenter - bdPos0));
  const pos1 = plus0(lpx(posAxis, lcenter + bdPos1));
  const posc = plus0(lpx(posAxis, lcenter));
  const posw0 = plus0(lpx(posAxis, lcenter - wdPos));
  const posw1 = plus0(lpx(posAxis, lcenter + wdPos));
  const posm0 = plus0(lpx(posAxis, lcenter - bdPos0 * nw));
  const posm1 = plus0(lpx(posAxis, lcenter + bdPos1 * nw));
  const sdmode = trace.sizemode === 'sd';
  const q1 = cpx(valAxis, sdmode ? d.mean - d.sd : d.q1);
  const q3 = sdmode ? cpx(valAxis, d.mean + d.sd) : cpx(valAxis, d.q3);
  // make sure median isn't identical to either of the quartiles, so we can see it
  const lo = Math.min(q1 as number, q3 as number);
  const hi = Math.max(q1 as number, q3 as number);
  const m = constrain((sdmode ? cpx(valAxis, d.mean) : cpx(valAxis, d.med)) as number, lo + 1, hi - 1);
  const useExtremes = trace.boxpoints === false || sdmode;
  const lf = cpx(valAxis, useExtremes ? d.min : d.lf);
  const uf = cpx(valAxis, useExtremes ? d.max : d.uf);
  const ln = cpx(valAxis, d.ln);
  const un = cpx(valAxis, d.un);
  return {
    pos0, pos1, posc, posw0, posw1, posm0, posm1, q1, q3, m, lf, uf, ln, un,
    notched, showWhiskers, caps: whiskerWidth !== 0, horizontal: trace.orientation === 'h',
  };
}

/** The SVG `d` of path.box (median line, box with notches, whiskers and caps), as Plotly writes it. */
export function boxPathD(g: BoxGeometry): string {
  const { pos0, pos1, posc, posw0, posw1, posm0, posm1, q1, q3, m, lf, uf, ln, un, notched, showWhiskers, caps } = g;
  if (g.horizontal) {
    return (
      'M' + m + ',' + posm0 + 'V' + posm1 + // median line
      'M' + q1 + ',' + pos0 + 'V' + pos1 + // left edge
      (notched ? 'H' + ln + 'L' + m + ',' + posm1 + 'L' + un + ',' + pos1 : '') + // top notched edge
      'H' + q3 + // end of the top edge
      'V' + pos0 + // right edge
      (notched ? 'H' + un + 'L' + m + ',' + posm0 + 'L' + ln + ',' + pos0 : '') + // bottom notched edge
      'Z' + // end of the box
      (showWhiskers
        ? 'M' + q1 + ',' + posc + 'H' + lf + 'M' + q3 + ',' + posc + 'H' + uf + // whiskers
          (caps ? 'M' + lf + ',' + posw0 + 'V' + posw1 + 'M' + uf + ',' + posw0 + 'V' + posw1 : '')
        : '')
    );
  }
  return (
    'M' + posm0 + ',' + m + 'H' + posm1 + // median line
    'M' + pos0 + ',' + q1 + 'H' + pos1 + // top of the box
    (notched ? 'V' + ln + 'L' + posm1 + ',' + m + 'L' + pos1 + ',' + un : '') + // notched right edge
    'V' + q3 + // end of the right edge
    'H' + pos0 + // bottom of the box
    (notched ? 'V' + un + 'L' + posm0 + ',' + m + 'L' + pos0 + ',' + ln : '') + // notched left edge
    'Z' + // end of the box
    (showWhiskers
      ? 'M' + posc + ',' + q1 + 'V' + lf + 'M' + posc + ',' + q3 + 'V' + uf + // whiskers
        (caps ? 'M' + posw0 + ',' + lf + 'H' + posw1 + 'M' + posw0 + ',' + uf + 'H' + posw1 : '')
      : '')
  );
}

/** The mean line (and sd diamond) of one box (plot.js plotBoxMean); null without boxmean. */
export interface BoxMeanGeometry {
  pos0: number;
  pos1: number;
  posc: number;
  m: number | undefined;
  /** mean ∓ sd */
  sl: number | undefined;
  sh: number | undefined;
  sd: boolean;
  horizontal: boolean;
}

export function boxMeanGeometry(d: BoxCalcItem, t: BoxCalcT, trace: BoxTrace, posAxis: BoxPixelAxis, valAxis: BoxPixelAxis): BoxMeanGeometry | null {
  if (!trace.boxmean) return null;
  const lcenter = c2lClip(posAxis, d.pos + t.bPos);
  return {
    pos0: plus0(lpx(posAxis, lcenter - t.bdPos)),
    pos1: plus0(lpx(posAxis, lcenter + t.bdPos)),
    posc: plus0(lpx(posAxis, lcenter)),
    m: cpx(valAxis, d.mean),
    sl: cpx(valAxis, d.mean - d.sd),
    sh: cpx(valAxis, d.mean + d.sd),
    sd: trace.boxmean === 'sd',
    horizontal: trace.orientation === 'h',
  };
}

/** The SVG `d` of path.mean, as Plotly writes it. */
export function boxMeanPathD(g: BoxMeanGeometry): string {
  const { pos0, pos1, posc, m, sl, sh } = g;
  if (g.horizontal) {
    return 'M' + m + ',' + pos0 + 'V' + pos1 + (g.sd ? 'm0,0L' + sl + ',' + posc + 'L' + m + ',' + pos0 + 'L' + sh + ',' + posc + 'Z' : '');
  }
  return 'M' + pos0 + ',' + m + 'H' + pos1 + (g.sd ? 'm0,0L' + posc + ',' + sl + 'L' + pos0 + ',' + m + 'L' + posc + ',' + sh + 'Z' : '');
}

/** Each box's drawn points along the position axis (calcdata units) and suspected-outlier flags. */
export interface BoxPointPositions {
  /** per box: position-axis coordinate of each point in pts (jittered) */
  pos: Float64Array[];
  /** per box: 1 for suspected outliers (pt.so), with boxpoints 'suspectedoutliers' */
  so: Uint8Array[];
}

/**
 * plot.js plotPoints: point positions with Plotly's density-scaled jitter.
 * The pseudo-random sequence is re-seeded per trace and consumed box by box
 * in value order, so points land where Plotly puts them.
 */
export function boxPointPositions(calc: BoxCalc, trace: BoxTrace): BoxPointPositions {
  const out: BoxPointPositions = { pos: [], so: [] };
  const t = calc.t;
  const mode = trace.boxpoints;
  if (!t || !mode) return out;
  const rng = new PseudoRandom();
  const jitter = trace.jitter as number;
  const pointpos = trace.pointpos as number;
  const { bPos, bdPos } = t;
  for (const d of calc.cd) {
    const pts = d.pts.v;
    const n = pts.length;
    // normally use IQR, but if this is 0 or too small, use max-min
    const typicalSpread = Math.max((d.max - d.min) / 10, d.q3 - d.q1);
    const minSpread = typicalSpread * 1e-9;
    const spreadLimit = typicalSpread * JITTERSPREAD;
    let jitterFactors: Float64Array | null = null;
    let maxJitterFactor = 0;
    let newJitter = 0;
    if (jitter) {
      jitterFactors = new Float64Array(n);
      if (typicalSpread === 0) {
        // edge case of no spread at all: fall back to max jitter
        maxJitterFactor = 1;
        jitterFactors.fill(1);
      } else {
        for (let i = 0; i < n; i++) {
          const i0 = Math.max(0, i - JITTERCOUNT);
          let pmin = pts[i0];
          const i1 = Math.min(n - 1, i + JITTERCOUNT);
          let pmax = pts[i1];
          if (mode !== 'all') {
            if (pts[i] < d.lf) pmax = Math.min(pmax, d.lf);
            else pmin = Math.max(pmin, d.uf);
          }
          let jitterFactor = Math.sqrt((spreadLimit * (i1 - i0)) / (pmax - pmin + minSpread)) || 0;
          jitterFactor = constrain(Math.abs(jitterFactor), 0, 1);
          jitterFactors[i] = jitterFactor;
          maxJitterFactor = Math.max(jitterFactor, maxJitterFactor);
        }
      }
      newJitter = (jitter * 2) / (maxJitterFactor || 1);
    }
    const pos = new Float64Array(n);
    const so = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const jitterOffset = jitter ? newJitter * jitterFactors![i] * (rng.next() - 0.5) : 0;
      pos[i] = d.pos + bPos + bdPos * (pointpos + jitterOffset);
      const v = pts[i];
      // tag suspected outliers
      if (mode === 'suspectedoutliers' && v < (d.uo as number) && v > (d.lo as number)) so[i] = 1;
    }
    out.pos.push(pos);
    out.so.push(so);
  }
  return out;
}

/**
 * Drawing.translatePoint: the point's `transform` ('translate(x,y)'), or
 * null when it has no pixel (Plotly leaves such points untransformed).
 */
export function pointTransform(xc: number, yc: number, xa: BoxPixelAxis, ya: BoxPixelAxis): string | null {
  const x = finite(xc) ? xa.c2p(xc) : NaN;
  const y = finite(yc) ? ya.c2p(yc) : NaN;
  if (!finite(x) || !finite(y)) return null;
  return x || y ? 'translate(' + x + ',' + y + ')' : '';
}

/** style.js + Drawing.singlePointStyle: what a box and its points are painted with. */
export interface BoxStyle {
  /** trace.opacity on the trace group */
  opacity: number;
  box: { strokeWidth: number; stroke: string; fill: string };
  /** path.mean: stroke-dasharray `${2w}px,${w}px` */
  mean: { strokeWidth: number; stroke: string; dash: string } | null;
  /** points; suspected outliers use `outlier` */
  point: { size: number; radius: number; symbol: string | number; opacity: number; fill: string; stroke: string; strokeWidth: number } | null;
  outlier: { fill: string; stroke: string; strokeWidth: number } | null;
}

export function boxStyle(trace: BoxTrace): BoxStyle {
  const lineWidth = trace.line.width;
  const m = trace.marker;
  return {
    opacity: trace.opacity,
    box: { strokeWidth: lineWidth, stroke: trace.line.color, fill: trace.fillcolor },
    mean: trace.boxmean ? { strokeWidth: lineWidth, stroke: trace.line.color, dash: `${2 * lineWidth}px,${lineWidth}px` } : null,
    point:
      m && trace.boxpoints
        ? {
            size: m.size,
            // makePointStyleFns ms2mrc: (marker.size || 6) / 2, also the hover radius (mrc)
            radius: (m.size || 6) / 2,
            symbol: m.symbol,
            opacity: m.opacity,
            fill: m.color || 'rgba(0,0,0,0)',
            stroke: m.line.color,
            strokeWidth: m.line.width || 0,
          }
        : null,
    outlier:
      m && trace.boxpoints === 'suspectedoutliers'
        ? { fill: m.outliercolor, stroke: m.line.outliercolor as string, strokeWidth: m.line.outlierwidth as number }
        : null,
  };
}

// ===========================================================================
// hover (hover.js, fx/hover.js, fx/helpers.js) and event data (event_data.js)
// ===========================================================================

/** The axis state hover needs (FullAxis provides it; range is in linearized units). */
export interface BoxHoverAxis extends BoxPixelAxis {
  _id: string;
  type: string;
  _length: number;
  _offset: number;
  range: [number, number];
  p2c(px: number): number;
  l2c(v: number): number;
  c2d(v: number): unknown;
  /** date axes: compare-mode hover converts the winning label back with d2c */
  d2c?(v: unknown): number;
  /** category axes: name → index (compare-mode hover) */
  _categoriesMap?: Record<string, number>;
}

/** Axes.hoverLabelText(ax, val, hoverformat) */
export type HoverLabelTextFn = (ax: BoxHoverAxis, val: number, hoverformat: string | undefined) => string;
/** Axes.tickText(ax, ax.c2l(err), 'hover').text for the "± sd" suffix */
export type HoverErrTextFn = (ax: BoxHoverAxis, err: number) => string;

/**
 * Axes.hoverLabelText through this repo's label formatters; the axis must
 * also satisfy their tick interfaces (FullAxis after tick preparation does).
 */
export const defaultHoverLabelText: HoverLabelTextFn = (ax, val, hoverformat) => {
  const fmt = hoverformat || undefined;
  if (ax.type === 'date') return dateHoverText(ax as unknown as DateTickAxis, val, fmt);
  if (ax.type === 'log') return logHoverText(ax as unknown as LogTickAxis, val, fmt);
  if (ax.type === 'category') return categoryHoverText(ax as unknown as { _categories: unknown[] }, val);
  const a = ax as unknown as NumFormatAxis;
  return numFormat(ax.c2l(val), fmt ? { ...a, hoverformat: fmt } : a, true);
};
/** Axes.tickText(ax, ax.c2l(err), 'hover'): the axis' own hoverformat, no trace override */
export const defaultHoverErrText: HoverErrTextFn = (ax, err) => defaultHoverLabelText(ax, err, undefined);

/** One hover label candidate (Plotly's pointData after hoverPoints and cleanPoint). */
export interface BoxHoverPoint {
  trace: BoxTrace;
  calc: BoxCalc;
  /** Plotly pointData.index: the box index for box stats, pt.i for points */
  index: number | [number, number];
  /** the box this label belongs to (index into calc.cd) */
  cdIndex: number;
  /** box stats only */
  attr?: BoxStat;
  hoverOnBox?: true;
  distance: number;
  spikeDistance: number | undefined;
  xSpike?: number;
  ySpike?: number;
  /** the hover colour (label background) */
  color: string;
  name: string | undefined;
  /** label anchor box in px relative to the plot area (clamped to it by cleanPoint) */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  xLabelVal?: number;
  yLabelVal?: number;
  xLabel?: string;
  yLabel?: string;
  /** c2d of the label values (event x / y) */
  xVal?: unknown;
  yVal?: unknown;
  xerr?: number;
  yerr?: number;
  text?: unknown;
  /** false for box stats (no template support), trace.hovertemplate for points */
  hovertemplate: unknown;
  /** cleanPoint posref */
  posref?: number;
  /** cleanPoint: this label's hoverinfo from an array trace hoverinfo (calcdata 'hi'), when it has one */
  hoverinfo?: string | unknown[];
}

export interface BoxHoverContext {
  xa: BoxHoverAxis;
  ya: BoxHoverAxis;
  /** fullLayout.hoverdistance (-1: Infinity) */
  hoverdistance?: number;
  /** fullLayout.spikedistance (-1: Infinity) */
  spikedistance?: number;
  labelText?: HoverLabelTextFn;
  errText?: HoverErrTextFn;
  /** fullLayout.boxmode: in 'group' mode the compare-mode second search is shifted by dPos */
  boxmode?: 'group' | 'overlay';
  /** a programmatic Fx.hover: pixel positions outside the plot are searched too */
  programmatic?: boolean;
}

/** Fx.inbox */
function inbox(v0: number, v1: number, passVal: number): number {
  return v0 * v1 < 0 || v0 === 0 ? passVal : Infinity;
}

interface PointData {
  distance: number;
  index: number | false;
  maxHoverDistance: number;
  maxSpikeDistance: number;
}

/**
 * box hoverPoints (hover.js) for one trace: in closest mode a point under the
 * cursor wins, else the box stats (one label per statistic); in x / y mode
 * both. `xval` / `yval` are the cursor in calcdata units (ax.p2c(px));
 * `distance` is the distance to beat (min of the best so far and
 * hoverdistance). Results are not yet passed through cleanBoxHoverPoint.
 */
export function boxHoverPoints(
  calc: BoxCalc,
  trace: BoxTrace,
  xval: number,
  yval: number,
  hovermode: 'closest' | 'x' | 'y' | 'x unified' | 'y unified',
  ctx: BoxHoverContext,
  distance = Infinity,
): BoxHoverPoint[] {
  const hoverdistance = ctx.hoverdistance === undefined ? 20 : ctx.hoverdistance === -1 ? Infinity : ctx.hoverdistance;
  const spikedistance = ctx.spikedistance === undefined || ctx.spikedistance === -1 ? Infinity : ctx.spikedistance;
  const pointData: PointData = {
    distance: Math.min(distance, hoverdistance),
    index: false,
    maxHoverDistance: hoverdistance,
    maxSpikeDistance: spikedistance,
  };
  const hoveron = trace.hoveron;
  let closeBoxData: BoxHoverPoint[] = [];
  let closePtData: BoxHoverPoint | false = false;
  if (hoveron.indexOf('boxes') !== -1) closeBoxData = closeBoxData.concat(hoverOnBoxes(calc, trace, pointData, xval, yval, hovermode, ctx));
  if (hoveron.indexOf('points') !== -1) closePtData = hoverOnPoints(calc, trace, pointData, xval, yval, ctx);
  // closest: the best single point if there's one in range, else the box stats
  if (hovermode === 'closest') return closePtData ? [closePtData] : closeBoxData;
  // compare modes: a point AND the box stats
  if (closePtData) closeBoxData.push(closePtData);
  return closeBoxData;
}

function hoverOnBoxes(calc: BoxCalc, trace: BoxTrace, pointData: PointData, xval: number, yval: number, hovermode: string, ctx: BoxHoverContext): BoxHoverPoint[] {
  const cd = calc.cd;
  const t = calc.t;
  if (!t || !cd.length) return [];
  const { xa, ya } = ctx;
  const labelText = ctx.labelText ?? defaultHoverLabelText;
  const isH = trace.orientation === 'h';
  const pAxis = isH ? ya : xa;
  const vAxis = isH ? xa : ya;
  const pLetter: 'x' | 'y' = isH ? 'y' : 'x';
  const vLetter: 'x' | 'y' = isH ? 'x' : 'y';
  const vVal = isH ? xval : yval;
  const pVal = isH ? yval : xval;
  const boxDelta = t.bdPos;
  const posAcceptance = t.wHover;
  // if two boxes are overlaying, let the narrowest one win
  const pseudoDistance = Math.min(1, boxDelta / Math.abs(pAxis.l2c(pAxis.range[1]) - pAxis.l2c(pAxis.range[0])));
  const hoverPseudoDistance = pointData.maxHoverDistance - pseudoDistance;
  const spikePseudoDistance = pointData.maxSpikeDistance - pseudoDistance;
  const shiftPos = (di: BoxCalcItem) => pAxis.c2l(di.pos) + t.bPos - pAxis.c2l(pVal);
  const dPos = (di: BoxCalcItem) => {
    const pos = shiftPos(di);
    return inbox(pos - posAcceptance, pos + posAcceptance, hoverPseudoDistance);
  };
  const dVal = (di: BoxCalcItem) => inbox(di.min - vVal, di.max - vVal, hoverPseudoDistance);
  const dx = isH ? dVal : dPos;
  const dy = isH ? dPos : dVal;
  const dxy = (di: BoxCalcItem) => (dx(di) + dy(di)) / 2;
  const distfn = hovermode === 'closest' ? dxy : hovermode.charAt(0) === 'x' ? dx : dy;
  // Fx.getClosest
  for (let i = 0; i < cd.length; i++) {
    const newDistance = distfn(cd[i]);
    if (newDistance <= pointData.distance) {
      pointData.index = i;
      pointData.distance = newDistance;
    }
  }
  if (pointData.index === false) return [];
  const index = pointData.index;
  const di = cd[index];
  const lc = trace.line.color;
  const mc = trace.marker?.color;
  let color: string;
  if (colorOpacity(lc) && trace.line.width) color = lc;
  else if (colorOpacity(mc) && trace.boxpoints) color = mc as string;
  else color = trace.fillcolor;

  const p0 = pAxis.c2p(di.pos + t.bPos - boxDelta, true);
  const p1 = pAxis.c2p(di.pos + t.bPos + boxDelta, true);
  const spikeDistance = (dxy(di) * spikePseudoDistance) / hoverPseudoDistance;
  const spikePos = pAxis.c2p(di.pos, true);

  const hasMean = !!trace.boxmean || trace.sizemode === 'sd';
  const hasFences = !!trace.boxpoints;
  // labels with equal values keep the order they'd have if unequal
  const attrs: BoxStat[] =
    hasFences && hasMean ? ['max', 'uf', 'q3', 'med', 'mean', 'q1', 'lf', 'min']
    : hasFences ? ['max', 'uf', 'q3', 'med', 'q1', 'lf', 'min']
    : hasMean ? ['max', 'q3', 'med', 'mean', 'q1', 'min']
    : ['max', 'q3', 'med', 'q1', 'min'];
  const rev = vAxis.range[1] < vAxis.range[0];
  if (trace.orientation === (rev ? 'v' : 'h')) attrs.reverse();

  const out: BoxHoverPoint[] = [];
  for (const attr of attrs) {
    const val = di[attr];
    const valPx = vAxis.c2p(val, true);
    const p: BoxHoverPoint = {
      trace,
      calc,
      index,
      cdIndex: index,
      attr,
      hoverOnBox: true,
      distance: pointData.distance,
      spikeDistance: undefined,
      color,
      name: '',
      x0: 0,
      x1: 0,
      y0: 0,
      y1: 0,
      hovertemplate: false,
    };
    p[`${pLetter}0`] = p0;
    p[`${pLetter}1`] = p1;
    p[`${pLetter}LabelVal`] = di.pos;
    p[`${vLetter}0`] = p[`${vLetter}1`] = valPx;
    p[`${vLetter}LabelVal`] = val;
    p[`${vLetter}Label`] = (t.labels ? t.labels[attr] + ' ' : '') + labelText(vAxis, val, trace[`${vLetter}hoverformat`] as string | undefined);
    if (attr === 'mean' && (trace.boxmean === 'sd' || trace.sizemode === 'sd')) p[`${vLetter}err`] = di.sd;
    // only keep name and spikes on the median
    if (attr === 'med') {
      p.name = trace.name;
      p.spikeDistance = spikeDistance;
      p[`${pLetter}Spike`] = spikePos;
    }
    out.push(p);
  }
  return out;
}

function hoverOnPoints(calc: BoxCalc, trace: BoxTrace, pointData: PointData, xval: number, yval: number, ctx: BoxHoverContext): BoxHoverPoint | false {
  const { xa, ya } = ctx;
  const cd = calc.cd;
  if (!calc.t || !cd.length || !trace.boxpoints) return false;
  const positions = boxPointPositions(calc, trace);
  const isH = trace.orientation === 'h';
  const xPx = xa.c2p(xval);
  const yPx = ya.c2p(yval);
  // drawn points carry mrc = (marker.size || 6) / 2
  const mrc = ((trace.marker as BoxMarker).size || 6) / 2;
  const rad = Math.max(3, mrc || 0);
  let ijClosest: [number, number] | false = false;
  for (let i = 0; i < cd.length; i++) {
    const v = cd[i].pts.v;
    const p = positions.pos[i];
    for (let j = 0; j < v.length; j++) {
      const ptx = isH ? v[j] : p[j];
      const pty = isH ? p[j] : v[j];
      const dx = Math.max(Math.abs(xa.c2p(ptx) - xPx) - rad, 1 - 3 / rad);
      const dy = Math.max(Math.abs(ya.c2p(pty) - yPx) - rad, 1 - 3 / rad);
      const newDistance = Math.sqrt(dx * dx + dy * dy);
      if (newDistance <= pointData.distance) {
        pointData.distance = newDistance;
        ijClosest = [i, j];
      }
    }
  }
  if (!ijClosest) return false;
  const [ci, cj] = ijClosest;
  const di = cd[ci];
  const ptv = di.pts.v[cj];
  const ptp = positions.pos[ci][cj];
  const ptx = isH ? ptv : ptp;
  const pty = isH ? ptp : ptv;
  const xc = xa.c2p(ptx, true);
  const yc = ya.c2p(pty, true);
  const r = mrc || 1;
  const index: number | [number, number] = di.pts.j ? [di.pts.i[cj], di.pts.j[cj]] : di.pts.i[cj];
  const p: BoxHoverPoint = {
    trace,
    calc,
    index,
    cdIndex: ci,
    distance: pointData.distance,
    spikeDistance: pointData.distance,
    color: (trace.marker as BoxMarker).color,
    name: trace.name,
    x0: xc - r,
    x1: xc + r,
    y0: yc - r,
    y1: yc + r,
    hovertemplate: trace.hovertemplate,
  };
  if (isH) {
    p.xLabelVal = ptx;
    p.yLabelVal = di.pos;
    p.ySpike = ya.c2p(di.pos, true);
  } else {
    p.xLabelVal = di.pos;
    p.yLabelVal = pty;
    p.xSpike = xa.c2p(di.pos, true);
  }
  // Lib.fillText: hovertext then text (array entries via arraysToCalcdata)
  const textOf = (key: 'hovertext' | 'text') => {
    const src = trace[key];
    if (isArrayOrTypedArray(src)) {
      if (Array.isArray(index)) {
        const row = (src as ArrayLike<unknown>)[index[0]];
        return isArrayOrTypedArray(row) ? row[index[1]] : undefined;
      }
      return (src as ArrayLike<unknown>)[index];
    }
    return src;
  };
  const isValidText = (v: unknown) => !!v || v === 0;
  const htx = textOf('hovertext');
  if (isValidText(htx)) p.text = htx;
  else {
    const tx = textOf('text');
    if (isValidText(tx)) p.text = tx;
  }
  return p;
}

/**
 * fx/hover.js cleanPoint: posref, clamp the anchor box to the plot area,
 * format the x / y labels (+ "± sd" on the mean), apply hoverinfo.
 */
export function cleanBoxHoverPoint(d: BoxHoverPoint, hovermode: string, ctx: BoxHoverContext): BoxHoverPoint {
  const { xa, ya } = ctx;
  const labelText = ctx.labelText ?? defaultHoverLabelText;
  const errText = ctx.errText ?? defaultHoverErrText;
  const trace = d.trace;
  d.posref =
    hovermode === 'y' || (hovermode === 'closest' && trace.orientation === 'h')
      ? xa._offset + (d.x0 + d.x1) / 2
      : ya._offset + (d.y0 + d.y1) / 2;
  d.x0 = constrain(d.x0, 0, xa._length);
  d.x1 = constrain(d.x1, 0, xa._length);
  d.y0 = constrain(d.y0, 0, ya._length);
  d.y1 = constrain(d.y1, 0, ya._length);
  if (d.xLabelVal !== undefined) {
    if (d.xLabel === undefined) d.xLabel = labelText(xa, d.xLabelVal, trace.xhoverformat);
    d.xVal = xa.c2d(d.xLabelVal);
  }
  if (d.yLabelVal !== undefined) {
    if (d.yLabel === undefined) d.yLabel = labelText(ya, d.yLabelVal, trace.yhoverformat);
    d.yVal = ya.c2d(d.yLabelVal);
  }
  // for box means, add the range to the label
  if (d.xerr !== undefined && !Number.isNaN(d.xerr) && !(xa.type === 'log' && d.xerr <= 0)) {
    d.xLabel += ' ± ' + errText(xa, d.xerr);
    if (hovermode === 'x') d.distance += 1;
  }
  if (d.yerr !== undefined && !Number.isNaN(d.yerr) && !(ya.type === 'log' && d.yerr <= 0)) {
    d.yLabel += ' ± ' + errText(ya, d.yerr);
    if (hovermode === 'y') d.distance += 1;
  }
  // fill('hoverinfo', 'hi', 'hoverinfo'): with an array hoverinfo, calcdata item k holds item k
  // coerced (fx/calc.js fillArray). Point labels index cd by the input index (pt.i), so they read
  // another box's item, or none past the last box; [i, j] (2-D samples) reads cd[0]'s.
  const hi = itemHoverinfo(trace, d.index, d.calc.cd.length);
  if (hi) d.hoverinfo = hi;
  const infomode = d.hoverinfo || trace.hoverinfo;
  if (infomode && infomode !== 'all') {
    const flags: unknown[] = Array.isArray(infomode) ? infomode : typeof infomode === 'string' ? infomode.split('+') : Array.from(infomode as ArrayLike<unknown>);
    if (flags.indexOf('x') === -1) d.xLabel = undefined;
    if (flags.indexOf('y') === -1) d.yLabel = undefined;
    if (flags.indexOf('text') === -1) d.text = undefined;
    if (flags.indexOf('name') === -1) d.name = undefined;
  }
  return d;
}

/** cleanPoint getVal('hi', 'hoverinfo') for a box hover point */
function itemHoverinfo(trace: BoxTrace, index: number | [number, number], nBoxes: number): string | unknown[] | undefined {
  const hoverinfo = trace.hoverinfo;
  if (!isArrayOrTypedArray(hoverinfo)) return hoverinfo || undefined;
  const k = Array.isArray(index) ? 0 : index;
  // extractOption({}, trace, 'hi', 'hoverinfo') past the last box: the trace value is an array, so nothing
  if (k >= nBoxes || nBoxes === 0) return undefined;
  return coerceHoverinfo((hoverinfo as ArrayLike<unknown>)[k], trace._hoverinfoDflt ?? 'all') || undefined;
}

export interface BoxHoverEntry {
  trace: BoxTrace;
  calc: BoxCalc | null | undefined;
}

/** Array.prototype.sort(distanceSort) is stable */
function distanceSorted(hoverData: BoxHoverPoint[]): BoxHoverPoint[] {
  return hoverData
    .map((d, k) => ({ d, k }))
    .sort((a, b) => a.d.distance - b.d.distance || a.k - b.k)
    .map(({ d }) => d);
}

/** fx/hover.js hoverDataKey */
function hoverDataKey(d: BoxHoverPoint, ctx: BoxHoverContext): string {
  return [d.trace.index, d.index, d.x0, d.y0, d.name, d.attr, ctx.xa._id, ctx.ya._id].join(',');
}

/** fx/hover.js getCoord: the winning label's position for the compare-mode second search */
function getCoord(axLetter: 'x' | 'y', win: BoxHoverPoint, ax: BoxHoverAxis, boxmode: string | undefined): number | undefined {
  let val = win[`${axLetter}Val`] as number | undefined;
  if (ax.type === 'category') val = ax._categoriesMap ? ax._categoriesMap[val as unknown as string] : undefined;
  else if (ax.type === 'date') val = ax.d2c ? ax.d2c(val) : NaN;
  const t = win.calc.t;
  // N.B. compares the letter with the axis id, so only the first subplot's axes match
  if (t && t.posLetter === ax._id && boxmode === 'group') val = (val as number) + t.dPos;
  return val;
}

/**
 * fx/hover.js _hover for a subplot of box traces. Traces are searched in
 * zorder order. Closest mode passes the best distance on, and a trace that
 * finds something replaces what earlier traces found. Compare modes ('x' /
 * 'y') keep every trace's candidates, pick the nearest as the winner, search
 * again at the winner's position (getCoord) and merge the two passes as
 * Plotly does, dropping labels outside the winner's category. Returns the
 * cleaned labels in Plotly's order (gd._hoverdata order); the label layout
 * (hoverAvoidOverlaps) draws them.
 */
export function boxHover(
  entries: ReadonlyArray<BoxHoverEntry>,
  xpx: number,
  ypx: number,
  hovermode: 'closest' | 'x' | 'y' | 'x unified' | 'y unified',
  ctx: BoxHoverContext,
): BoxHoverPoint[] {
  const { xa, ya } = ctx;
  const hoverdistance = ctx.hoverdistance === undefined ? 20 : ctx.hoverdistance === -1 ? Infinity : ctx.hoverdistance;
  // hover.js only drops positions outside the plot for real mouse events; a programmatic Fx.hover
  // (ctx.programmatic) still searches
  if (!ctx.programmatic && (xpx < 0 || xpx > xa._length || ypx < 0 || ypx > ya._length)) return [];
  const xval = xa.p2c(xpx);
  const yval = ya.p2c(ypx);
  if (!finite(xval) || !finite(yval)) return [];
  const search = entries
    .map((e, k) => ({ e, k }))
    .filter(({ e }) => e && e.trace && e.trace.hoverinfo !== 'skip')
    .sort((a, b) => (a.e.trace.zorder || 0) - (b.e.trace.zorder || 0) || a.k - b.k)
    .map(({ e }) => e);
  let hoverData: BoxHoverPoint[] = [];
  // the pixel distance to beat; in x / y mode it stays Infinity (hoverdistance still caps it)
  let distance = Infinity;
  const findHoverPoints = (xv: number, yv: number) => {
    for (const { trace, calc } of search) {
      if (trace.visible !== true || trace._length === 0 || !calc || !calc.t) continue;
      const prev = hoverData.length;
      if (hoverdistance !== 0) {
        const pts = boxHoverPoints(calc, trace, xv, yv, hovermode, ctx, distance);
        for (const p of pts) if (finite(p.x0) && finite(p.y0)) hoverData.push(cleanBoxHoverPoint(p, hovermode, ctx));
      }
      // in closest mode, remove any existing (farther) points
      if (hovermode === 'closest' && hoverData.length > prev) {
        hoverData.splice(0, prev);
        distance = hoverData[0].distance;
      }
    }
  };
  findHoverPoints(xval, yval);
  hoverData = distanceSorted(hoverData);
  if (hovermode === 'closest') return hoverData;

  const axLetter = hovermode.charAt(0) as 'x' | 'y';
  const hoverAx = axLetter === 'x' ? xa : ya;
  // on a category axis drop points outside the category under the cursor (unless that drops all)
  if (hoverAx.type === 'category') {
    const cat = Math.round(axLetter === 'x' ? xval : yval);
    const filtered = hoverData.filter((p) => p[`${axLetter}LabelVal`] === cat);
    if (filtered.length) hoverData = filtered;
  }
  if (!hoverData.length) return hoverData;

  // pick the winning point; box traces keep all of the winner's labels
  const win = hoverData[0];
  hoverData = hoverData.filter((d) => d.trace.index === win.trace.index);
  const initLen = hoverData.length;
  const winX = getCoord('x', win, xa, ctx.boxmode);
  const winY = getCoord('y', win, ya, ctx.boxmode);
  // in compare mode, select every point at position
  if (winX !== undefined && winY !== undefined) findHoverPoints(winX, winY);
  else findHoverPoints(xval, yval);

  let finalPoints: BoxHoverPoint[] = [];
  const seen = new Map<string, number>();
  let id = 0;
  const insert = (d: BoxHoverPoint) => {
    const key = hoverDataKey(d, ctx);
    const s = seen.get(key);
    if (s === undefined) {
      id++;
      seen.set(key, id);
      finalPoints.push(d);
    } else {
      const oldId = s - 1;
      // N.B. Plotly never replaces the first entry (oldId > 0)
      if (oldId > 0 && Math.abs(d.distance) < Math.abs(finalPoints[oldId].distance)) finalPoints[oldId] = d;
    }
  };
  // insert the winning point(s) first, then the second search from the end
  for (let k = 0; k < initLen; k++) insert(hoverData[k]);
  for (let k = hoverData.length - 1; k > initLen - 1; k--) insert(hoverData[k]);
  // on category axes only keep points that fall in the hovered category
  if (hoverAx.type === 'category') {
    const winCat = win[`${axLetter}LabelVal`];
    finalPoints = finalPoints.filter((p) => p[`${axLetter}LabelVal`] === winCat);
  }
  return distanceSorted(finalPoints);
}

/**
 * _hover rotateLabels: labels stack as rotated (axis-side) labels in y mode
 * when several traces are searched or several labels shown, and in closest
 * mode when a searched trace is horizontal and several labels are shown.
 * `entries` are all the traces searched on the subplot (hoverinfo 'skip'
 * excluded by this function).
 */
export function boxRotateLabels(entries: ReadonlyArray<{ trace: { hoverinfo?: unknown; orientation?: string } }>, hoverData: ReadonlyArray<unknown>, hovermode: string): boolean {
  const searched = entries.filter((e) => e && e.trace && e.trace.hoverinfo !== 'skip');
  const anyHorizontal = searched.some((e) => e.trace.orientation === 'h');
  return (hovermode === 'y' && (searched.length > 1 || hoverData.length > 1)) || (hovermode === 'closest' && anyHorizontal && hoverData.length > 1);
}

/**
 * createHoverText's common label: in x / y mode the first label's x (y)
 * value is shown on the axis (and left out of the labels that share it).
 * `hoverData` are cleaned points (cleanBoxHoverPoint); `hoverdistance` is
 * the raw fullLayout.hoverdistance: createHoverText compares with it as is,
 * so -1 (no limit for the search) never shows a common label. Every label's
 * hoverinfo must hold 'all' or the hovermode letter.
 */
export function boxCommonLabel(hoverData: ReadonlyArray<BoxHoverPoint>, hovermode: string, hoverdistance = 20): string | undefined {
  if (hovermode !== 'x' && hovermode !== 'y') return undefined;
  const c0 = hoverData[0];
  if (!c0) return undefined;
  const t0 = c0[`${hovermode}Label`];
  if (t0 === undefined || !(c0.distance <= hoverdistance)) return undefined;
  for (const d of hoverData) {
    const hi = d.hoverinfo || d.trace.hoverinfo;
    if (!hi) continue;
    const parts: unknown[] = Array.isArray(hi) ? hi : typeof hi === 'string' ? hi.split('+') : Array.from(hi as ArrayLike<unknown>);
    if (parts.indexOf('all') === -1 && parts.indexOf(hovermode) === -1) return undefined;
  }
  // (box labels have no zLabel, so the allHaveZ rule never drops it)
  return t0;
}

export interface BoxLabelTextOptions {
  /** hoverlabel.namelength (layout default 15; -1: no limit) */
  nameLength?: number;
  /** trace._meta: `%{meta}` in names is filled from it */
  meta?: Obj;
}

/**
 * fx/hover.js getHoverLabelText for a box label (no hovertemplate: see
 * boxHovertemplate): the main text and the name shown beside it (plainText,
 * cut to hoverlabel.namelength). `commonLabel` is the x (y) label shown on
 * the axis in x (y) hovermode; an empty result with no name means no label.
 */
export function boxHoverLabelText(d: BoxHoverPoint, hovermode: string, commonLabel?: string, opts: BoxLabelTextOptions = {}): { text: string; name: string } {
  let name = '';
  if (d.name) {
    let n = String(d.name);
    if (opts.meta) n = templateString(n, opts.meta);
    name = plainText(n, { len: opts.nameLength ?? 15, allowedTags: NAME_ALLOWED_TAGS });
  }
  const h0 = hovermode.charAt(0);
  const h1 = h0 === 'x' ? 'y' : 'x';
  let text = '';
  const showCommon = (hovermode === 'x' || hovermode === 'y') && commonLabel !== undefined;
  if (showCommon && d[`${h0}Label` as 'xLabel'] === commonLabel) text = d[`${h1}Label` as 'xLabel'] || '';
  else if (d.xLabel === undefined) {
    if (d.yLabel !== undefined) text = d.yLabel;
  } else if (d.yLabel === undefined) text = d.xLabel;
  else text = '(' + d.xLabel + ', ' + d.yLabel + ')';
  if ((d.text || d.text === 0) && !Array.isArray(d.text)) text += (text ? '<br>' : '') + d.text;
  if (text === '' && !d.hovertemplate) text = name;
  return { text, name: text === name ? '' : name };
}

/**
 * The hovertemplate Plotly applies to a box label (fx/hover.js _hover):
 * false for box statistics ("no hovertemplate support yet"); for points
 * `cd[pt.index].ht || trace.hovertemplate || false`. N.B. fx/calc.js fills
 * `ht` per calcdata item, i.e. per *box*, while pt.index is the point's input
 * index, so an array hovertemplate gives point i the entry i only while i is
 * below the number of boxes; other points get the whole array (which Plotly
 * then fails to apply). Pass the result to hovertemplate.ts applyHovertemplate
 * (as `hovertemplate`, without a pointNumber) with the labels cleanBoxHoverPoint set.
 */
export function boxHovertemplate(d: BoxHoverPoint): unknown {
  if (d.hovertemplate === false) return false;
  const tmpl = d.trace.hovertemplate;
  let ht: unknown = false;
  if (typeof d.index === 'number' && d.index < d.calc.cd.length && isArrayOrTypedArray(tmpl)) ht = tmpl[d.index];
  return ht || tmpl || false;
}

/** box _arrayAttrs candidates in Plotly's schema crawl order (base attributes first) */
const BOX_ARRAY_ATTRS = [
  'ids', 'customdata', 'meta', 'hoverinfo',
  'hoverlabel.bgcolor', 'hoverlabel.bordercolor', 'hoverlabel.font.family', 'hoverlabel.font.size', 'hoverlabel.font.color',
  'hoverlabel.font.weight', 'hoverlabel.font.style', 'hoverlabel.font.variant', 'hoverlabel.font.textcase',
  'hoverlabel.font.lineposition', 'hoverlabel.font.shadow', 'hoverlabel.align', 'hoverlabel.namelength',
  'y', 'x', 'q1', 'median', 'q3', 'lowerfence', 'upperfence', 'notchspan', 'mean', 'sd', 'text', 'hovertext', 'hovertemplate',
];

function getPath(obj: unknown, astr: string): unknown {
  let cur = obj as any;
  for (const p of astr.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

/** trace._arrayAttrs for a full box trace */
export function boxArrayAttrs(trace: BoxTrace): string[] {
  return BOX_ARRAY_ATTRS.filter((a) => isArrayOrTypedArray(getPath(trace, a)));
}

/**
 * fx/helpers.js makeEventData with box's eventData hook, plus the bbox and
 * pixel centre _hover adds: the hover / click event point (data, fullData,
 * xaxis and yaxis are left to the caller). `gdOffset` is the graph div's
 * page offset (bbox is in page coordinates).
 */
export function boxEventData(d: BoxHoverPoint, ctx: { xa: BoxHoverAxis; ya: BoxHoverAxis }, gdOffset: { left: number; top: number } = { left: 0, top: 0 }): Obj {
  const out: Obj = {
    curveNumber: d.trace.index,
    pointNumber: d.index,
    pointIndex: d.index,
  };
  if (d.hoverOnBox) out.hoverOnBox = d.hoverOnBox;
  if (d.xLabelVal !== undefined) out.x = d.xVal;
  if (d.yLabelVal !== undefined) out.y = d.yVal;
  appendArrayPointValue(out, d.trace, boxArrayAttrs(d.trace), d.index);
  const { xa, ya } = ctx;
  const x0 = d.x0 + xa._offset;
  const x1 = d.x1 + xa._offset;
  const y0 = d.y0 + ya._offset;
  const y1 = d.y1 + ya._offset;
  out.bbox = {
    x0: Math.min(x0, x1) + gdOffset.left,
    x1: Math.max(x0, x1) + gdOffset.left,
    y0: Math.min(y0, y1) + gdOffset.top,
    y1: Math.max(y0, y1) + gdOffset.top,
  };
  out.xPixel = (x0 + x1) / 2;
  out.yPixel = (y0 + y1) / 2;
  return out;
}

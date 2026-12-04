/**
 * Bar traces, ported from plotly.js v4.3.1
 * (src/traces/bar/defaults.js, layout_defaults.js, layout_attributes.js,
 * style_defaults.js, calc.js, arrays_to_calcdata.js, cross_trace_calc.js,
 * sieve.js, helpers.js, plot.js, style.js, hover.js, event_data.js;
 * src/traces/scatter/xy_defaults.js and grouping_defaults.js;
 * src/plots/cartesian/set_convert.js makeCalcdata, autorange.js findExtremes /
 * concatExtremes, axes.js minDtick; src/lib/search.js distinctVals,
 * src/lib/coerce.js, src/lib/index.js mergeArray / extractOption / fillText;
 * src/components/fx/helpers.js inbox / getClosest;
 * src/components/drawing/index.js singlePointStyle).
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * Pure functions, no DOM: defaults run on the main thread, calc and the
 * cross-trace positioning may run in the render worker. Calcdata is kept as
 * columns (struct of arrays) instead of Plotly's array of objects, so a trace
 * with a million bars is a handful of Float64Arrays:
 *
 *   Plotly cd[i].p / .s / .b / .hasB      -> calc.p[i] / s[i] / b[i] / hasB[i]
 *   cd[i].w, cd[i][pLetter], cd[i][sLetter] -> calc.w[i], pos[i], top[i]
 *   cd[i].p0 / p1 / s0 / s1, _outmost      -> calc.p0[i] ... outmost[i]
 *   cd[0].t                                -> calc.t
 *   fullTrace._extremes[axId]              -> calc.extremes[letter]
 *
 * Plotly's BADNUM (`undefined`) is NaN here. Every value is in calcdata
 * units: data for linear and log axes, ms for dates, the index on category
 * axes. Text on bars (text / texttemplate / textposition / uniformtext),
 * rounded corners, patterns, error bars and x/yperiod are not ported.
 */
import type { Extreme } from './autorange';
import type { AxisType } from './defaults';
import { hasColorscale, isValidColor, makeColorScaleFunc, supplyColorscaleDefaults } from './colorscale';
import type { FullColorscale } from './colorscale';
import { isNumeric, libDateTime2ms, MAX_MS, MIN_MS } from './dates';
import { resolveAxisType } from './axistype';
import type { ResolvedAxisKind } from './axistype';
import { parseColor } from '../util/color';

type Obj = Record<string, any>;

export type Letter = 'x' | 'y';
export type Orientation = 'v' | 'h';
export type BarMode = 'stack' | 'group' | 'overlay' | 'relative';
export type BarNorm = '' | 'fraction' | 'percent';

const FP_SAFE = Number.MAX_VALUE * 1e-4;
/** Color.defaultLine */
export const DEFAULT_LINE = '#444';
/** what Plotly's Color functions draw for a colour they can't parse */
const BLACK = 'rgb(0, 0, 0)';

// --------------------------------------------------------------------------
// Lib helpers
// --------------------------------------------------------------------------

/** Lib.isArrayOrTypedArray */
export function isArrayOrTypedArray(a: unknown): a is ArrayLike<any> {
  return Array.isArray(a) || (ArrayBuffer.isView(a) && !(a instanceof DataView));
}

function isTypedArray(a: unknown): a is ArrayLike<number> {
  return ArrayBuffer.isView(a) && !(a instanceof DataView);
}

function isPlainObject(v: unknown): v is Obj {
  return Object.prototype.toString.call(v) === '[object Object]' && Object.getPrototypeOf(v) === Object.prototype;
}

/** Lib.minRowLength */
export function minRowLength(z: unknown): number {
  if (!isArrayOrTypedArray(z)) return 0;
  if (isArrayOrTypedArray(z[0])) {
    let len = Infinity;
    for (let i = 0; i < z.length; i++) len = Math.min(len, (z[i] as ArrayLike<unknown>)?.length ?? NaN);
    return len;
  }
  return z.length;
}

/** d3.round(x, n) (d3 v3) */
function d3round(x: number, n: number): number {
  const k = Math.pow(10, n);
  return Math.round(x * k) / k;
}

/** nestedProperty(container, 'a.b').get() for plain containers */
function nested(container: unknown, path: string): unknown {
  let cur = container as any;
  for (const p of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

// lib/coerce.js valTypes. Plotly's nestedProperty deletes a key set to null or
// undefined, so "unset" is undefined throughout.

/** valType 'number' (min/max inclusive), dflt when invalid */
export function coerceNumber<T>(v: unknown, dflt: T, min?: number, max?: number): number | T {
  if (!isNumeric(v) || (min !== undefined && (v as number) < min) || (max !== undefined && (v as number) > max)) return dflt;
  return +(v as number);
}

/** valType 'integer' */
export function coerceInteger<T>(v: unknown, dflt: T, min?: number, max?: number): number | T {
  if ((v as number) % 1 || !isNumeric(v) || (min !== undefined && (v as number) < min) || (max !== undefined && (v as number) > max)) return dflt;
  return +(v as number);
}

/** valType 'string': numbers become strings unless strict */
export function coerceString<T>(v: unknown, dflt: T, opts: { noBlank?: boolean; strict?: boolean } = {}): string | T {
  if (typeof v !== 'string') {
    if (opts.strict === true || typeof v !== 'number') return dflt;
    return String(v);
  }
  if (opts.noBlank && !v) return dflt;
  return v;
}

/** valType 'enumerated' */
export function coerceEnum<T, D>(v: unknown, values: readonly T[], dflt: D): T | D {
  return values.indexOf(v as T) === -1 ? dflt : (v as T);
}

/** valType 'boolean' */
export function coerceBoolean<D>(v: unknown, dflt: D): boolean | D {
  return v === true || v === false ? v : dflt;
}

/** valType 'any' (null/undefined -> dflt, then unset when that is null) */
export function coerceAny(v: unknown, dflt: unknown): unknown {
  const out = v === undefined ? dflt : v;
  return out === null ? undefined : out;
}

/** valType 'data_array' (typed-array specs {dtype, bdata} are not decoded: unset) */
export function coerceDataArray(v: unknown): ArrayLike<unknown> | undefined {
  return isArrayOrTypedArray(v) ? v : undefined;
}

/** valType 'color' with arrayOk */
function coerceColorArrayOk(v: unknown, dflt: string): unknown {
  if (isArrayOrTypedArray(v)) return v;
  return isValidColor(v) ? v : dflt;
}

/** valType 'flaglist' */
export function coerceFlaglist<D>(v: unknown, flags: readonly string[], extras: readonly string[], dflt: D): string | D {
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

const HOVERINFO_FLAGS = ['x', 'y', 'z', 'text', 'name'];
const HOVERINFO_EXTRAS = ['all', 'none', 'skip'];

// --------------------------------------------------------------------------
// trace defaults (plots.supplyTraceDefaults + bar/defaults.js)
// --------------------------------------------------------------------------

export interface FullBarMarker {
  /** a CSS colour, or one entry per bar (colours, or numbers for a colour scale) */
  color: unknown;
  /** number in [0, 1], or one entry per bar */
  opacity: unknown;
  line: { color: unknown; width: unknown; _colorscale?: boolean };
  /** marker.color is mapped through a colour scale (colorscale/helpers.hasColorscale) */
  _colorscale?: boolean;
  /** bar/defaults.js validateCornerradius; rounded corners are not drawn by this port */
  cornerradius?: number | string;
}

/** The fullData entry of a bar (or histogram) trace, as far as this port goes. */
export interface FullBarTrace {
  type: 'bar' | 'histogram';
  index: number;
  _input: Obj;
  uid: string;
  name: string;
  visible: boolean | 'legendonly';
  /** points (bar) or samples (histogram) */
  _length: number;
  xaxis: string;
  yaxis: string;
  orientation?: Orientation;
  x?: ArrayLike<unknown>;
  y?: ArrayLike<unknown>;
  x0?: unknown;
  dx?: number;
  y0?: unknown;
  dy?: number;
  /** unset (undefined) unless given; scalar or one per bar */
  base?: unknown;
  offset?: unknown;
  width?: unknown;
  offsetgroup?: string;
  alignmentgroup?: string;
  /** grouping_defaults.js */
  _offsetIndex?: number;
  marker: FullBarMarker;
  opacity: number;
  showlegend: boolean;
  legendgroup: string;
  /** 'all' on hovertemplate traces (Plotly leaves it unset there) */
  hoverinfo: unknown;
  hovertemplate: unknown;
  hovertemplatefallback: unknown;
  hovertext: unknown;
  text: unknown;
  xhoverformat: string;
  yhoverformat: string;
  customdata?: unknown;
  ids?: unknown;
  meta?: unknown;
  /** input attributes this port does not reproduce (feed the capability manifest) */
  _unsupported: string[];
  [key: string]: unknown;
}

export interface TraceDefaultsOptions {
  /** the trace's index in data: names default to `trace <index>` */
  index: number;
  /** layout.colorway[colorIndex % length], colorIndex counting earlier traces whose input isn't visible: false */
  defaultColor: string;
  /** data.length: a single-trace figure leaves 'name' out of the default hoverinfo */
  dataLength?: number;
}

/**
 * plots.supplyTraceDefaults: the attributes every trace type gets. Visible
 * traces also get customdata/ids/meta/showlegend/legendgroup; the trace
 * module fills in the rest, then opacity and hoverinfo (finishTraceDefaults).
 */
export function traceBaseDefaults(type: 'bar' | 'histogram', traceIn: Obj, opts: TraceDefaultsOptions): FullBarTrace {
  const visible = coerceEnum(traceIn.visible, [true, false, 'legendonly'] as const, true);
  const t: FullBarTrace = {
    type,
    index: opts.index,
    _input: traceIn,
    uid: traceIn.uid !== undefined && traceIn.uid !== null ? String(traceIn.uid) : `hp-${opts.index}`,
    name: coerceString(traceIn.name, `trace ${opts.index}`),
    visible,
    _length: 0,
    xaxis: 'x',
    yaxis: 'y',
    marker: { color: opts.defaultColor, opacity: 1, line: { color: DEFAULT_LINE, width: 0 } },
    opacity: 1,
    showlegend: true,
    legendgroup: '',
    // plots.supplyTraceDefaults coerces hoverinfo when the INPUT is visible, even if the
    // module later empties the trace; input visible:false never gets the key
    hoverinfo: !visible ? undefined : traceIn.hovertemplate ? 'all' : coerceHoverinfoValue(traceIn, opts),
    hovertemplate: '',
    hovertemplatefallback: '-',
    hovertext: '',
    text: '',
    xhoverformat: '',
    yhoverformat: '',
    _unsupported: [],
  };
  for (const a of ['xaxis', 'yaxis'] as const) {
    if (traceIn[a] !== undefined && traceIn[a] !== a.charAt(0)) t._unsupported.push(a);
  }
  if (visible) {
    const cd = coerceDataArray(traceIn.customdata);
    if (cd) t.customdata = cd;
    const ids = coerceDataArray(traceIn.ids);
    if (ids) t.ids = ids;
    if (traceIn.meta !== undefined && traceIn.meta !== null) t.meta = traceIn.meta;
    t.showlegend = coerceBoolean(traceIn.showlegend, true);
    t.legendgroup = coerceString(traceIn.legendgroup, '');
  }
  return t;
}

/** lib/coerce.js coerceHoverinfo */
export function coerceHoverinfoValue(traceIn: Obj, opts: TraceDefaultsOptions): unknown {
  const dflt = opts.dataLength === 1 ? 'x+y+z+text' : 'all';
  return isArrayOrTypedArray(traceIn.hoverinfo) ? traceIn.hoverinfo : coerceFlaglist(traceIn.hoverinfo, HOVERINFO_FLAGS, HOVERINFO_EXTRAS, dflt);
}

/** The tail of plots.supplyTraceDefaults: opacity, then hoverinfo unless there is a hovertemplate. */
export function finishTraceDefaults(t: FullBarTrace, traceIn: Obj, opts: TraceDefaultsOptions): void {
  t.opacity = coerceNumber(traceIn.opacity, 1, 0, 1);
  if (!t.hovertemplate) {
    // lib/coerce.js coerceHoverinfo
    t.hoverinfo = coerceHoverinfoValue(traceIn, opts);
  }
}

/** hovertext / hovertemplate / text: valType string, arrayOk */
function coerceStringArrayOk(v: unknown, dflt: string): unknown {
  return isArrayOrTypedArray(v) ? v : coerceString(v, dflt);
}

/** valType number with arrayOk: arrays as given, otherwise a valid number or unset */
function coerceNumberArrayOk(v: unknown, dflt: number | undefined, min?: number, max?: number): unknown {
  if (isArrayOrTypedArray(v)) return v;
  return coerceNumber(v, dflt, min, max);
}

/**
 * bar/style_defaults.js (marker.color / line.color / line.width / opacity),
 * shared by histograms. Colour scales are only detected here: the scale
 * itself is resolved by colorscale.ts supplyColorscaleDefaults once the data
 * range is known.
 */
export function barStyleDefaults(traceIn: Obj, t: FullBarTrace, defaultColor: string): void {
  const mIn = isPlainObject(traceIn.marker) ? traceIn.marker : {};
  const lIn = isPlainObject(mIn.line) ? mIn.line : {};
  t.marker = {
    color: coerceColorArrayOk(mIn.color, defaultColor),
    opacity: coerceNumberArrayOk(mIn.opacity, 1, 0, 1),
    line: {
      color: coerceColorArrayOk(lIn.color, DEFAULT_LINE),
      width: coerceNumberArrayOk(lIn.width, 0, 0),
    },
  };
  if (mIn.coloraxis !== undefined && mIn.coloraxis !== null) t._unsupported.push('marker.coloraxis');
  if (lIn.coloraxis !== undefined && lIn.coloraxis !== null) t._unsupported.push('marker.line.coloraxis');
  if (hasColorscale(traceIn.marker)) t.marker._colorscale = true;
  if (hasColorscale(mIn.line)) t.marker.line._colorscale = true;
  const pattern = mIn.pattern;
  if (isPlainObject(pattern) && (pattern.shape || pattern.path)) t._unsupported.push('marker.pattern');
}

/** bar/defaults.js validateCornerradius */
export function validateCornerradius(r: unknown): number | string | undefined {
  if (isNumeric(r)) {
    const n = +(r as number);
    if (n >= 0) return n;
  } else if (typeof r === 'string') {
    const s = r.trim();
    if (s.slice(-1) === '%' && isNumeric(s.slice(0, -1))) {
      const n = +s.slice(0, -1);
      if (n >= 0) return n + '%';
    }
  }
  return undefined;
}

/**
 * plots.supplyTraceDefaults + bar/defaults.js supplyDefaults for the attributes
 * this port draws. offsetgroup / alignmentgroup / marker.cornerradius are
 * coerced later by barCrossTraceDefaults (Plotly does them cross-trace too).
 */
export function supplyBarDefaults(traceIn: Obj, opts: TraceDefaultsOptions): FullBarTrace {
  const t = traceBaseDefaults('bar', traceIn, opts);
  if (!t.visible) return t;

  // scatter/xy_defaults.js
  const x = coerceDataArray(traceIn.x);
  const y = coerceDataArray(traceIn.y);
  if (x) t.x = x;
  if (y) t.y = y;
  let len = 0;
  if (x) {
    const xlen = minRowLength(x);
    if (y) len = Math.min(xlen, minRowLength(y));
    else {
      len = xlen;
      const y0 = coerceAny(traceIn.y0, 0);
      if (y0 !== undefined) t.y0 = y0;
      t.dy = coerceNumber(traceIn.dy, 1);
    }
    t._length = len;
  } else if (y) {
    len = minRowLength(y);
    const x0 = coerceAny(traceIn.x0, 0);
    if (x0 !== undefined) t.x0 = x0;
    t.dx = coerceNumber(traceIn.dx, 1);
    t._length = len;
  }
  if (!len) {
    t.visible = false;
    return t;
  }
  if (isArrayOrTypedArray(x?.[0]) || isArrayOrTypedArray(y?.[0])) t._unsupported.push('multicategory');
  // scatter/period_defaults.js
  if (traceIn.xperiod) t._unsupported.push('xperiod');
  if (traceIn.yperiod) t._unsupported.push('yperiod');

  t.xhoverformat = coerceString(traceIn.xhoverformat, '');
  t.yhoverformat = coerceString(traceIn.yhoverformat, '');
  t.orientation = coerceEnum(traceIn.orientation, ['v', 'h'] as const, t.x && !t.y ? 'h' : 'v');
  const base = isArrayOrTypedArray(traceIn.base) ? traceIn.base : coerceAny(traceIn.base, null);
  if (base !== undefined) t.base = base;
  const offset = coerceNumberArrayOk(traceIn.offset, undefined);
  if (offset !== undefined) t.offset = offset;
  const width = coerceNumberArrayOk(traceIn.width, undefined, 0);
  if (width !== undefined) t.width = width;

  t.text = coerceStringArrayOk(traceIn.text, '');
  t.hovertext = coerceStringArrayOk(traceIn.hovertext, '');
  t.hovertemplate = coerceStringArrayOk(traceIn.hovertemplate, '');
  t.hovertemplatefallback = coerceAny(traceIn.hovertemplatefallback, '-');
  // text on bars: drawn only when there is text and textposition isn't 'none'
  const textposition = isArrayOrTypedArray(traceIn.textposition) ? traceIn.textposition : coerceEnum(traceIn.textposition, ['inside', 'outside', 'auto', 'none'], 'auto');
  if ((t.text || traceIn.texttemplate) && textposition !== 'none') t._unsupported.push('text');
  noteCommonUnsupported(traceIn, t);

  barStyleDefaults(traceIn, t, opts.defaultColor);
  finishTraceDefaults(t, traceIn, opts);
  return t;
}

/** Attributes bars and histograms share that this port does not draw. */
export function noteCommonUnsupported(traceIn: Obj, t: FullBarTrace): void {
  for (const k of ['error_x', 'error_y'] as const) {
    const e = traceIn[k];
    // errorbars/defaults.js: visible defaults to 'array' in e || 'value' in e
    if (isPlainObject(e) && (e.visible === true || (e.visible === undefined && ('array' in e || 'value' in e)))) t._unsupported.push(k);
  }
  if (isArrayOrTypedArray(traceIn.selectedpoints)) t._unsupported.push('selectedpoints');
  for (const k of ['xcalendar', 'ycalendar'] as const) {
    if (traceIn[k] !== undefined && traceIn[k] !== 'gregorian') t._unsupported.push(k);
  }
  if (traceIn.cliponaxis === false) t._unsupported.push('cliponaxis');
  // Plotly keeps numeric strings in width/offset arrays and string-concatenates
  // them into p0/p1 (blank or nonsense bars; hover throws): not reproduced, fall back
  for (const k of ['width', 'offset'] as const) {
    const a = traceIn[k];
    if (Array.isArray(a) && a.some((v) => typeof v === 'string')) t._unsupported.push(k + ' (string entries)');
  }
}

// --------------------------------------------------------------------------
// axis type (plots/cartesian/type_defaults.js setAutoType)
// --------------------------------------------------------------------------

/**
 * type_defaults.js for a subplot holding bars / histograms: an explicit type
 * wins; otherwise the first trace with data on the axis decides (an array
 * with entries, or a truthy x0/y0), except that a histogram's count axis is
 * always linear. `fullData` are full traces (orientation coerced; traces that
 * are visible: false carry no data). Other trace types autotype from their
 * data as usual.
 */
export function barAxisType(letter: Letter, fullData: readonly Obj[], layoutIn: Obj | undefined): ResolvedAxisKind {
  const axIn = layoutIn?.[`${letter}axis`];
  const explicit = isPlainObject(axIn) ? axIn.type : undefined;
  if (explicit !== undefined && explicit !== '-') return resolveAxisType(letter, [], layoutIn);
  for (const t of fullData) {
    if (!t) continue;
    if ((t[`${letter}axis`] || letter) !== letter) continue;
    const arr = t[letter];
    if (!((isArrayOrTypedArray(arr) && arr.length) || t[`${letter}0`])) continue;
    if (t.type === 'histogram' && letter === ((t.orientation || 'v') === 'v' ? 'y' : 'x')) return 'linear';
    return resolveAxisType(letter, [{ [letter]: arr, [`${letter}0`]: t[`${letter}0`] }], layoutIn);
  }
  return 'linear';
}

// --------------------------------------------------------------------------
// layout defaults (bar/layout_defaults.js)
// --------------------------------------------------------------------------

export interface FullBarLayout {
  barmode: BarMode;
  /** undefined in overlay mode (Plotly does not coerce it there) */
  barnorm?: BarNorm;
  bargap: number;
  bargroupgap: number;
  barcornerradius?: number | string;
}

/** Fields of a full trace the layout and cross-trace defaults read. */
export interface BarLikeTraceRef {
  type: string;
  visible: boolean | 'legendonly';
  orientation?: Orientation;
  xaxis?: string;
  yaxis?: string;
  _input: Obj;
}

/**
 * bar/layout_defaults.js: barmode, barnorm, bargap, bargroupgap. Returns null
 * when no trace is a visible (true or 'legendonly') bar or histogram: Plotly
 * then deletes layout.barmode. `axisTypes` are the full axes' types (a
 * histogram binned on a non-category axis defaults bargap to 0).
 */
export function supplyBarLayoutDefaults(
  layoutIn: Obj | undefined,
  fullData: readonly BarLikeTraceRef[],
  axisTypes: { x: string; y: string },
): FullBarLayout | null {
  const l = layoutIn || {};
  let hasBars = false;
  let shouldBeGapless = false;
  let gappedAnyway = false;
  const usedSubplots: Record<string, boolean> = Object.create(null);
  const mode = coerceEnum(l.barmode, ['stack', 'group', 'overlay', 'relative'] as const, 'group');
  const isGroup = mode === 'group';

  for (const trace of fullData) {
    if ((trace.type === 'bar' || trace.type === 'histogram') && trace.visible) hasBars = true;
    else continue;
    let subploti = String(trace.xaxis ?? 'x') + String(trace.yaxis ?? 'y');
    if (isGroup) {
      // two grouped bar traces on one subplot get a gap even when they are histograms
      if (usedSubplots[subploti]) gappedAnyway = true;
      usedSubplots[subploti] = true;
    } else {
      // Plotly tests `usedSubplots.length > 0` here, which a plain object never
      // passes, so other barmodes never force the gap
      subploti += trace._input.offsetgroup;
      usedSubplots[subploti] = true;
    }
    if (trace.visible && trace.type === 'histogram') {
      const paType = trace.orientation === 'v' ? axisTypes.x : axisTypes.y;
      if (paType !== 'category') shouldBeGapless = true;
    }
  }
  if (!hasBars) return null;

  const out: FullBarLayout = {
    barmode: mode,
    bargap: coerceNumber(l.bargap, shouldBeGapless && !gappedAnyway ? 0 : 0.2, 0, 1),
    bargroupgap: coerceNumber(l.bargroupgap, 0, 0, 1),
  };
  if (mode !== 'overlay') out.barnorm = coerceEnum(l.barnorm, ['', 'fraction', 'percent'] as const, '');
  const r = validateCornerradius(l.barcornerradius);
  if (r !== undefined) out.barcornerradius = r;
  return out;
}

// --------------------------------------------------------------------------
// cross-trace defaults: alignment / offset groups (scatter/grouping_defaults.js)
// --------------------------------------------------------------------------

export interface AlignmentGroup {
  traces: FullBarTrace[];
  alignmentIndex: number;
  offsetGroups: Record<string, { offsetIndex: number }>;
}

/** fullLayout._alignmentOpts: groupId (position axis group + orientation) -> alignmentgroup -> options */
export type AlignmentOpts = Record<string, Record<string, AlignmentGroup>>;

export function newAlignmentOpts(): AlignmentOpts {
  return Object.create(null);
}

/**
 * constraints.js getAxisGroup for one subplot without matching axes: the axis
 * id. (String() reproduces Plotly's `undefined + 'v'` keys for traces that
 * never got an orientation.)
 */
function axisGroup(axId: unknown): string {
  return String(axId);
}

/**
 * scatter/grouping_defaults.js: coerce alignmentgroup and offsetgroup and
 * register the trace in fullLayout._alignmentOpts. In barmode 'group', traces
 * without an offsetgroup get their own slot (offset index 0 here, the slot
 * comes from their order in setPositions); in other modes they share ''.
 */
export function handleGroupingDefaults(traceIn: Obj, traceOut: FullBarTrace, alignmentOpts: AlignmentOpts, barmode: string | undefined): void {
  const orientation = traceOut.orientation;
  const posAxId = orientation === 'v' ? traceOut.xaxis : orientation === 'h' ? traceOut.yaxis : undefined;
  // `undefined + undefined` is NaN in Plotly: same junk key for every orientation-less trace
  const groupId = orientation === undefined ? 'NaN' : axisGroup(posAxId) + orientation;

  const alignmentgroup = coerceString(traceIn.alignmentgroup, '');
  traceOut.alignmentgroup = alignmentgroup;
  let alignmentGroups = alignmentOpts[groupId];
  if (!alignmentGroups) alignmentGroups = alignmentOpts[groupId] = Object.create(null);
  let ag = alignmentGroups[alignmentgroup];
  if (ag) ag.traces.push(traceOut);
  else {
    ag = alignmentGroups[alignmentgroup] = {
      traces: [traceOut],
      alignmentIndex: Object.keys(alignmentGroups).length,
      offsetGroups: Object.create(null),
    };
  }

  const offsetgroup = coerceString(traceIn.offsetgroup, '') || '';
  traceOut.offsetgroup = offsetgroup;
  const offsetGroups = ag.offsetGroups;
  let og = offsetGroups[offsetgroup];
  traceOut._offsetIndex = 0;
  if (barmode !== 'group' || offsetgroup) {
    if (!og) og = offsetGroups[offsetgroup] = { offsetIndex: Object.keys(offsetGroups).length };
    traceOut._offsetIndex = og.offsetIndex;
  }
}

/**
 * bar/defaults.js crossTraceDefaults: marker.cornerradius (default
 * layout.barcornerradius) and grouping for every bar trace in fullData order.
 * Plotly only runs this when at least one bar trace is visible: true.
 */
export function barCrossTraceDefaults(fullData: readonly FullBarTrace[], fullLayout: FullBarLayout | null, alignmentOpts: AlignmentOpts): void {
  for (const t of fullData) {
    if (t.type !== 'bar') continue;
    const traceIn = t._input;
    if (t.marker && t.visible) {
      const r = validateCornerradius(nested(traceIn, 'marker.cornerradius') ?? fullLayout?.barcornerradius);
      if (r !== undefined) t.marker.cornerradius = r;
      if (r) t._unsupported.push('marker.cornerradius');
    }
    handleGroupingDefaults(traceIn, t, alignmentOpts, fullLayout?.barmode);
  }
}

// --------------------------------------------------------------------------
// calc (bar/calc.js, set_convert.js makeCalcdata)
// --------------------------------------------------------------------------

/** The axis surface bar and histogram code reads; FullAxis (defaults.ts) satisfies it. */
export interface BarAxis {
  _id: string;
  type: AxisType;
  /** linearized range (log10 on log axes, ms on dates) */
  range: [number, number];
  _length: number;
  /** category axes: ax._categories */
  _categories?: unknown[];
  d2c(v: unknown): number;
  c2d(v: number): unknown;
  c2l(v: unknown): number;
  l2c(v: number): number;
  r2l(v: unknown): number;
  l2r(v: number): unknown;
  c2p(v: number, clip?: boolean): number;
  p2c?(px: number): number;
}

export interface BarCalcT {
  /** bar width: one value, or one per bar when `width` is an array */
  barwidth: number | Float64Array;
  /** offset of the bar's start from its position */
  poffset: number | Float64Array;
  bargroupwidth: number;
  bardelta: number;
  offsetindex: number;
  /** collectExtents: hover extents of every bar group at a position */
  extents?: BarExtents;
  cornerradiusvalue?: number;
  cornerradiusform?: 'px' | '%';
}

/** collectExtents' map: rounded position -> [min p0, max p1] across the traces at that position. */
export interface BarExtents {
  round(p: number): string;
  get(key: string): [number, number] | undefined;
}

export interface FindExtremesResult {
  min: Extreme[];
  max: Extreme[];
}

/** One bar trace's calcdata, as columns. */
export interface BarCalcTrace {
  trace: FullBarTrace;
  /** number of calcdata items (bars) */
  length: number;
  /** position (calcdata units); NaN = BADNUM */
  p: Float64Array;
  /** size; NaN = BADNUM (after setPositions: normalized when barnorm is set) */
  s: Float64Array;
  /** size as calc made it (crossTraceCalc restarts from it) */
  sRaw: Float64Array;
  /** base: the bar's start on the size axis (stacked bars: the running total below) */
  b: Float64Array;
  hasB: Uint8Array;
  /** setPositions output */
  w: Float64Array;
  /** cd[i][pLetter]: the bar's centre on the position axis */
  pos: Float64Array;
  /** cd[i][sLetter]: the bar's end on the size axis (NaN where Plotly leaves it unset) */
  top: Float64Array;
  p0: Float64Array;
  p1: Float64Array;
  s0: Float64Array;
  s1: Float64Array;
  /** stack/relative: the bar at the outer end of its stack */
  outmost: Uint8Array;
  t: BarCalcT;
  /** cd[0].width1: a histogram collapsed to one bin carries its bin width */
  width1?: number;
  /** fullTrace._extremes, by axis letter */
  extremes: { x?: FindExtremesResult; y?: FindExtremesResult };
  /** histogram.ts extras */
  hist?: unknown;
  /**
   * sizes came straight from a typed array on a linear / log axis (Plotly
   * keeps those arrays as they are): a NaN size there is a number, not
   * BADNUM, so it still goes into the stacks, poisoning the running total
   */
  sNaNIsValue?: boolean;
}

export function newBarCalc(trace: FullBarTrace, n: number): BarCalcTrace {
  const f = () => new Float64Array(n);
  const nan = () => new Float64Array(n).fill(NaN);
  return {
    trace,
    length: n,
    p: nan(),
    s: nan(),
    sRaw: nan(),
    b: f(),
    hasB: new Uint8Array(n),
    w: nan(),
    pos: nan(),
    top: nan(),
    p0: nan(),
    p1: nan(),
    s0: nan(),
    s1: nan(),
    outmost: new Uint8Array(n),
    t: { barwidth: NaN, poffset: NaN, bargroupwidth: NaN, bardelta: NaN, offsetindex: 0 },
    extremes: {},
  };
}

/**
 * set_convert.js ax.makeCalcdata: a coordinate column in calcdata units.
 * Typed arrays on linear/log axes are used as they are (Plotly skips the
 * cleaning too, so Infinity survives); everything else goes through d2c,
 * which on a category axis appends unseen categories, in this order. Array-
 * less coordinates come from x0/dx (y0/dy), sized by the other column.
 * `msUTC`: numeric values on a date axis are ms as given (bar sizes with a
 * base).
 */
export function makeCalcdata(ax: BarAxis, trace: Pick<FullBarTrace, '_length' | 'x' | 'y' | 'x0' | 'dx' | 'y0' | 'dy'>, letter: Letter, msUTC = false): Float64Array {
  const arrayIn = trace[letter];
  if (arrayIn) {
    const len = trace._length || minRowLength(arrayIn);
    if (isTypedArray(arrayIn) && (ax.type === 'linear' || ax.type === 'log')) {
      if (arrayIn instanceof Float64Array) return len === arrayIn.length ? arrayIn : arrayIn.subarray(0, len);
      return Float64Array.from({ length: Math.min(len, arrayIn.length) }, (_, i) => arrayIn[i]);
    }
    const out = new Float64Array(len);
    const utc = msUTC && ax.type === 'date';
    if (ax.type === 'date' && !utc) {
      let lo: number | undefined;
      let hi: number | undefined;
      if (isTypedArray(arrayIn)) {
        lo = Infinity;
        hi = -Infinity;
        for (let i = 0; i < len; i++) {
          const v = arrayIn[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const toMs = numericDateConverter(ax, lo, hi);
      for (let i = 0; i < len; i++) {
        const v = (arrayIn as ArrayLike<unknown>)[i];
        out[i] = typeof v === 'number' ? toMs(v) : ax.d2c(v);
      }
      return out;
    }
    for (let i = 0; i < len; i++) {
      const v = (arrayIn as ArrayLike<unknown>)[i];
      out[i] = utc && isNumeric(v) ? +(v as number) : ax.d2c(v);
    }
    return out;
  }
  const v0Key = (letter + '0') as 'x0' | 'y0';
  const v0 = v0Key in trace && trace[v0Key] !== undefined ? ax.d2c(trace[v0Key]) : 0;
  const dKey = ('d' + letter) as 'dx' | 'dy';
  const dv = trace[dKey] ? Number(trace[dKey]) : 1;
  const other = trace[letter === 'x' ? 'y' : 'x'];
  const len = trace._length || (other ? other.length : 0);
  const out = new Float64Array(len);
  for (let i = 0; i < len; i++) out[i] = v0 + i * dv;
  return out;
}

const TZ_BUCKET = 15 * 60000;
const TZ_TABLE_MAX = 1 << 22;

/**
 * dates.ts dateTime2ms (the date axis d2c) for numbers, without its per-value
 * string match and Date round trip: 2- and 4-digit integers are years and go
 * through `ax.d2c`; other finite numbers are epoch ms read in the local
 * timezone, whose shift is looked up per 15-minute bucket (computed with the
 * same Date conversion at both ends of the bucket; buckets spanning an offset
 * change fall back to the exact per-value conversion). Same results as d2c.
 * `lo`/`hi` (the data's min and max, when known) let the bucket shifts live in
 * a flat table instead of a Map.
 */
export function numericDateConverter(ax: Pick<BarAxis, 'd2c'>, lo?: number, hi?: number): (v: number) => number {
  const shiftAt = (t: number) => libDateTime2ms(new Date(t)) - t;
  const bucketShift = (key: number) => {
    const t0 = key * TZ_BUCKET;
    const a = shiftAt(t0);
    return a === shiftAt(t0 + TZ_BUCKET - 1) ? a : NaN;
  };
  let lookup: (key: number) => number;
  const k0 = lo !== undefined && lo - lo === 0 ? Math.floor(Math.round(lo - 1) / TZ_BUCKET) : NaN;
  const k1 = hi !== undefined && hi - hi === 0 ? Math.floor(Math.round(hi + 1) / TZ_BUCKET) : NaN;
  if (k1 - k0 >= 0 && k1 - k0 < TZ_TABLE_MAX) {
    const table = new Float64Array(k1 - k0 + 1);
    const known = new Uint8Array(k1 - k0 + 1);
    lookup = (key) => {
      const j = key - k0;
      if (j < 0 || j > k1 - k0) return bucketShift(key);
      if (!known[j]) {
        table[j] = bucketShift(key);
        known[j] = 1;
      }
      return table[j];
    };
  } else {
    const shifts = new Map<number, number>();
    let lastKey = NaN;
    let lastShift = NaN;
    lookup = (key) => {
      if (key === lastKey) return lastShift;
      let sh = shifts.get(key);
      if (sh === undefined) {
        sh = bucketShift(key);
        if (shifts.size > 1 << 20) shifts.clear();
        shifts.set(key, sh);
      }
      lastKey = key;
      return (lastShift = sh);
    };
  }
  return (v: number): number => {
    if (v - v !== 0) return NaN;
    if (v < 10000 && v > -10000 && Number.isInteger(v) && ((v >= 10 && v <= 99) || v >= 1000 || v <= -1000)) return ax.d2c(v);
    // keep track of tenths of ms, that `new Date` will drop. mod(x, 1) as
    // x - floor(x): exact for x >= 0 (Sterbenz), and one rounding of the same
    // value as (x % 1) + 1 for negative x
    const x = v + 0.05;
    const frac = x - Math.floor(x);
    const msecTenths = Math.floor(frac * 10);
    const msRounded = Math.round(v - msecTenths / 10);
    const shift = lookup(Math.floor(msRounded / TZ_BUCKET));
    let ms: number;
    if (shift === shift) {
      ms = msRounded + shift;
      if (!(ms >= MIN_MS && ms <= MAX_MS)) return NaN;
    } else ms = libDateTime2ms(new Date(msRounded));
    return ms + msecTenths / 10;
  };
}

/**
 * bar/calc.js: positions and sizes. On a category position axis this appends
 * the trace's categories to the axis list (call traces in fullData order, as
 * Plotly's calc does).
 */
export function barCalc(trace: FullBarTrace, xa: BarAxis, ya: BarAxis): BarCalcTrace {
  const isH = trace.orientation === 'h';
  const msUTC = !!(trace.base || trace.base === 0);
  let size: Float64Array;
  let pos: Float64Array;
  if (isH) {
    size = makeCalcdata(xa, trace, 'x', msUTC);
    pos = makeCalcdata(ya, trace, 'y');
  } else {
    size = makeCalcdata(ya, trace, 'y', msUTC);
    pos = makeCalcdata(xa, trace, 'x');
  }
  const n = Math.min(pos.length, size.length);
  const cd = newBarCalc(trace, n);
  const sa = isH ? xa : ya;
  cd.sNaNIsValue = isTypedArray(trace[isH ? 'x' : 'y']) && (sa.type === 'linear' || sa.type === 'log');
  cd.p.set(pos.subarray(0, n));
  cd.s.set(size.subarray(0, n));
  cd.sRaw.set(size.subarray(0, n));
  return cd;
}

// arrays_to_calcdata.js: per-bar values are read from the trace arrays by index
// instead of being copied (cd[i].i === i).

/** Lib.mergeArray presence: `key in cd[i]` */
function arrayEntry(v: unknown, i: number): { has: boolean; value: unknown } {
  if (isArrayOrTypedArray(v) && i < v.length) return { has: true, value: v[i] };
  return { has: false, value: undefined };
}

/** cd[i].mlw: Lib.mergeArrayCastPositive of marker.line.width */
function mlw(trace: FullBarTrace, i: number): number | undefined {
  const lw = trace.marker.line.width;
  if (isArrayOrTypedArray(lw) && i < lw.length) {
    const w = +(lw[i] as number);
    return !isFinite(w) ? 0 : w > 0 ? w : 0;
  }
  return undefined;
}

/** bar/helpers.js getLineWidth */
export function barLineWidth(trace: FullBarTrace, i: number): number {
  const d = mlw(trace, i);
  if (d !== undefined && d > 0) return d;
  const w = trace.marker.line.width;
  return !isArrayOrTypedArray(w) ? (w as number) : 0;
}

// --------------------------------------------------------------------------
// sieve.js / lib/search.js distinctVals
// --------------------------------------------------------------------------

/**
 * Lib.distinctVals: sorted distinct values, lumping values closer than
 * (max - min) / (count - 1) / 10000 to the last kept one, and the smallest
 * difference between kept values ((max - min) || 1 when there is none).
 * NaN (BADNUM) is ignored, as Plotly's sort puts undefined last.
 */
export function distinctVals(valsIn: ArrayLike<number>): { vals: number[]; minDiff: number } {
  const vals = Float64Array.from(valsIn as ArrayLike<number>).sort();
  return distinctSorted(vals);
}

/** distinctVals' walk over values already sorted ascending (NaN last). */
export function distinctSorted(vals: ArrayLike<number>): { vals: number[]; minDiff: number } {
  let last = vals.length - 1;
  while (last > -1 && Number.isNaN(vals[last])) last--;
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

/**
 * sieve.js: running totals per (position bin, offset group, sign). Plotly
 * keys a plain object with '^' / 'v' + label + 'g' + group strings; numeric
 * Map keys give the same equalities (-0 and 0, NaN and NaN collide alike).
 */
class Sieve {
  readonly traces: BarCalcTrace[];
  readonly sepNegVal: boolean;
  readonly overlapNoMerge: boolean;
  /** valid positions of every bar, in trace order */
  readonly positions: number[];
  distinctPositions: number[] = [];
  minDiff = 1;
  binWidth = 1;
  private bins = new Map<number, Map<number, number>>();

  constructor(traces: BarCalcTrace[], opts: { posAxis: BarAxis; sepNegVal: boolean; overlapNoMerge: boolean; positionsOnly?: boolean }) {
    this.traces = traces;
    this.sepNegVal = opts.sepNegVal;
    this.overlapNoMerge = opts.overlapNoMerge;
    // for single-bin histograms - see histogram/calc
    let width1 = Infinity;
    const positions: number[] = [];
    for (const cd of traces) {
      const p = cd.p;
      for (let j = 0; j < cd.length; j++) {
        const v = p[j];
        if (!Number.isNaN(v)) positions.push(v);
      }
      if (cd.length && cd.width1) width1 = Math.min(cd.width1, width1);
    }
    this.positions = positions;
    // the in-trace sieve of unhideBarsWithinTrace never reads minDiff
    if (opts.positionsOnly) return;
    const dv = distinctVals(positions);
    this.distinctPositions = dv.vals;
    if (dv.vals.length === 1 && width1 !== Infinity) this.minDiff = width1;
    else this.minDiff = Math.min(dv.minDiff, width1);
    const type = opts.posAxis.type as string;
    if (type === 'category' || type === 'multicategory') this.minDiff = 1;
    this.binWidth = this.minDiff;
  }

  private bucket(group: number, value: number): Map<number, number> {
    const key = group * 2 + (value < 0 && this.sepNegVal ? 1 : 0);
    let m = this.bins.get(key);
    if (!m) this.bins.set(key, (m = new Map()));
    return m;
  }

  private label(position: number): number {
    return this.overlapNoMerge ? position : Math.round(position / this.binWidth);
  }

  /** add `value` at (position, group); returns the previous total */
  put(position: number, group: number, value: number): number {
    const m = this.bucket(group, value);
    const label = this.label(position);
    const oldValue = m.get(label) || 0;
    m.set(label, oldValue + value);
    return oldValue;
  }

  /** current total at (position, group, sign of value) */
  get(position: number, group: number, value: number): number {
    const m = this.bucket(group, value);
    return m.get(this.label(position)) || 0;
  }
}

// --------------------------------------------------------------------------
// autorange helpers (plots/cartesian/autorange.js findExtremes, concatExtremes)
// --------------------------------------------------------------------------

export interface FindExtremesOptions {
  /** add 5% of the axis length beyond the data (extrapad) */
  padded?: boolean;
  /** include zero tightly, linear axes only */
  tozero?: boolean;
  /** pixel padding (scalars only) */
  ppad?: number;
  ppadplus?: number;
  ppadminus?: number;
  vpad?: number;
  vpadplus?: number;
  vpadminus?: number;
}

function collapseArray(array: Extreme[], newVal: number, newPad: number, tozero: boolean, extrapad: boolean, isMin: boolean): void {
  const atLeastAsExtreme = isMin ? (a: number, b: number) => a <= b : (a: number, b: number) => a >= b;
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

/** autorange.js collapseMinArray / collapseMaxArray */
export function collapseExtreme(array: Extreme[], e: { val: number; pad: number; extrapad: boolean }, isMin: boolean): void {
  collapseArray(array, e.val, e.pad, false, e.extrapad, isMin);
}

const goodNumber = (v: number) => isNumeric(v) && Math.abs(v) < FP_SAFE;

/**
 * autorange.js findExtremes for scalar pads: the candidate min/max extremes of
 * `data` (calcdata values) in linearized units. Scan with `start`/`end`; data
 * may hold NaN (skipped).
 */
export function findExtremes(ax: Pick<BarAxis, 'type' | 'c2l'> & { _m?: number }, data: ArrayLike<number>, opts: FindExtremesOptions = {}): FindExtremesResult {
  const isLog = ax.type === 'log';
  let vmin = Infinity;
  let vmax = -Infinity;
  const len = data.length;
  if (isLog) {
    for (let i = 0; i < len; i++) {
      const v = data[i];
      // data is not linearized yet so we still have to filter out negative logs
      if (v < vmin && v > 0) vmin = v;
      if (v > vmax && v < FP_SAFE) vmax = v;
    }
  } else {
    for (let i = 0; i < len; i++) {
      const v = data[i];
      if (v < vmin && v > -FP_SAFE) vmin = v;
      if (v > vmax && v < FP_SAFE) vmax = v;
    }
  }
  return findExtremesMinMax(ax, vmin, vmax, opts);
}

/** findExtremes after its scan: `vmin`/`vmax` as the scan found them (±Infinity when empty). */
export function findExtremesMinMax(ax: Pick<BarAxis, 'type' | 'c2l'> & { _m?: number }, vmin: number, vmax: number, opts: FindExtremesOptions = {}): FindExtremesResult {
  const minArray: Extreme[] = [];
  const maxArray: Extreme[] = [];
  const extrapad = opts.padded || false;
  const tozero = !!opts.tozero && (ax.type === 'linear' || (ax.type as string) === '-');
  const isLog = ax.type === 'log';
  const m = ax._m === undefined ? 1 : ax._m;
  const pad = (v: number | undefined) => Math.max(Number(v || 0), 0);
  const ppadplus = pad((m > 0 ? opts.ppadplus : opts.ppadminus) || opts.ppad || 0);
  const ppadminus = pad((m > 0 ? opts.ppadminus : opts.ppadplus) || opts.ppad || 0);
  const vpadplus = pad(opts.vpadplus || opts.vpad);
  const vpadminus = pad(opts.vpadminus || opts.vpad);
  const data = [vmin, vmax];
  for (let i = 0; i < 2; i++) {
    const di = data[i];
    if (!isNumeric(di)) continue;
    let lo = di - vpadminus;
    const hi = di + vpadplus;
    if (isLog && lo < hi / 10) lo = hi / 10;
    let dmin = ax.c2l(lo);
    let dmax = ax.c2l(hi);
    if (tozero) {
      dmin = Math.min(0, dmin);
      dmax = Math.max(0, dmax);
    }
    if (goodNumber(dmin)) collapseArray(minArray, dmin, ppadminus, tozero, extrapad, true);
    if (goodNumber(dmax)) collapseArray(maxArray, dmax, ppadplus, tozero, extrapad, false);
  }
  return { min: minArray, max: maxArray };
}

/** autorange.js concatExtremes over traces (no annotations/shapes/matching). */
export function concatExtremes(list: readonly (FindExtremesResult | undefined)[]): FindExtremesResult {
  const min: Extreme[] = [];
  const max: Extreme[] = [];
  for (const e of list) {
    if (!e) continue;
    for (const d of e.min) collapseExtreme(min, d, true);
    for (const d of e.max) collapseExtreme(max, d, false);
  }
  return { min, max };
}

/** axes.js minDtick: forced tick spacing for position axes with grouped bars (consumed by prepTicks). */
export interface MinDtickState {
  _minDtick?: number;
  /** linearized; prepTicks sets tick0 = ax.l2r(_forceTick0) */
  _forceTick0?: number;
}

export function minDtick(state: MinDtickState, axType: string, newDiff: number, newFirst: number, allow: boolean): void {
  if (['log', 'category', 'multicategory'].indexOf(axType) !== -1 || !allow) {
    state._minDtick = 0;
  } else if (state._minDtick === undefined) {
    state._minDtick = newDiff;
    state._forceTick0 = newFirst;
  } else if (state._minDtick) {
    const f0 = state._forceTick0 as number;
    if ((state._minDtick / newDiff + 1e-6) % 1 < 2e-6 && ((((newFirst - f0) / newDiff) % 1) + 1.000001) % 1 < 2e-6) {
      state._minDtick = newDiff;
      state._forceTick0 = newFirst;
    } else if ((newDiff / state._minDtick + 1e-6) % 1 > 2e-6 || ((((newFirst - f0) / state._minDtick) % 1) + 1.000001) % 1 > 2e-6) {
      state._minDtick = 0;
    }
  }
}

// --------------------------------------------------------------------------
// cross_trace_calc.js
// --------------------------------------------------------------------------

export interface CrossTraceOptions {
  mode: BarMode;
  norm?: BarNorm;
  gap: number;
  groupgap: number;
}

/** Per position axis id: the minDtick state the grouping left behind. */
export type CrossTraceResult = Record<string, MinDtickState>;

/**
 * cross_trace_calc.js crossTraceCalc for one subplot: stacking, grouping and
 * normalisation of every visible: true bar-like trace (bars and histograms),
 * vertical and horizontal separately. Mutates the calc traces (b, s, w, pos,
 * top, p0..s1, outmost, t, extremes). Histogram ph0/ph1 must be resolved
 * before (histogram.ts does it). Run it on fresh calc output or again on the
 * same: sizes restart from calc's values. `result` seeds the position axes'
 * minDtick state: Plotly's scatter and heatmap calc set `ax._minDtick = 0`
 * before bars group (pass `{ x: { _minDtick: 0 } }` when such traces share
 * the axis); it is returned, updated.
 */
export function barCrossTraceCalc(
  calcTraces: readonly BarCalcTrace[],
  xa: BarAxis,
  ya: BarAxis,
  layout: FullBarLayout,
  alignmentOpts: AlignmentOpts,
  result: CrossTraceResult = {},
): CrossTraceResult {
  const vert: BarCalcTrace[] = [];
  const horz: BarCalcTrace[] = [];
  for (const cd of calcTraces) {
    if (cd.trace.visible !== true) continue;
    if (cd.trace.orientation === 'h') horz.push(cd);
    else vert.push(cd);
  }
  const opts: CrossTraceOptions = { mode: layout.barmode, norm: layout.barnorm, gap: layout.bargap, groupgap: layout.bargroupgap };
  setGroupPositions(xa, ya, vert, opts, alignmentOpts, result);
  setGroupPositions(ya, xa, horz, opts, alignmentOpts, result);
  return result;
}

const letterOf = (ax: Pick<BarAxis, '_id'>) => ax._id.charAt(0) as Letter;

export function setGroupPositions(
  pa: BarAxis,
  sa: BarAxis,
  calcTraces: BarCalcTrace[],
  opts: CrossTraceOptions,
  alignmentOpts: AlignmentOpts,
  result: CrossTraceResult = {},
): void {
  if (!calcTraces.length) return;
  const state = (result[pa._id] = result[pa._id] || {});
  initBase(sa, calcTraces);
  let included: BarCalcTrace[];
  let excluded: BarCalcTrace[];
  switch (opts.mode) {
    case 'overlay':
      overlayMode(pa, sa, calcTraces, opts, alignmentOpts, state);
      break;
    case 'group':
      // exclude from the group those traces for which the user set an offset
      included = calcTraces.filter((cd) => cd.trace.offset === undefined);
      excluded = calcTraces.filter((cd) => cd.trace.offset !== undefined);
      if (included.length) groupMode(pa, sa, included, opts, alignmentOpts, state);
      if (excluded.length) overlayMode(pa, sa, excluded, opts, alignmentOpts, state);
      break;
    case 'stack':
    case 'relative':
      // exclude from the stack those traces for which the user set a base
      included = calcTraces.filter((cd) => cd.trace.base === undefined);
      excluded = calcTraces.filter((cd) => cd.trace.base !== undefined);
      standardizeCornerradius(included);
      if (included.length) stackOrRelativeMode(pa, sa, included, opts, alignmentOpts, state);
      if (excluded.length) overlayMode(pa, sa, excluded, opts, alignmentOpts, state);
      break;
  }
  setCornerradius(calcTraces);
  collectExtents(calcTraces, pa);
}

function parseCornerradius(cr: number | string): { value: number; form: 'px' | '%' } {
  return isNumeric(cr) ? { value: +cr, form: 'px' } : { value: +String(cr).slice(0, -1), form: '%' };
}

function setCornerradius(calcTraces: BarCalcTrace[]): void {
  for (const cd of calcTraces) {
    if (cd.t.cornerradiusvalue !== undefined) continue;
    const cr = cd.trace.marker ? cd.trace.marker.cornerradius : undefined;
    if (cr !== undefined) {
      const { value, form } = parseCornerradius(cr);
      cd.t.cornerradiusvalue = value;
      cd.t.cornerradiusform = form;
    }
  }
}

function standardizeCornerradius(calcTraces: BarCalcTrace[]): void {
  if (calcTraces.length < 2) return;
  let cr: number | string | undefined;
  for (const cd of calcTraces) {
    cr = cd.trace.marker ? cd.trace.marker.cornerradius : undefined;
    if (cr !== undefined) break;
  }
  if (cr !== undefined) {
    const { value, form } = parseCornerradius(cr);
    for (const cd of calcTraces) {
      cd.t.cornerradiusvalue = value;
      cd.t.cornerradiusform = form;
    }
  }
}

function initBase(sa: BarAxis, calcTraces: BarCalcTrace[]): void {
  // 'base' on categorical axes makes no sense
  const isCat = (sa.type as string) === 'category' || (sa.type as string) === 'multicategory';
  const d2c = (v: unknown): unknown => (isCat ? null : sa.d2c(v));
  for (const cd of calcTraces) {
    // restart from calc's sizes and a clean slate
    cd.s.set(cd.sRaw);
    cd.hasB.fill(0);
    cd.outmost.fill(0);
    cd.top.fill(NaN);
    cd.t = { barwidth: NaN, poffset: NaN, bargroupwidth: NaN, bardelta: NaN, offsetindex: 0 };
    const base = cd.trace.base;
    const n = cd.length;
    if (isArrayOrTypedArray(base)) {
      const m = Math.min(base.length, n);
      let j = 0;
      for (; j < m; j++) {
        const b = d2c(base[j]);
        if (isNumeric(b)) {
          cd.b[j] = +(b as number);
          cd.hasB[j] = 1;
        } else cd.b[j] = 0;
      }
      for (; j < n; j++) cd.b[j] = 0;
    } else {
      const b0 = d2c(base);
      const hasBase = isNumeric(b0);
      const b = hasBase ? +(b0 as number) : 0;
      cd.b.fill(b);
      if (hasBase) cd.hasB.fill(1);
    }
  }
}

function overlayMode(pa: BarAxis, sa: BarAxis, calcTraces: BarCalcTrace[], opts: CrossTraceOptions, ao: AlignmentOpts, state: MinDtickState): void {
  for (const cd of calcTraces) {
    const sieve = new Sieve([cd], { posAxis: pa, sepNegVal: false, overlapNoMerge: !opts.norm });
    setOffsetAndWidth(pa, sieve, opts, ao, state);
    // (overlay also handles barnorm: traces that can't be grouped or stacked come here)
    if (opts.norm) {
      sieveBars(sieve);
      normalizeBars(sa, sieve, opts);
    } else setBaseAndTop(sa, sieve);
  }
}

function groupMode(pa: BarAxis, sa: BarAxis, calcTraces: BarCalcTrace[], opts: CrossTraceOptions, ao: AlignmentOpts, state: MinDtickState): void {
  const sieve = new Sieve(calcTraces, { posAxis: pa, sepNegVal: false, overlapNoMerge: !opts.norm });
  setOffsetAndWidth(pa, sieve, opts, ao, state);
  // relative-stack bars within the same trace that would otherwise be hidden
  unhideBarsWithinTrace(sieve, pa);
  if (opts.norm) {
    sieveBars(sieve);
    normalizeBars(sa, sieve, opts);
  } else setBaseAndTop(sa, sieve);
}

function stackOrRelativeMode(pa: BarAxis, sa: BarAxis, calcTraces: BarCalcTrace[], opts: CrossTraceOptions, ao: AlignmentOpts, state: MinDtickState): void {
  const sieve = new Sieve(calcTraces, {
    posAxis: pa,
    sepNegVal: opts.mode === 'relative',
    overlapNoMerge: !(opts.norm || opts.mode === 'stack' || opts.mode === 'relative'),
  });
  setOffsetAndWidth(pa, sieve, opts, ao, state);
  stackBars(sa, sieve, opts);
  // flag the outmost bar (for text display purposes), before normalizeBars
  for (const cd of calcTraces) {
    const offsetIndex = cd.t.offsetindex;
    for (let j = 0; j < cd.length; j++) {
      if (badSize(cd, j)) continue;
      if (cd.b[j] + cd.s[j] === sieve.get(cd.p[j], offsetIndex, cd.s[j])) cd.outmost[j] = 1;
    }
  }
  if (opts.norm) normalizeBars(sa, sieve, opts);
}

function setOffsetAndWidth(pa: BarAxis, sieve: Sieve, opts: CrossTraceOptions, ao: AlignmentOpts, state: MinDtickState): void {
  const positions = sieve.positions;
  const distinctPositions = sieve.distinctPositions;
  const minDiff = sieve.minDiff;
  const calcTraces = sieve.traces;
  const nTraces = calcTraces.length;
  // if there aren't any overlapping positions, let them have full width even if mode is group
  const overlap = positions.length !== distinctPositions.length;
  const barGroupWidth = minDiff * (1 - opts.gap);
  const groupId = axisGroup(pa._id) + calcTraces[0].trace.orientation;
  const alignmentGroups = ao[groupId] || {};

  for (let i = 0; i < nTraces; i++) {
    const cd = calcTraces[i];
    const trace = cd.trace;
    const ag = alignmentGroups[trace.alignmentgroup as string];
    const nOffsetGroups = ag ? Object.keys(ag.offsetGroups).length : 0;
    let barWidthPlusGap: number;
    if (nOffsetGroups) barWidthPlusGap = barGroupWidth / nOffsetGroups;
    else barWidthPlusGap = overlap ? barGroupWidth / nTraces : barGroupWidth;
    const barWidth = barWidthPlusGap * (1 - (opts.groupgap || 0));
    const offsetIndex = trace._offsetIndex || 0;
    let offsetFromCenter: number;
    if (nOffsetGroups) offsetFromCenter = ((2 * offsetIndex + 1 - nOffsetGroups) * barWidthPlusGap - barWidth) / 2;
    else offsetFromCenter = overlap ? ((2 * i + 1 - nTraces) * barWidthPlusGap - barWidth) / 2 : -barWidth / 2;
    const t = cd.t;
    t.barwidth = barWidth;
    t.offsetindex = offsetIndex;
    t.poffset = offsetFromCenter;
    t.bargroupwidth = barGroupWidth;
    t.bardelta = minDiff;
  }
  // stack bars that only differ by rounding
  sieve.binWidth = (calcTraces[0].t.barwidth as number) / 100;
  applyAttributes(sieve);
  setBarCenterAndWidth(sieve);
  updatePositionAxis(pa, sieve, overlap, state);
}

/** offset/width array items: numbers (numeric strings too), anything else takes the computed value */
function perBar(attr: ArrayLike<unknown>, n: number, dflt: (j: number) => number): Float64Array {
  const out = new Float64Array(n);
  const m = Math.min(attr.length, n);
  for (let j = 0; j < n; j++) {
    const v = j < m ? attr[j] : undefined;
    out[j] = isNumeric(v) ? +(v as number) : dflt(j);
  }
  return out;
}

function applyAttributes(sieve: Sieve): void {
  for (const cd of sieve.traces) {
    const trace = cd.trace;
    const t = cd.t;
    const offset = trace.offset;
    const initialPoffset = t.poffset as number;
    const n = cd.length;
    if (isArrayOrTypedArray(offset)) t.poffset = perBar(offset, n, () => initialPoffset);
    else if (offset !== undefined) t.poffset = offset as number;

    const width = trace.width;
    const initialBarwidth = t.barwidth as number;
    if (isArrayOrTypedArray(width)) {
      const newBarwidth = perBar(width, n, () => initialBarwidth);
      t.barwidth = newBarwidth;
      // if user didn't set offset, then correct t.poffset to ensure bars remain centered
      if (offset === undefined) {
        const p = new Float64Array(n);
        for (let j = 0; j < n; j++) p[j] = initialPoffset + (initialBarwidth - newBarwidth[j]) / 2;
        t.poffset = p;
      }
    } else if (width !== undefined) {
      t.barwidth = width as number;
      if (offset === undefined) t.poffset = initialPoffset + (initialBarwidth - (width as number)) / 2;
    }
  }
}

const at = (v: number | Float64Array, j: number) => (typeof v === 'number' ? v : v[j]);

function setBarCenterAndWidth(sieve: Sieve): void {
  for (const cd of sieve.traces) {
    const { poffset, barwidth } = cd.t;
    for (let j = 0; j < cd.length; j++) {
      const width = (cd.w[j] = at(barwidth, j));
      // cd[i][pLetter]: the bar centre (BADNUM positions stay NaN)
      cd.pos[j] = cd.p[j] + (at(poffset, j) + width / 2);
    }
  }
}

function updatePositionAxis(pa: BarAxis, sieve: Sieve, allowMinDtick: boolean, state: MinDtickState): void {
  const minDiff = sieve.minDiff;
  const vpad = minDiff / 2;
  minDtick(state, pa.type, sieve.minDiff, sieve.distinctPositions[0], allowMinDtick);
  for (const cd of sieve.traces) {
    const trace = cd.trace;
    let vmin = Infinity;
    let vmax = -Infinity;
    const scan = (v: number) => {
      if (pa.type === 'log') {
        if (v < vmin && v > 0) vmin = v;
      } else if (v < vmin && v > -FP_SAFE) vmin = v;
      if (v > vmax && v < FP_SAFE) vmax = v;
    };
    for (let j = 0; j < cd.length; j++) {
      scan(cd.p[j] - vpad);
      scan(cd.p[j] + vpad);
    }
    if (trace.width || trace.offset) {
      const { poffset, barwidth } = cd.t;
      for (let j = 0; j < cd.length; j++) {
        const l = cd.p[j] + at(poffset, j);
        scan(l);
        scan(l + at(barwidth, j));
      }
    }
    cd.extremes[letterOf(pa)] = findExtremesMinMax(pa, vmin, vmax, { padded: false });
  }
}

/** Running min/max scan of findExtremes (non-log and log rules). */
function scanner(ax: Pick<BarAxis, 'type'>) {
  const isLog = ax.type === 'log';
  const s = {
    vmin: Infinity,
    vmax: -Infinity,
    add(v: number) {
      if (isLog) {
        if (v < s.vmin && v > 0) s.vmin = v;
      } else if (v < s.vmin && v > -FP_SAFE) s.vmin = v;
      if (v > s.vmax && v < FP_SAFE) s.vmax = v;
    },
  };
  return s;
}

/** store bar bases and tops; the size axis includes zero along with the bases and tops */
function setBaseAndTop(sa: BarAxis, sieve: Sieve): void {
  for (const cd of sieve.traces) {
    const sc = scanner(sa);
    let tozero = false;
    for (let j = 0; j < cd.length; j++) {
      const base = cd.b[j];
      const top = base + cd.s[j];
      cd.top[j] = top;
      sc.add(top);
      if (cd.hasB[j]) sc.add(base);
      if (!cd.hasB[j] || !base) tozero = true;
    }
    cd.extremes[letterOf(sa)] = findExtremesMinMax(sa, sc.vmin, sc.vmax, { tozero, padded: true });
  }
}

/** bar.s === BADNUM (NaN sizes from typed arrays are values) */
const badSize = (cd: BarCalcTrace, j: number) => Number.isNaN(cd.s[j]) && !cd.sNaNIsValue;

function stackBars(sa: BarAxis, sieve: Sieve, opts: CrossTraceOptions): void {
  for (const cd of sieve.traces) {
    const offsetIndex = cd.t.offsetindex;
    const sc = scanner(sa);
    for (let j = 0; j < cd.length; j++) {
      if (badSize(cd, j)) continue;
      // stack current bar and get previous sum
      const value = cd.s[j] + cd.b[j];
      const base = sieve.put(cd.p[j], offsetIndex, value);
      const top = base + value;
      cd.b[j] = base;
      cd.top[j] = top;
      if (!opts.norm) {
        sc.add(top);
        if (cd.hasB[j]) sc.add(base);
      }
    }
    // if barnorm is set, let normalizeBars update the axis range;
    // we don't stack base with 'base', so set tozero:true always
    if (!opts.norm) cd.extremes[letterOf(sa)] = findExtremesMinMax(sa, sc.vmin, sc.vmax, { tozero: true, padded: true });
  }
}

function sieveBars(sieve: Sieve): void {
  for (const cd of sieve.traces) {
    const offsetIndex = cd.t.offsetindex;
    for (let j = 0; j < cd.length; j++) {
      if (!badSize(cd, j)) sieve.put(cd.p[j], offsetIndex, cd.b[j] + cd.s[j]);
    }
  }
}

function unhideBarsWithinTrace(sieve: Sieve, pa: BarAxis): void {
  for (const cd of sieve.traces) {
    if (cd.trace.base !== undefined) continue;
    const offsetIndex = cd.t.offsetindex;
    const inTraceSieve = new Sieve([cd], { posAxis: pa, sepNegVal: true, overlapNoMerge: true, positionsOnly: true });
    for (let j = 0; j < cd.length; j++) {
      if (Number.isNaN(cd.p[j])) continue;
      // multiple bars with the same starting point would hide each other:
      // shift them along the size axis so all bars are visible by default
      const base = inTraceSieve.put(cd.p[j], offsetIndex, cd.b[j] + cd.s[j]);
      if (base) cd.b[j] = base;
    }
  }
}

/** needs sieveBars or stackBars first */
function normalizeBars(sa: BarAxis, sieve: Sieve, opts: CrossTraceOptions): void {
  const sTop = opts.norm === 'fraction' ? 1 : 100;
  const sTiny = sTop / 1e9; // in case of rounding error in sum
  const sMin = sa.l2c(sa.c2l(0));
  const sMax = opts.mode === 'stack' ? sTop : sMin;
  const needsPadding = (v: number) => isNumeric(sa.c2l(v)) && (v < sMin - sTiny || v > sMax + sTiny || !isNumeric(sMin));

  for (const cd of sieve.traces) {
    const offsetIndex = cd.t.offsetindex;
    const sc = scanner(sa);
    let tozero = false;
    let padded = false;
    for (let j = 0; j < cd.length; j++) {
      if (badSize(cd, j)) continue;
      const scale = Math.abs(sTop / sieve.get(cd.p[j], offsetIndex, cd.s[j]));
      cd.b[j] *= scale;
      cd.s[j] *= scale;
      const base = cd.b[j];
      const top = base + cd.s[j];
      cd.top[j] = top;
      sc.add(top);
      padded = padded || needsPadding(top);
      if (cd.hasB[j]) {
        sc.add(base);
        padded = padded || needsPadding(base);
      }
      if (!cd.hasB[j] || !cd.b[j]) tozero = true;
    }
    cd.extremes[letterOf(sa)] = findExtremesMinMax(sa, sc.vmin, sc.vmax, { tozero, padded });
  }
}

/**
 * Positions spanned by the bars at each position (hover labels move inside
 * them), and p0/p1/s0/s1 of every bar. One extents map per trace group.
 */
function collectExtents(calcTraces: BarCalcTrace[], pa: BarAxis): void {
  let pMin = Infinity;
  let pMax = -Infinity;
  for (const cd of calcTraces) {
    for (let j = 0; j < cd.length; j++) {
      const p = cd.p[j];
      if (isNumeric(p)) {
        pMin = Math.min(pMin, p);
        pMax = Math.max(pMax, p);
      }
    }
  }
  // round positions to 1/10K in case position values don't exactly match from trace to trace
  const roundFactor = 10000 / (pMax - pMin);
  const map = new Map<string, [number, number]>();
  const extents: BarExtents = {
    round: (p: number) => String(Math.round(roundFactor * (p - pMin))),
    get: (key: string) => map.get(key),
  };
  void pa;
  for (const cd of calcTraces) {
    cd.t.extents = extents;
    const poffset = cd.t.poffset;
    for (let j = 0; j < cd.length; j++) {
      const p0 = cd.pos[j] - cd.w[j] / 2;
      if (isNumeric(p0)) {
        const p1 = cd.pos[j] + cd.w[j] / 2;
        const key = extents.round(cd.p[j]);
        const e = map.get(key);
        map.set(key, e ? [Math.min(p0, e[0]), Math.max(p1, e[1])] : [p0, p1]);
      }
      cd.p0[j] = cd.p[j] + at(poffset, j);
      cd.p1[j] = cd.p0[j] + cd.w[j];
      cd.s0[j] = cd.b[j];
      cd.s1[j] = cd.s0[j] + cd.s[j];
    }
  }
}

// --------------------------------------------------------------------------
// drawing (bar/plot.js geometry, bar/style.js, drawing singlePointStyle)
// --------------------------------------------------------------------------

/**
 * Color.opacity: the alpha of a CSS colour, 0 for a falsy value; anything
 * Plotly can't parse counts as opaque black. Uses the shared parser, with a
 * fallback for what it can't read without a canvas (hex #rgba / #rrggbbaa,
 * functional notations with a 4th or slash-separated alpha, 'transparent').
 */
export function colorAlpha(c: unknown): number {
  if (!c) return 0;
  if (typeof c !== 'string') return 1;
  const parsed = parseColor(c);
  if (parsed) return parsed[3];
  const s = c.trim().toLowerCase();
  if (s === 'transparent') return 0;
  if (s.charAt(0) === '#') {
    const h = s.slice(1);
    if (h.length === 4) return parseInt(h[3] + h[3], 16) / 255;
    if (h.length === 8) return parseInt(h.slice(6), 16) / 255;
    return 1;
  }
  const m = /^[a-z-]+\((.*)\)$/.exec(s);
  if (!m) return 1;
  const body = m[1];
  let a: string | undefined;
  const slash = body.lastIndexOf('/');
  if (slash !== -1) a = body.slice(slash + 1).trim();
  else {
    const parts = body.split(',');
    if (parts.length === 4) a = parts[3].trim();
  }
  if (a === undefined || a === '' || a === 'none') return 1;
  const v = a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

export interface BarPixelOptions {
  /** fullLayout.bargap / bargroupgap: roundWithLine only snaps gapless bars */
  bargap: number;
  bargroupgap: number;
  /** config.staticPlot: no pixel rounding, blank bars drawn as 'M0,0Z' */
  staticPlot?: boolean;
  /** Color.opacity replacement (default: colorAlpha) */
  alpha?: (c: unknown) => number;
}

export interface BarRect {
  /** plot-area px (from the axes' c2p), after Plotly's rounding */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** bar/plot.js di.isBlank: nothing drawn (zero length without a line, or a gap) */
  isBlank: boolean;
  /** the SVG path Plotly gives the bar */
  path: string;
}

/** bar marker colour before scales: cd[i].mc || trace.marker.color */
export function barMarkerColorValue(trace: FullBarTrace, i: number): unknown {
  const e = arrayEntry(trace.marker.color, i);
  return (e.has && e.value) || trace.marker.color;
}

/**
 * bar/plot.js: pixel corners of bar i. Opaque bars without a line expand to
 * at least one pixel (expandToVisible); translucent or outlined bars round to
 * whole pixels, minus half the line width's fraction, only when bargap and
 * bargroupgap are both 0 (roundWithLine). Rounded corners are not ported.
 */
export function barRect(cd: BarCalcTrace, i: number, xa: BarAxis, ya: BarAxis, opts: BarPixelOptions): BarRect {
  const trace = cd.trace;
  const isH = trace.orientation === 'h';
  const sAxis = isH ? xa : ya;
  const pAxis = isH ? ya : xa;
  // clipped c2p: non-positive log values go off-screen by plotwidth
  const s0 = sAxis.c2p(cd.s0[i], true);
  const p0 = pAxis.c2p(cd.p0[i], true);
  const s1 = sAxis.c2p(cd.s1[i], true);
  const p1 = pAxis.c2p(cd.p1[i], true);
  let x0 = isH ? s0 : p0;
  let x1 = isH ? s1 : p1;
  let y0 = isH ? p0 : s0;
  let y1 = isH ? p1 : s1;

  const lw = barLineWidth(trace, i);
  let isBlank = (isH ? x1 - x0 : y1 - y0) === 0;
  // display zeros if line.width > 0 (bars only, not histograms)
  if (isBlank && trace.type === 'bar' && lw) isBlank = false;
  if (!isBlank) isBlank = !isNumeric(x0) || !isNumeric(x1) || !isNumeric(y0) || !isNumeric(y1);
  if (isBlank) {
    if (isH) x1 = x0;
    else y1 = y0;
  }

  const gapless = opts.bargap === 0 && opts.bargroupgap === 0;
  const roundWithLine = (v: number) => {
    const offset = d3round((lw / 2) % 1, 2);
    // if there are explicit gaps, don't round: it can make the gaps look crappy
    return gapless ? d3round(Math.round(v) - offset, 2) : v;
  };
  const expandToVisible = (v: number, vc: number, hideZeroSpan: boolean) => {
    // should not expand zero span bars
    if (hideZeroSpan && v === vc) return v;
    // if it's not in danger of disappearing entirely, round more precisely;
    // if it's very thin, expand it so it's visible, even if it overlaps its neighbour
    return Math.abs(v - vc) >= 2 ? roundWithLine(v) : v > vc ? Math.ceil(v) : Math.floor(v);
  };
  const op = (opts.alpha || colorAlpha)(barMarkerColorValue(trace, i));
  const fixpx = op < 1 || lw > 0.01 ? (v: number) => roundWithLine(v) : expandToVisible;
  if (!opts.staticPlot) {
    x0 = fixpx(x0, x1, isH);
    x1 = fixpx(x1, x0, isH);
    y0 = fixpx(y0, y1, !isH);
    y1 = fixpx(y1, y0, !isH);
  }
  const rect = 'M' + x0 + ',' + y0 + 'V' + y1 + 'H' + x1 + 'V' + y0 + 'Z';
  const path = isNaN((x1 - x0) * (y1 - y0)) || (isBlank && opts.staticPlot) ? 'M0,0Z' : rect;
  return { x0, x1, y0, y1, isBlank, path };
}

/**
 * All bars of a trace at once: x0, x1, y0, y1 per bar into `out` (4 floats
 * per bar, NaN for blank bars), for the GPU. Same rules as barRect.
 */
export function barRects(cd: BarCalcTrace, xa: BarAxis, ya: BarAxis, opts: BarPixelOptions, out = new Float32Array(cd.length * 4)): Float32Array {
  for (let i = 0; i < cd.length; i++) {
    const r = barRect(cd, i, xa, ya, opts);
    const k = i * 4;
    if (r.isBlank || r.path === 'M0,0Z') {
      out[k] = out[k + 1] = out[k + 2] = out[k + 3] = NaN;
    } else {
      out[k] = r.x0;
      out[k + 1] = r.x1;
      out[k + 2] = r.y0;
      out[k + 3] = r.y1;
    }
  }
  return out;
}

export interface BarStyle {
  /** fill colour as Plotly passes it to Color.fill (a valid CSS colour; what Plotly can't parse is 'rgb(0, 0, 0)') */
  fill: unknown;
  /** stroke colour, when there is a line */
  stroke: unknown;
  /** stroke-width px: centred on the outline, so it covers width/2 of the fill */
  strokeWidth: number;
  /** the path's opacity style: marker.opacity (per bar or scalar) */
  opacity: number;
}

/**
 * drawing.singlePointStyle for a bar: fill (d.mcc / d.mc / marker.color),
 * stroke and its width (0 on blank bars), and the per-bar opacity. `scale`
 * maps numeric marker.color values (colour-scale bars, colorscale.ts
 * colorForValue); `lineScale` the same for marker.line.color.
 */
export function barStyle(
  cd: BarCalcTrace,
  i: number,
  isBlank: boolean,
  scale?: ((v: unknown) => string) | null,
  lineScale?: ((v: unknown) => string) | null,
): BarStyle {
  const trace = cd.trace;
  const marker = trace.marker;
  const line = marker.line;
  // (d.mlw + 1 || markerLineWidth + 1 || 0 + 1) - 1 || 0, JS coercions included:
  // past the end of a width array, `array + 1` is string concatenation
  const d: any = mlw(trace, i);
  const lwIn: any = line.width;
  const lineWidth: number = ((d + 1 || lwIn + 1 || 1) - 1) || 0;
  let stroke: unknown;
  const mlc = arrayEntry(line.color, i);
  if (mlc.has) stroke = line._colorscale && lineScale ? lineScale(mlc.value) : mlc.value;
  else if (isArrayOrTypedArray(line.color)) stroke = DEFAULT_LINE;
  else stroke = line.color;
  let fill: unknown;
  const mc = arrayEntry(marker.color, i);
  if (mc.has) fill = marker._colorscale && scale ? scale(mc.value) : mc.value;
  else fill = marker.color || 'rgba(0,0,0,0)';
  if (isArrayOrTypedArray(fill)) fill = (fill as ArrayLike<unknown>)[i];
  // Color.fill / Color.stroke draw anything they can't parse (null, 'notacolor') as opaque black
  if (!isValidColor(fill)) fill = BLACK;
  if (lineWidth && !isValidColor(stroke)) stroke = BLACK;
  const mo = arrayEntry(marker.opacity, i);
  const opRaw = mo.has ? mo.value : marker.opacity;
  // CSS opacity: unset or invalid -> 1, clamped to [0, 1]
  const op = isNumeric(opRaw) ? Math.max(0, Math.min(1, +(opRaw as number))) : 1;
  return { fill, stroke: lineWidth ? stroke : undefined, strokeWidth: isBlank ? 0 : lineWidth, opacity: op };
}

export interface BarColorscales {
  marker: FullColorscale | null;
  line: FullColorscale | null;
  /** maps marker.color entries (numbers through the scale, colours as given) */
  scale: ((v: unknown) => string) | null;
  lineScale: ((v: unknown) => string) | null;
}

/** Lib.aggNums(Math.min / Math.max, null, vals) over the numeric entries. */
function numericRange(vals: unknown): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  if (isArrayOrTypedArray(vals)) {
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (!isNumeric(v)) continue;
      const n = +(v as number);
      if (n < lo) lo = n;
      if (n > hi) hi = n;
    }
  }
  return [lo, hi];
}

/**
 * colorscale defaults + calc for marker.color and marker.line.color (bar
 * style_defaults.js / calc.js): the scales singlePointStyle maps numeric
 * colour arrays through. Null where the container has no colour scale.
 * `layoutColorscale` is the user's layout.colorscale.
 */
export function barColorscales(trace: FullBarTrace, layoutColorscale?: Record<string, any>): BarColorscales {
  const mIn = isPlainObject(trace._input.marker) ? (trace._input.marker as Obj) : undefined;
  const make = (container: Obj | undefined, on: boolean | undefined, vals: unknown): FullColorscale | null => {
    if (!container || !on) return null;
    const [lo, hi] = numericRange(vals);
    return supplyColorscaleDefaults(container, { prefix: 'c', dataMin: lo, dataMax: hi, layoutColorscale });
  };
  const marker = make(mIn, trace.marker._colorscale, trace.marker.color);
  const lIn = mIn && isPlainObject(mIn.line) ? (mIn.line as Obj) : undefined;
  const line = make(lIn, trace.marker.line._colorscale, trace.marker.line.color);
  // drawing.tryColorscale: only arrays go through the scale
  const scale = marker && isArrayOrTypedArray(trace.marker.color) ? makeColorScaleFunc(marker) : null;
  const lineScale = line && isArrayOrTypedArray(trace.marker.line.color) ? makeColorScaleFunc(line) : null;
  return { marker, line, scale, lineScale };
}

/**
 * bar/style.js: gapless (stacked, or neighbouring gapless grouped) bars get
 * shape-rendering crispEdges (no antialiasing) so no artificial gap shows.
 * `barTraceCount`: bar-like trace groups drawn (bars and histograms).
 */
export function barCrispEdges(layout: FullBarLayout, trace: FullBarTrace, barTraceCount: number): boolean {
  return (layout.barmode === 'stack' && barTraceCount > 1) || (layout.bargap === 0 && layout.bargroupgap === 0 && !trace.marker.line.width);
}

// --------------------------------------------------------------------------
// hover (bar/hover.js, fx/helpers.js)
// --------------------------------------------------------------------------

/** Fx.inbox: finite pseudo-distance `passVal` inside [v0, v1], Infinity outside */
export function inbox(v0: number, v1: number, passVal: number): number {
  return v0 * v1 < 0 || v0 === 0 ? passVal : Infinity;
}

export interface BarHoverOptions {
  /** layout.hovermode ('x unified' / 'y unified' search like 'x' / 'y') */
  hovermode: 'closest' | 'x' | 'y';
  /** layout.hoverdistance (-1 means Infinity); default 20 */
  maxHoverDistance?: number;
  /** layout.spikedistance (-1 means Infinity); default 20 */
  maxSpikeDistance?: number;
  /** the distance to beat: Math.min(best so far, hoverdistance); default maxHoverDistance */
  distance?: number;
  /** fx/hover.js passes finiteRange: true (default) */
  finiteRange?: boolean;
  /** Axes.hoverLabelText(ax, value, hoverformat): fills labelLabel / valueLabel / baseLabel */
  hoverText?: (ax: BarAxis, v: number | [number, number], hoverformat: string) => string;
}

/** The pointData fields bar/hover.js hoverOnBars sets. Positions are plot-area px. */
export interface BarHoverPoint {
  /** calcdata index (the event's pointNumber; a histogram's binNumber) */
  index: number;
  distance: number;
  spikeDistance: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  xLabelVal: number;
  yLabelVal: number;
  xSpike?: number;
  ySpike?: number;
  labelLabel?: string;
  valueLabel?: string;
  baseLabel?: string;
  /** histogram: the bin span label on the position axis */
  xLabel?: string;
  yLabel?: string;
  /** getTraceColor */
  color: unknown;
  text?: unknown;
  hovertemplate: unknown;
}

/** range in calcdata units: pa.r2c(pa.range[k]) */
function rangeC(ax: BarAxis, k: 0 | 1): number {
  return ax.type === 'log' ? Math.pow(10, ax.range[k]) : ax.range[k];
}

/** Lib.extractOption(cd[i], trace, key, attr) + validity */
function pointOption(v: unknown, i: number): unknown {
  if (isArrayOrTypedArray(v)) return i < v.length ? v[i] : undefined;
  return v;
}

/** bar/hover.js getTraceColor */
export function barTraceColor(cd: BarCalcTrace, i: number, scale?: ((v: unknown) => string) | null, lineScale?: ((v: unknown) => string) | null): unknown {
  const trace = cd.trace;
  const mcEntry = arrayEntry(trace.marker.color, i);
  // di.mcc is what style computed: the colour-scale colour, or the array entry itself
  const mcc = mcEntry.has ? (trace.marker._colorscale && scale ? scale(mcEntry.value) : mcEntry.value) : undefined;
  const mlcEntry = arrayEntry(trace.marker.line.color, i);
  const mlcc = mlcEntry.has ? (trace.marker.line._colorscale && lineScale ? lineScale(mlcEntry.value) : mlcEntry.value) : undefined;
  const mc = mcc || trace.marker.color;
  const mlc = mlcc || trace.marker.line.color;
  const lw = barLineWidth(trace, i);
  if (colorAlpha(mc)) return mc;
  if (colorAlpha(mlc) && lw) return mlc;
  return undefined;
}

/**
 * bar/hover.js hoverOnBars + hoverPoints for one trace. `xval`/`yval` are the
 * cursor in calcdata units (ax.p2c of the plot-area px). Closest mode wants the
 * cursor on (or within hoverdistance of) a bar; 'x'/'y' modes accept the
 * whole position slot and put the label on the group's extent.
 */
export function hoverOnBars(
  cd: BarCalcTrace,
  xa: BarAxis,
  ya: BarAxis,
  xval: number,
  yval: number,
  opts: BarHoverOptions,
  scales?: { scale?: ((v: unknown) => string) | null; lineScale?: ((v: unknown) => string) | null },
): BarHoverPoint | null {
  const trace = cd.trace;
  const t = cd.t;
  const isClosest = opts.hovermode === 'closest';
  const maxHoverDistance = opts.maxHoverDistance ?? 20;
  const maxSpikeDistance = opts.maxSpikeDistance ?? 20;
  const finiteRange = opts.finiteRange !== false;
  const isH = trace.orientation === 'h';
  const posVal = isH ? yval : xval;
  const sizeVal = isH ? xval : yval;
  const posLetter: Letter = isH ? 'y' : 'x';
  const sizeLetter: Letter = isH ? 'x' : 'y';
  const pa = isH ? ya : xa;
  const sa = isH ? xa : ya;

  const thisBarMinPos = (i: number) => cd.pos[i] - cd.w[i] / 2;
  const thisBarMaxPos = (i: number) => cd.pos[i] + cd.w[i] / 2;
  // compare modes accept the bar or its group, using bardelta so the gap hovers too
  let minPos = isClosest ? thisBarMinPos : (i: number) => Math.min(thisBarMinPos(i), cd.p[i] - t.bardelta / 2);
  let maxPos = isClosest ? thisBarMaxPos : (i: number) => Math.max(thisBarMaxPos(i), cd.p[i] + t.bardelta / 2);

  const pRangeCalc = Math.abs(rangeC(pa, 1) - rangeC(pa, 0));
  const inboxPos = (minP: number, maxP: number, maxDistance: number) => {
    if (finiteRange) maxDistance = 0;
    // a little more pseudo-distance for wider bars, so the narrower of two overlapping bars wins
    return inbox(minP - posVal, maxP - posVal, maxDistance + Math.min(1, Math.abs(maxP - minP) / pRangeCalc) - 1);
  };
  const positionFn = (i: number) => inboxPos(minPos(i), maxPos(i), maxHoverDistance);
  const thisBarPositionFn = (i: number) => inboxPos(thisBarMinPos(i), thisBarMaxPos(i), maxSpikeDistance);
  // a gradient so hovering near the end of a bar makes it a little closer match
  const sizeFn = (i: number) => {
    const b = cd.b[i];
    const s = cd.top[i];
    return inbox(b - sizeVal, s - sizeVal, maxHoverDistance + (s - sizeVal) / (s - b) - 1);
  };
  const thisBarSizeFn = (i: number) => {
    const b = cd.b[i];
    const s = cd.top[i];
    return inbox(b - sizeVal, s - sizeVal, maxSpikeDistance + (s - sizeVal) / (s - b) - 1);
  };
  const dx = isH ? sizeFn : positionFn;
  const dy = isH ? positionFn : sizeFn;
  const distfn = isClosest ? (i: number) => (dx(i) + dy(i)) / 2 : opts.hovermode.charAt(0) === 'x' ? dx : dy;

  // Fx.getClosest
  let index = -1;
  let distance = opts.distance ?? maxHoverDistance;
  for (let i = 0; i < cd.length; i++) {
    const d = distfn(i);
    if (d <= distance) {
      index = i;
      distance = d;
    }
  }
  if (index < 0) return null;
  // skip points inside axis rangebreaks
  if (Number.isNaN(cd.p[index])) return null;

  // not closest: push min/max pos back onto the group
  if (!isClosest) {
    minPos = (i: number) => Math.min(thisBarMinPos(i), cd.p[i] - t.bargroupwidth / 2);
    maxPos = (i: number) => Math.max(thisBarMaxPos(i), cd.p[i] + t.bargroupwidth / 2);
  }

  const i = index;
  const size = trace.base ? cd.b[i] + cd.s[i] : cd.s[i];
  const sPx = sa.c2p(cd.top[i], true);
  const extent = t.extents?.get(t.extents.round(cd.p[i]));
  const lo = pa.c2p(isClosest ? minPos(i) : extent ? extent[0] : NaN, true);
  const hi = pa.c2p(isClosest ? maxPos(i) : extent ? extent[1] : NaN, true);

  const out: BarHoverPoint = {
    index: i,
    distance,
    spikeDistance: (thisBarSizeFn(i) + thisBarPositionFn(i)) / 2,
    x0: isH ? sPx : lo,
    x1: isH ? sPx : hi,
    y0: isH ? lo : sPx,
    y1: isH ? hi : sPx,
    xLabelVal: isH ? size : cd.p[i],
    yLabelVal: isH ? cd.p[i] : size,
    color: barTraceColor(cd, i, scales?.scale, scales?.lineScale),
    hovertemplate: trace.hovertemplate,
  };
  // spikelines point at the data value, even for bars shifted within groups
  if (posLetter === 'x') out.xSpike = pa.c2p(cd.p[i], true);
  else out.ySpike = pa.c2p(cd.p[i], true);
  if (opts.hoverText) {
    const posFmt = trace[posLetter + 'hoverformat'] as string;
    const sizeFmt = trace[sizeLetter + 'hoverformat'] as string;
    out.labelLabel = opts.hoverText(pa, cd.p[i], posFmt);
    out.valueLabel = opts.hoverText(sa, size, sizeFmt);
    out.baseLabel = opts.hoverText(sa, cd.b[i], sizeFmt);
  }
  // Lib.fillText: hovertext wins over text when it is truthy or 0
  const valid = (v: unknown) => !!v || v === 0;
  const htx = pointOption(trace.hovertext, i);
  if (valid(htx)) out.text = htx;
  else {
    const tx = pointOption(trace.text, i);
    if (valid(tx)) out.text = tx;
  }
  return out;
}

// --------------------------------------------------------------------------
// cross-trace hover (fx/hover.js _hover: findHoverPoints, sortHoverData,
// the category filter and the x/y-mode winning point re-search)
// --------------------------------------------------------------------------

/** The point fields fx/hover.js reads across traces. */
export interface FxHoverPoint {
  distance: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  xLabelVal?: number;
  yLabelVal?: number;
}

/** One trace of the subplot's searchData. */
export interface FxHoverTrace<P extends FxHoverPoint> {
  /** fullData index (the event's curveNumber) */
  curve: number;
  trace: { visible: unknown; _length: number; hoverinfo?: unknown; zorder?: unknown; orientation?: unknown };
  /**
   * the trace module's hoverPoints (hoverOnBars, hoverOnHistogram, ...) at
   * (xval, yval) in calcdata units, beating `distance`; a fresh object per call
   */
  hoverPoints(xval: number, yval: number, hovermode: 'closest' | 'x' | 'y', distance: number): P | null;
}

export interface FxHoverOptions {
  /** layout.hovermode */
  hovermode: 'closest' | 'x' | 'y' | 'x unified' | 'y unified';
  /** layout.hoverdistance (-1: no limit; 0: no hover points at all); default 20 */
  hoverdistance?: number;
}

export interface FxHoverResult<P extends FxHoverPoint> {
  curve: number;
  /** the point after cleanPoint: x0..y1 constrained to the plot area */
  pt: P;
  /** cleanPoint's xVal / yVal: ax.c2d of the label values */
  xVal: unknown;
  yVal: unknown;
  /** cleanPoint's posref (px from the graph's top or left edge, before the constraint) */
  posref: number;
}

/** Axis surface of the cross-trace hover: plus the plot-area offset and category map. */
export type FxHoverAxis = BarAxis & { _offset?: number; _categoriesMap?: Record<string, number> };

/**
 * fx/hover.js for one cartesian subplot, without labels and spikes: the
 * points gd._hoverdata reports, in its order. Traces with hoverinfo 'skip',
 * not visible or empty are not searched (searchData is ordered by zorder);
 * hoverdistance 0 finds nothing. Closest mode keeps the closest trace's point.
 * 'x'/'y' (and unified) modes sort the candidates by distance, drop points
 * outside the hovered category, take the first as the winning point, search
 * every trace again at the winning point's coordinates and keep, per trace,
 * the closest re-found point (the winner's own trace keeps the winner), then
 * on a category axis only the winner's category.
 */
export function fxHover<P extends FxHoverPoint>(
  traces: readonly FxHoverTrace<P>[],
  xa: FxHoverAxis,
  ya: FxHoverAxis,
  xpx: number,
  ypx: number,
  opts: FxHoverOptions,
): FxHoverResult<P>[] {
  const hovermode = opts.hovermode;
  let hoverdistance = opts.hoverdistance ?? 20;
  if (hoverdistance === -1) hoverdistance = Infinity;
  const isUnified = hovermode === 'x unified' || hovermode === 'y unified';
  // within one trace the mode is the unified mode's letter
  const mode = (isUnified ? hovermode.charAt(0) : hovermode) as 'closest' | 'x' | 'y';
  const isXY = mode === 'x' || mode === 'y';
  const axLetter = hovermode.charAt(0) as 'x' | 'y' | 'c';

  // searchData: stable sort by zorder, minus hoverinfo 'skip'
  const order = traces.map((t, k) => ({ t, k, z: +(t.trace.zorder as number) || 0 }));
  order.sort((a, b) => a.z - b.z || a.k - b.k);
  const searchData = order.map((o) => o.t).filter((t) => t.trace.hoverinfo !== 'skip');

  const xval = xa.p2c ? xa.p2c(xpx) : NaN;
  const yval = ya.p2c ? ya.p2c(ypx) : NaN;
  if (!isNumeric(xval) || !isNumeric(yval)) return [];

  const constrain = (v: number, len: number) => Math.max(0, Math.min(len, v));
  const clean = (curve: number, trace: FxHoverTrace<P>['trace'], pt: P): FxHoverResult<P> => {
    const posref =
      hovermode === 'y' || (hovermode === 'closest' && trace.orientation === 'h')
        ? (xa._offset ?? 0) + (pt.x0 + pt.x1) / 2
        : (ya._offset ?? 0) + (pt.y0 + pt.y1) / 2;
    pt.x0 = constrain(pt.x0, xa._length);
    pt.x1 = constrain(pt.x1, xa._length);
    pt.y0 = constrain(pt.y0, ya._length);
    pt.y1 = constrain(pt.y1, ya._length);
    const xVal = pt.xLabelVal !== undefined ? xa.c2d(pt.xLabelVal) : undefined;
    const yVal = pt.yLabelVal !== undefined ? ya.c2d(pt.yLabelVal) : undefined;
    return { curve, pt, xVal, yVal, posref };
  };

  let hoverData: FxHoverResult<P>[] = [];
  // the pixel distance to beat; in 'x' / 'y' mode it never shrinks
  let distance = Infinity;
  const findHoverPoints = (customX?: number, customY?: number) => {
    const useCustom = customX !== undefined && customY !== undefined;
    for (const st of searchData) {
      const trace = st.trace;
      if (trace.visible !== true || trace._length === 0) continue;
      const prevLength = hoverData.length;
      if (hoverdistance !== 0) {
        const pt = st.hoverPoints(useCustom ? customX : xval, useCustom ? customY : yval, mode, Math.min(distance, hoverdistance));
        if (pt && isNumeric(pt.x0) && isNumeric(pt.y0)) hoverData.push(clean(st.curve, trace, pt));
      }
      // closest mode: drop farther points, and don't look farther than this one
      if (hovermode === 'closest' && hoverData.length > prevLength) {
        hoverData.splice(0, prevLength);
        distance = hoverData[0].pt.distance;
      }
    }
  };
  // sortHoverData (one subplot; bar-like traces all go last together)
  const sortHoverData = () => {
    hoverData = hoverData
      .map((d, k) => ({ d, k }))
      .sort((a, b) => a.d.pt.distance - b.d.pt.distance || a.k - b.k)
      .map((o) => o.d);
  };
  const isCategory = (ax: FxHoverAxis) => (ax.type as string) === 'category' || (ax.type as string) === 'multicategory';
  const labelVal = (d: FxHoverResult<P>) => (axLetter === 'x' ? d.pt.xLabelVal : d.pt.yLabelVal);

  findHoverPoints();
  sortHoverData();

  // on category axes drop the points outside the category under the cursor
  if (isXY && searchData.length && (axLetter === 'x' || axLetter === 'y')) {
    const ax = axLetter === 'x' ? xa : ya;
    if (isCategory(ax)) {
      const v = Math.round(axLetter === 'x' ? xval : yval);
      const filtered = hoverData.filter((d) => labelVal(d) === v);
      // keep the old behaviour when no point falls in the hovered category
      if (filtered.length) hoverData = filtered;
    }
  }
  if (!hoverData.length) return [];

  if (isXY) {
    const winning = hoverData[0];
    hoverData = [winning];
    const initLen = hoverData.length;
    // getCoord: the winning point's position in calcdata units
    const getCoord = (ax: FxHoverAxis, val: unknown): number | undefined => {
      if (isCategory(ax)) return ax._categoriesMap ? ax._categoriesMap[val as string] : undefined;
      if (ax.type === 'date') return ax.d2c(val);
      return val as number;
    };
    const winX = getCoord(xa, winning.xVal);
    const winY = getCoord(ya, winning.yVal);
    // in compare mode, select every point at that position
    findHoverPoints(winX, winY);

    let finalPoints: FxHoverResult<P>[] = [];
    const seen = new Map<number, number>();
    const insert = (d: FxHoverResult<P>) => {
      const id = seen.get(d.curve);
      if (id === undefined) {
        finalPoints.push(d);
        seen.set(d.curve, finalPoints.length);
      } else {
        const oldId = id - 1;
        // the winning point (id 0) is never replaced
        if (oldId > 0 && Math.abs(d.pt.distance) < Math.abs(finalPoints[oldId].pt.distance)) finalPoints[oldId] = d;
      }
    };
    for (let k = 0; k < initLen; k++) insert(hoverData[k]);
    for (let k = hoverData.length - 1; k > initLen - 1; k--) insert(hoverData[k]);

    // on category axes only keep the points in the winning category
    if (axLetter === 'x' || axLetter === 'y') {
      const winAx = axLetter === 'x' ? xa : ya;
      if (isCategory(winAx)) {
        const winCat = labelVal(winning);
        finalPoints = finalPoints.filter((d) => labelVal(d) === winCat);
      }
    }
    hoverData = finalPoints;
    sortHoverData();
  }
  return hoverData;
}

// --------------------------------------------------------------------------
// event data (bar/event_data.js, fx/helpers.js makeEventData)
// --------------------------------------------------------------------------

/**
 * The array attributes PlotSchema.findArrayAttributes reports for a bar trace,
 * in Plotly's crawl order (appendArrayPointValue copies each one's entry).
 */
export const BAR_ARRAY_ATTRS = [
  'ids', 'customdata', 'meta', 'hoverinfo',
  'hoverlabel.bgcolor', 'hoverlabel.bordercolor', 'hoverlabel.font.family', 'hoverlabel.font.size', 'hoverlabel.font.color',
  'hoverlabel.font.weight', 'hoverlabel.font.style', 'hoverlabel.font.variant', 'hoverlabel.font.textcase',
  'hoverlabel.font.lineposition', 'hoverlabel.font.shadow', 'hoverlabel.align', 'hoverlabel.namelength',
  'x', 'y', 'text', 'texttemplate', 'hovertext', 'hovertemplate', 'textposition',
  'textfont.family', 'textfont.size', 'textfont.color', 'textfont.weight', 'textfont.style', 'textfont.variant',
  'textfont.textcase', 'textfont.lineposition', 'textfont.shadow',
  'insidetextfont.family', 'insidetextfont.size', 'insidetextfont.color', 'insidetextfont.weight', 'insidetextfont.style',
  'insidetextfont.variant', 'insidetextfont.textcase', 'insidetextfont.lineposition', 'insidetextfont.shadow',
  'outsidetextfont.family', 'outsidetextfont.size', 'outsidetextfont.color', 'outsidetextfont.weight', 'outsidetextfont.style',
  'outsidetextfont.variant', 'outsidetextfont.textcase', 'outsidetextfont.lineposition', 'outsidetextfont.shadow',
  'base', 'offset', 'width',
  'marker.line.width', 'marker.line.color', 'marker.color', 'marker.opacity',
  'marker.pattern.shape', 'marker.pattern.path', 'marker.pattern.bgcolor', 'marker.pattern.fgcolor', 'marker.pattern.size', 'marker.pattern.solidity',
] as const;

const POINT_KEY_MAP: Record<string, string> = { ids: 'id', locations: 'location', labels: 'label', values: 'value', 'marker.colors': 'color', parents: 'parent' };

/** trace._arrayAttrs: the listed attributes that hold arrays in fullData (or in the input for ones not ported). */
export function barArrayAttrs(trace: FullBarTrace, list: readonly string[] = BAR_ARRAY_ATTRS): string[] {
  return list.filter((a) => isArrayOrTypedArray(nested(trace, a)) || (nested(trace, a) === undefined && isArrayOrTypedArray(nested(trace._input, a))));
}

/** fx/helpers.js appendArrayPointValue */
export function appendArrayPointValue(out: Obj, trace: FullBarTrace, arrayAttrs: readonly string[], pointNumber: number): void {
  for (const astr of arrayAttrs) {
    const key = POINT_KEY_MAP[astr] || astr;
    if (out[key] !== undefined) continue;
    let val = nested(trace, astr);
    if (val === undefined) val = nested(trace._input, astr);
    if (!isArrayOrTypedArray(val)) continue;
    const pv = val[pointNumber];
    if (pv !== undefined) out[key] = pv;
  }
}

export interface BarEventInput {
  cd: BarCalcTrace;
  /** hoverOnBars result (or a selected point index) */
  point: Pick<BarHoverPoint, 'index' | 'xLabelVal' | 'yLabelVal'>;
  xa: BarAxis;
  ya: BarAxis;
  /** gd.data[i] (exposed as `data`); default trace._input */
  data?: unknown;
  /** expose the axes as xaxis / yaxis */
  withAxes?: boolean;
}

/**
 * makeEventData for a bar point: data, fullData, curveNumber, pointNumber,
 * pointIndex, x/y (c2d of the label values), label/value (position/size by
 * orientation), plus each array attribute's entry. Plotly adds bbox / xPixel /
 * yPixel on hover; callers append them.
 */
export function barEventData(e: BarEventInput): Obj {
  const trace = e.cd.trace;
  const pointNumber = e.point.index;
  const out: Obj = { data: e.data ?? trace._input, fullData: trace, curveNumber: trace.index, pointNumber };
  out.pointIndex = pointNumber;
  out.x = e.xa.c2d(e.point.xLabelVal);
  out.y = e.ya.c2d(e.point.yLabelVal);
  if (e.withAxes) {
    out.xaxis = e.xa;
    out.yaxis = e.ya;
  }
  if (trace.orientation === 'h') {
    out.label = out.y;
    out.value = out.x;
  } else {
    out.label = out.x;
    out.value = out.y;
  }
  appendArrayPointValue(out, trace, barArrayAttrs(trace), pointNumber);
  return out;
}

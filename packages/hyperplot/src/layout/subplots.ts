/**
 * Multi-axis cartesian layout (subplots), ported from plotly.js v4.3.1
 * (src/plots/cartesian/layout_defaults.js, position_defaults.js,
 * type_defaults.js, range_defaults.js, constraints.js, axis_ids.js,
 * autorange.js concatExtremes /
 * doAutoRange / collapseArray, scale_zoom.js, set_convert.js setScale (with
 * domainpad, cleanRange, getAutorangeDflt), include_components.js, index.js
 * finalizeSubplots /
 * makeSubplotData, axes.js draw / drawOne shift bookkeeping,
 * src/plots/plots.js supplyTraceDefaults subplot ids / linkSubplots /
 * findMainSubplot, src/components/grid/index.js, src/plot_api/subroutines.js
 * lsInner / doAutoRangeAndConstraints, src/plot_api/helpers.js cleanLayout /
 * cleanData (axis parts), src/traces/scatter/defaults.js and
 * src/traces/bar/defaults.js (which traces coerce cliponaxis),
 * src/traces/box/defaults.js handleSampleDefaults (orientation),
 * src/components/drawing/index.js crispRound, src/lib/index.js subplotSort).
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * Pure layout code (no DOM; safe in the render worker). The phases follow
 * Plotly's plot pipeline and are run in this order:
 *
 *  1. supplySubplotDefaults: subplot and axis lists from the traces' axis
 *     references (even invisible traces make their subplot) and from component
 *     xref/yref, layout.grid, every axis' defaults (defaults.ts per-axis logic)
 *     and position defaults (domain, anchor, side, overlaying, position, shift,
 *     domainpad), axes that only exist because another axis `matches` them,
 *     match / constraint groups (constraints.handleDefaults), linkSubplots
 *     (_mainAxis, _anchorAxis, _mainSubplot, overlay domains) and the initial
 *     pixel scales.
 *  2. doAutoRangeAndConstraints (after setting fl._size to the plot area
 *     left by margin pushes, without rescaling the axes first): autorange
 *     every axis from the traces' extremes (one range per match group, pads
 *     converted between axis lengths), then enforce scaleanchor / matches constraint groups by
 *     changing ranges (constrain 'range') or shrinking domains ('domain').
 *  3. computeAxisShifts (only matters for autoshift / shift on free y axes;
 *     needs the measured axis depths) and computeLinePositions (axis line
 *     positions and each subplot's axis-line paths, as lsInner draws them).
 *
 * Ranges stay in linearized units like defaults.ts (ms on date axes, log10 on
 * log axes, category index on category axes). Axis objects are defaults.ts
 * FullAxis objects with the multi-axis fields added; their converters (l2p,
 * d2c, ...) work unchanged. Use setAxisScale / setScaleAll here instead of
 * defaults.ts setScale, which only knows the 'x' and 'y' ids and has no
 * domainpad.
 */
import { getAutoRange, type Extreme } from './autorange';
import { resolveAxisType } from './axistype';
import type { CategoryList } from './category';
import { cleanDate, dateTime2ms, isNumeric, libDateTime2ms, MAX_MS, ms2DateTime, MIN_MS } from './dates';
import { setAxisCategories, supplyLayoutDefaults, type AxisType, type FullAxis, type FullLayout } from './defaults';
import type { ThemeTokens } from './theme';

type Obj = Record<string, any>;

export type AxisLetter = 'x' | 'y';
export type AxisSide = 'bottom' | 'top' | 'left' | 'right';

/** domainpad in px: x axes use left / right, y axes top / bottom (plotly.js 4.3) */
export interface DomainPad {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
}

/**
 * A full cartesian axis of a multi-axis layout: defaults.ts FullAxis with
 * Plotly's multi-axis attributes and bookkeeping. Optional attributes are
 * only present where Plotly coerces them (position, shift and autoshift on
 * free axes, overlaying when there was an axis to overlay, mirror with a line
 * or ticks, scaleanchor / matches when valid).
 */
export interface SubplotAxis extends Omit<FullAxis, '_id' | '_name' | 'side' | 'autorange' | 'tickmode'> {
  /**
   * as in Plotly; the partial-autorange values ('min', 'max', 'min reversed',
   * 'max reversed') are flagged in _hyperplotUnsupported and autorange fully here
   */
  autorange: boolean | 'reversed' | 'min' | 'max' | 'min reversed' | 'max reversed';
  /** 'x', 'x2', 'y3', ... */
  _id: string;
  /** 'xaxis', 'xaxis2', 'yaxis3', ... */
  _name: string;
  _attr: string;
  side: AxisSide;
  visible: boolean;
  /** 'free' or the id of the counter axis this axis is drawn against */
  anchor: string;
  overlaying?: string | false;
  /** tick_value_defaults' tickmode (only on visible axes) */
  tickmode?: 'auto' | 'linear' | 'array' | 'sync';
  /** fraction of the plot area; free axes only */
  position?: number;
  /** free y axes only */
  autoshift?: boolean;
  /** free y axes only (px) */
  shift?: number;
  automargin: boolean | string;
  layer: 'above traces' | 'below traces';
  domainpad?: DomainPad;
  mirror?: boolean | 'ticks' | 'all' | 'allticks';
  matches?: string;
  scaleanchor?: string | false;
  scaleratio?: number;
  constrain: 'range' | 'domain';
  constraintoward: 'left' | 'center' | 'right' | 'bottom' | 'middle' | 'top';
  uirevision: unknown;
  /** the input axis container ({} when the layout had none) */
  _input: Obj;
  /** indices of the (cartesian) traces on this axis, visible or not */
  _traceIndices: number[];
  _subplotsWith: string[];
  _counterAxes: string[];
  /** the axis this one overlays, or itself; null for an axis that is in no subplot */
  _mainAxis: SubplotAxis | null;
  /** the axis it is anchored to; null for free axes and axes in no subplot */
  _anchorAxis: SubplotAxis | null;
  /** the subplot whose layer draws this axis' ticks, labels and line */
  _mainSubplot?: string;
  _counterDomainMin?: number;
  _counterDomainMax?: number;
  /** a category axis' own categoryarray (order 'array') before matches propagated one to its group: what its list starts with */
  _initialCategories?: unknown[];
  _matchGroup: Record<string, number> | null;
  _constraintGroup: Record<string, number | string> | null;
  /** domainpad that fitted in the domain band (px), set by setAxisScale */
  _padStart: number;
  _padEnd: number;
  /** set by the constraint enforcement: the domain / range before it */
  _inputDomain?: [number, number];
  _inputRange?: [number, number];
  /** what doAutoRange writes back to the input axis (axIn.range / axIn.autorange); see redrawLayoutIn */
  _rangeWritten?: { range: [number, number]; autorange: boolean | string };
  /** the input domain after position_defaults' Lib.noneOrAll rewrote it (only when it did); see redrawLayoutIn */
  _domainIn?: unknown[];
  /** Plotly marks axes zoomed through a constraint group so they may shrink (relayout only) */
  _constraintShrinkable?: boolean;
  /** computeLinePositions */
  _lw: number;
  _mainLinePosition: number;
  _mainMirrorPosition: number | null;
  /** mirror 'all' / 'allticks': [bottom or left, top or right] line positions per extra subplot */
  _linepositions: Record<string, [number, number]>;
  /** computeAxisShifts (px; 0 unless autoshift / shift) */
  _shift: number;
  _shiftPusher?: boolean;
  /** this axis only exists because another axis `matches` it (it is in no subplot list) */
  _matchedOnly?: boolean;
  /**
   * range_defaults coerced rangemode (autoranged linear axis). Plotly has no
   * rangemode on other axes; here they read 'normal', and the match-group
   * propagation skips them like Plotly's `attr in axOut` test.
   */
  _rangemodeCoerced: boolean;
}

/** One axis line as lsInner draws it for a subplot. */
export interface AxisLinePath {
  /** SVG path ('M0,0' when the axis draws no line or ticks on this subplot, '' when it has nothing to stroke here) */
  d: string;
  strokeWidth: number;
  stroke: string;
  /** which layer of the (main) subplot holds it: axis.layer */
  layer: 'above' | 'below';
}

/** fullLayout._plots[id] */
export interface SubplotInfo {
  id: string;
  xaxis: SubplotAxis;
  yaxis: SubplotAxis;
  /** the subplot this one is overlaid on (both axes' main axes); undefined for a regular subplot */
  mainplot?: string;
  /** the overlaid subplots drawn into this one, in subplot order */
  overlays: string[];
  /** some trace on this subplot has cliponaxis: false */
  _hasClipOnAxisFalse: boolean;
  /** the plot area in px (x._offset, y._offset, x._length, y._length), refreshed by setScaleAll */
  rect: { x: number; y: number; w: number; h: number };
  /** set by computeLinePositions */
  xlines?: AxisLinePath;
  ylines?: AxisLinePath;
}

/** fullLayout.grid (components/grid) */
export interface FullGrid {
  rows: number;
  columns: number;
  /** only when neither subplots nor xaxes / yaxes are given */
  pattern?: 'independent' | 'coupled';
  roworder: 'top to bottom' | 'bottom to top';
  xgap: number;
  ygap: number;
  domain: { x: [number, number]; y: [number, number] };
  xside: 'bottom' | 'bottom plot' | 'top plot' | 'top';
  yside: 'left' | 'left plot' | 'right plot' | 'right';
  /** subplot grids (a subplots array or pattern 'independent'): one id or '' per cell */
  subplots?: string[][];
  /** coupled grids: one axis id or '' per column / row */
  xaxes?: string[];
  yaxes?: string[];
  /** cell domains per column (x) and row (y) */
  _domains: { x: [number, number][]; y: [number, number][] };
  /** axis id -> column (x) or row (y) */
  _axisMap: Record<string, number>;
  /** axis id -> default anchor ('free' for axes at the grid edges) */
  _anchors: Record<string, string>;
  _hasSubplotGrid: boolean;
}

type LayoutBase = { [K in keyof FullLayout as K extends 'xaxis' | 'yaxis' ? never : K]: FullLayout[K] };

/**
 * The multi-axis full layout: defaults.ts FullLayout (width, margins, _size,
 * fonts, ...) with every axis under its name (xaxis, xaxis2, yaxis3, ...; use
 * getAxis) and Plotly's subplot bookkeeping. `xaxis` / `yaxis` are missing
 * when no subplot uses them, like in Plotly.
 */
export interface SubplotLayout extends LayoutBase {
  xaxis?: SubplotAxis;
  yaxis?: SubplotAxis;
  /** sorted with subplotSort; the axis lists exclude axes that only exist through `matches` */
  _subplots: { cartesian: string[]; xaxis: string[]; yaxis: string[] };
  _plots: Record<string, SubplotInfo>;
  /** axes with the same range ({x: 1, x2: 1}) */
  _axisMatchGroups: Record<string, number>[];
  /** axes with linked scales: {axisId: relative scale}; 'x0.5' / 'y2' strings mark x/y size ratios */
  _axisConstraintGroups: Record<string, number | string>[];
  grid?: FullGrid;
  /** attributes this port does not support (the chart should fall back to Plotly) */
  _hyperplotUnsupported: string[];
}

export interface SubplotDefaultsOptions {
  /** container size, for autosize (supplyLayoutDefaults) */
  measured?: { width: number; height: number };
  tokens?: ThemeTokens | null;
  /**
   * Category lists from the data, by axis id (category.ts CategoryBuilder).
   * Matched category axes share one list, as in Plotly: the first list given
   * for an axis of the group (in group order) is used for all of them, so build
   * it from every trace on every axis of the group (fl._axisMatchGroups), after
   * seeding it with `categorySeed(fl, id)`: Plotly's clearCalc adds each group
   * axis' own categoryarray (axis order) before any data.
   */
  categories?: Record<string, CategoryList>;
}

/** autorange.js findExtremes output for one axis */
export interface AxisExtremes {
  min: Extreme[];
  max: Extreme[];
}

/** a trace's _extremes, by axis id */
export type TraceExtremes = Readonly<Record<string, AxisExtremes | undefined>>;

// ---------------------------------------------------------------------------
// axis ids (axis_ids.js, constants.js, lib/regex.js, lib/index.js)

const NUMBER_REGEX = '([2-9]|[1-9][0-9]+)?';
const AX_ID_PATTERN = /^[xyz][0-9]*( domain)?$/;
const AX_NAME_PATTERN = /^[xyz]axis[0-9]*$/;
/** constants.idRegex: valid axis ids (optionally ' domain') */
const ID_REGEX = { x: new RegExp(`^x${NUMBER_REGEX}( domain)?$`), y: new RegExp(`^y${NUMBER_REGEX}( domain)?$`) };
/** counterRegex('x'): a trace's subplotid */
const SUBPLOT_ID = { x: new RegExp(`^x${NUMBER_REGEX}$`), y: new RegExp(`^y${NUMBER_REGEX}$`) };
/** constants.attrRegex */
const ATTR_REGEX = new RegExp(`^[xy]axis${NUMBER_REGEX}$`);
/** counterRegex('xy'): a grid cell's subplot id */
const XY_REGEX = new RegExp(`^x${NUMBER_REGEX}y${NUMBER_REGEX}$`);

/** axis id -> layout attribute name ('x2' -> 'xaxis2'); undefined for anything else */
export function id2name(id: unknown): string | undefined {
  if (typeof id !== 'string' || !AX_ID_PATTERN.test(id)) return undefined;
  let axNum = id.split(' ')[0].slice(1);
  if (axNum === '1') axNum = '';
  return id.charAt(0) + 'axis' + axNum;
}

/** layout attribute name -> axis id ('yaxis3' -> 'y3') */
export function name2id(name: string): string | undefined {
  if (!AX_NAME_PATTERN.test(name)) return undefined;
  let axNum = name.slice(5);
  if (axNum === '1') axNum = '';
  return name.charAt(0) + axNum;
}

/** axis_ids.cleanId: 'x002' -> 'x2', 'x1' -> 'x'; ' domain' kept only with domainId */
export function cleanId(id: unknown, axLetter?: string, domainId?: boolean): string | undefined {
  if (typeof id !== 'string' || !AX_ID_PATTERN.test(id)) return undefined;
  const domainTest = / domain$/.test(id);
  if (axLetter && id.charAt(0) !== axLetter) return undefined;
  if (domainTest && !domainId) return undefined;
  let axNum = id.split(' ')[0].slice(1).replace(/^0+/, '');
  if (axNum === '1') axNum = '';
  return id.charAt(0) + axNum + (domainTest && domainId ? ' domain' : '');
}

/** axis_ids.idSort: x, x2, x10, y, y2, ... */
export function idSort(id1: string, id2: string): number {
  const l1 = id1.charAt(0);
  const l2 = id2.charAt(0);
  if (l1 !== l2) return l1 > l2 ? 1 : -1;
  return +(id1.slice(1) || 1) - +(id2.slice(1) || 1);
}

const CHAR0 = 48;
const CHAR9 = 57;
/** Lib.subplotSort: compare ids with embedded numbers as numbers ('xy' < 'x2y' < 'x10y') */
export function subplotSort(a: string, b: string): number {
  const l = Math.min(a.length, b.length) + 1;
  let numA = 0;
  let numB = 0;
  for (let i = 0; i < l; i++) {
    const charA = a.charCodeAt(i) || 0;
    const charB = b.charCodeAt(i) || 0;
    const isNumA = charA >= CHAR0 && charA <= CHAR9;
    const isNumB = charB >= CHAR0 && charB <= CHAR9;
    if (isNumA) numA = 10 * numA + charA - CHAR0;
    if (isNumB) numB = 10 * numB + charB - CHAR0;
    if (!isNumA || !isNumB) {
      if (numA !== numB) return numA - numB;
      if (charA !== charB) return charA - charB;
    }
  }
  return numB - numA;
}

export function counterLetter(id: string): AxisLetter {
  return id.charAt(0) === 'x' ? 'y' : 'x';
}

/** axis_ids.getFromId: an axis by id ('x2'), or by letter from a subplot id ('x2y3', 'y') */
export function getAxis(fl: SubplotLayout, id: string, letter?: AxisLetter): SubplotAxis | undefined {
  let i = id.replace(' domain', '');
  if (letter === 'x') i = i.replace(/y[0-9]*/, '');
  else if (letter === 'y') i = i.replace(/x[0-9]*/, '');
  const name = id2name(i);
  return name ? (fl[name] as SubplotAxis | undefined) : undefined;
}

/** axis_ids.list(gd, letter, true): the axes in the subplot lists, x before y */
export function listAxes(fl: SubplotLayout, letter?: AxisLetter): SubplotAxis[] {
  const ids = letter ? fl._subplots[`${letter}axis`] : fl._subplots.xaxis.concat(fl._subplots.yaxis);
  return ids.map((id) => getAxis(fl, id)!).filter(Boolean);
}

/** every axis of the layout, including axes that only exist through `matches` */
export function allAxes(fl: SubplotLayout): SubplotAxis[] {
  return Object.keys(fl)
    .filter((k) => AX_NAME_PATTERN.test(k) && k.charAt(0) !== 'z')
    .map((k) => fl[k] as SubplotAxis)
    .filter((ax) => !!ax && typeof ax === 'object' && typeof ax._id === 'string');
}

// ---------------------------------------------------------------------------
// coercion helpers (lib/coerce.js valTypes)

function isPlainObject(v: unknown): v is Obj {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v);
}
function isArrayLike(v: unknown): v is ArrayLike<unknown> {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}
function enumerated<T>(v: unknown, values: readonly T[], dflt: T): T {
  return values.indexOf(v as T) === -1 ? dflt : (v as T);
}
function bool(v: unknown, dflt: boolean): boolean {
  return v === true || v === false ? v : dflt;
}
function number(v: unknown, dflt: number, min?: number, max?: number): number;
function number(v: unknown, dflt: number | undefined, min?: number, max?: number): number | undefined;
function number(v: unknown, dflt: number | undefined, min?: number, max?: number): number | undefined {
  if (!isNumeric(v) || (min !== undefined && (v as number) < min) || (max !== undefined && (v as number) > max)) return dflt;
  return +(v as number);
}
function integer(v: unknown, dflt: number | undefined, min?: number): number | undefined {
  if ((v as number) % 1 || !isNumeric(v) || (min !== undefined && (v as number) < min)) return dflt;
  return +(v as number);
}
/** info_array of two numbers in [0, 1] (domains) */
function fractionPair(v: unknown, dflt: readonly [number, number]): [number, number] {
  if (!isArrayLike(v)) return [dflt[0], dflt[1]];
  return [number(v[0], dflt[0], 0, 1), number(v[1], dflt[1], 0, 1)];
}
const AUTOMARGIN_FLAGS = ['height', 'width', 'left', 'right', 'top', 'bottom'];
/** flaglist with extras [true, false] (axis automargin) */
function automarginFlags(v: unknown, dflt: boolean | string): boolean | string {
  if (v === true || v === false) return v;
  if (typeof v !== 'string') return dflt;
  const parts = v.split('+').filter((p, i, all) => AUTOMARGIN_FLAGS.includes(p) && all.indexOf(p) === i);
  return parts.length ? parts.join('+') : dflt;
}
function pushUnique<T>(list: T[], v: T) {
  if (v !== undefined && v !== null && list.indexOf(v) === -1) list.push(v);
}
/** Lib.coerce2's test: the input is neither undefined nor null */
const given = (v: unknown) => v !== undefined && v !== null;
const TICKMODES = ['auto', 'linear', 'array', 'sync'] as const;
const RANGEMODES = ['normal', 'tozero', 'nonnegative'] as const;

// ---------------------------------------------------------------------------
// traces

/** trace types whose base plot module is cartesian (they coerce xaxis / yaxis) */
const CARTESIAN_TRACES = new Set([
  'bar', 'box', 'candlestick', 'carpet', 'contour', 'contourcarpet', 'funnel', 'heatmap', 'histogram', 'histogram2d',
  'histogram2dcontour', 'image', 'ohlc', 'quiver', 'scatter', 'scattercarpet', 'scattergl', 'violin', 'waterfall',
]);
/** every other registered trace type (the 'type' enumeration; anything unknown becomes 'scatter') */
const OTHER_TRACES = new Set([
  'barpolar', 'choropleth', 'choroplethmap', 'cone', 'densitymap', 'funnelarea', 'icicle', 'indicator', 'isosurface',
  'mesh3d', 'parcats', 'parcoords', 'pie', 'sankey', 'scatter3d', 'scattergeo', 'scattermap', 'scatterpolar',
  'scatterpolargl', 'scattersmith', 'scatterternary', 'splom', 'streamtube', 'sunburst', 'surface', 'table', 'treemap',
  'volume',
]);
/** traceIs(trace, '2dMap'): outside ticks by default */
const MAP_2D = new Set(['heatmap', 'contour', 'histogram2d', 'histogram2dcontour', 'image']);
/** traceIs(trace, 'oriented'): no grid on the position axis by default */
const ORIENTED = new Set(['bar', 'histogram', 'box', 'violin', 'funnel', 'waterfall']);
/** traces whose x / y (and x0 / y0) come from scatter/xy_defaults */
const XY_TRACES = new Set(['scatter', 'scattergl', 'bar', 'funnel', 'waterfall', 'quiver']);
/** traces whose x / y (and x0 / y0) come from heatmap/xyz_defaults */
const XYZ_TRACES = new Set(['heatmap', 'contour']);
/** traces without the 'cartesian' category are left out of the axes' trace lists */
const NOT_CARTESIAN_CATEGORY = new Set(['scattercarpet']);
/** traceIs(trace, 'carpet') among the cartesian ones */
const CARPET_CATEGORY = new Set(['carpet', 'contourcarpet']);

interface TraceRef {
  index: number;
  type: string;
  input: Obj;
  xaxis: string;
  yaxis: string;
  /** the full trace has no data when it is visible: false (only type, name and axis ids are coerced) */
  hasData: boolean;
  /** undefined on invisible traces, like trace.orientation in Plotly's fullData */
  orientation: 'v' | 'h' | undefined;
  /** carpet traces without x (carpet/xy_defaults _cheater) */
  cheater: boolean;
  /** the full trace has cliponaxis: false (only where its module coerces cliponaxis) */
  clipOnAxisFalse: boolean;
}

function traceType(v: unknown): string {
  return typeof v === 'string' && (CARTESIAN_TRACES.has(v) || OTHER_TRACES.has(v)) ? v : 'scatter';
}

/** Lib.minRowLength: the length of a 1-D array, the shortest row of a 2-D one, 0 for anything else */
function minRowLength(v: unknown): number {
  if (!isArrayLike(v)) return 0;
  if (v.length && isArrayLike(v[0])) {
    let len = Infinity;
    for (let i = 0; i < v.length; i++) len = Math.min(len, isArrayLike(v[i]) ? (v[i] as ArrayLike<unknown>).length : 0);
    return len;
  }
  return v.length;
}

/** box defaults getDims: 0 (no data), 1 (1-D) or 2 (2-D, multicategory) */
function dims(v: unknown): number {
  if (!isArrayLike(v) || !v.length) return 0;
  return isArrayLike(v[0]) && (v[0] as ArrayLike<unknown>).length ? 2 : 1;
}

/** box q1 / median / q3 all given (box defaults _hasPreCompStats) */
function hasPreCompStats(type: string, t: Obj): boolean {
  if (type !== 'box') return false;
  const ok = (v: unknown) => isArrayLike(v) && v.length > 0;
  return ok(t.q1) && ok(t.median) && ok(t.q3);
}

/**
 * The trace's orientation (bar / histogram / box / violin / funnel / waterfall
 * defaults). `unsupported` gets a reason for box traces with precomputed stats
 * whose orientation this port doesn't model (2-D positions, ill-defined x + y).
 */
function orientationOf(type: string, t: Obj, unsupported?: () => void): 'v' | 'h' | undefined {
  if (!ORIENTED.has(type)) return undefined;
  if (type === 'box' || type === 'violin') {
    // box handleSampleDefaults: the orientation default comes from the data's dimensions
    const xDims = dims(t.x);
    const yDims = dims(t.y);
    let dflt: 'v' | 'h' = 'v';
    if (hasPreCompStats(type, t)) {
      const key = `${xDims}${yDims}`;
      if (key === '00') {
        // Lib.validate: x0 / y0 are 'any' (valid unless undefined), dx / dy numbers
        const setInX = t.x0 !== undefined || isNumeric(t.dx);
        const setInY = t.y0 !== undefined || isNumeric(t.dy);
        dflt = setInY && !setInX ? 'h' : 'v';
      } else if (key === '10') dflt = 'v';
      else if (key === '01') dflt = 'h';
      else unsupported?.();
    } else if (yDims > 0) dflt = 'v';
    else if (xDims > 0) dflt = 'h';
    return t.orientation === 'v' || t.orientation === 'h' ? t.orientation : dflt;
  }
  if (type === 'histogram') {
    // histogram coerces orientation from the coerced arrays ([] counts) before its length check
    const x = isArrayLike(t.x);
    const y = isArrayLike(t.y);
    return t.orientation === 'v' || t.orientation === 'h' ? t.orientation : y && !x ? 'h' : 'v';
  }
  // bar / funnel / waterfall: no length makes the trace invisible before orientation is coerced
  if (!xyLength(t)) return undefined;
  if (t.orientation === 'v' || t.orientation === 'h') return t.orientation;
  const x = isArrayLike(t.x);
  const y = isArrayLike(t.y);
  if (type === 'funnel') return y && !x ? 'v' : 'h';
  return x && !y ? 'h' : 'v';
}

/** scatter/xy_defaults: the trace length (0 makes the trace invisible) */
function xyLength(t: Obj): number {
  const x = isArrayLike(t.x) ? t.x : undefined;
  const y = isArrayLike(t.y) ? t.y : undefined;
  if (x) return y ? Math.min(minRowLength(x), minRowLength(y)) : minRowLength(x);
  return y ? minRowLength(y) : 0;
}

const TEXTPOSITIONS = ['inside', 'outside', 'auto', 'none'];

/**
 * The full trace has cliponaxis: false. Only some modules coerce it: scatter
 * with markers or text (scatter/defaults), bar / funnel / waterfall /
 * histogram when their text is shown (bar/defaults handleText). scattergl,
 * heatmap and the rest have no cliponaxis, and invisible traces have none.
 */
function clipOnAxisFalse(type: string, t: Obj): boolean {
  if (t.visible === false || t.cliponaxis !== false) return false;
  if (type === 'scatter') {
    const len = xyLength(t);
    if (!len) return false;
    // scatter/stack_defaults: stackgroup is a string (numbers are stringified)
    const stacked = (typeof t.stackgroup === 'string' && t.stackgroup !== '') || typeof t.stackgroup === 'number';
    let mode = !stacked && len < 20 ? 'lines+markers' : 'lines';
    if (t.mode === 'none') mode = 'none';
    else if (typeof t.mode === 'string') {
      const parts = t.mode.split('+').filter((p: string, i: number, all: string[]) => ['lines', 'markers', 'text'].includes(p) && all.indexOf(p) === i);
      if (parts.length) mode = parts.join('+');
    }
    return mode.includes('markers') || mode.includes('text');
  }
  if (type === 'bar' || type === 'funnel' || type === 'waterfall' || type === 'histogram') {
    // histogram coerces cliponaxis before it checks its length
    if (type !== 'histogram' && !xyLength(t)) return false;
    const tp = t.textposition;
    if (isArrayLike(tp)) {
      // arrayOk (not histogram): an Array shows text; a typed array is no textposition handleText knows
      return type === 'histogram' || Array.isArray(tp);
    }
    return (TEXTPOSITIONS.includes(tp) ? tp : 'auto') !== 'none';
  }
  return false;
}

/** plot_api/helpers.js cleanData: trace axis ids go through cleanId ('x1' -> 'x', 'y02' -> 'y2'), then the subplotid coercion */
export function traceAxisId(v: unknown, letter: AxisLetter): string {
  const id = v ? cleanId(v, letter) : v;
  return typeof id === 'string' && SUBPLOT_ID[letter].test(id) ? id : letter;
}

function scanTraces(data: readonly unknown[], unsupported: string[]): TraceRef[] {
  const out: TraceRef[] = [];
  for (let i = 0; i < data.length; i++) {
    const t = isPlainObject(data[i]) ? (data[i] as Obj) : {};
    const type = traceType(t.type);
    if (!CARTESIAN_TRACES.has(type)) continue;
    const hasData = t.visible !== false;
    // ohlc / candlestick request a range slider on their x axis (layout._requestRangeslider):
    // the slider makes y fixedrange and sets _counterDomainMin / Max, which are not modelled
    if (hasData && (type === 'ohlc' || type === 'candlestick')) unsupported.push(`data[${i}]: ${type} (requests a range slider)`);
    out.push({
      index: i,
      type,
      input: t,
      xaxis: traceAxisId(t.xaxis, 'x'),
      yaxis: traceAxisId(t.yaxis, 'y'),
      hasData,
      orientation: hasData ? orientationOf(type, t, () => unsupported.push(`data[${i}]: box with precomputed stats and 2-D or x + y positions`)) : undefined,
      cheater: type === 'carpet' && hasData && !isArrayLike(t.x),
      clipOnAxisFalse: clipOnAxisFalse(type, t),
    });
  }
  return out;
}

/** plots.supplyTraceDefaults name default (the 'name' string coercion) */
function traceName(t: TraceRef): string {
  const n = t.input.name;
  if (typeof n === 'string') return n;
  if (typeof n === 'number') return String(n);
  return `trace ${t.index}`;
}

// ---------------------------------------------------------------------------
// input clean-up (plot_api/helpers.js cleanLayout)

/**
 * The cartesian parts of cleanLayout, which Plotly applies to the user's
 * layout (in place) before anything else: xaxis1 / yaxis1 -> xaxis / yaxis,
 * anchor and overlaying through cleanId ('y1' -> 'y'), the old isdate /
 * islog axis types, autorange 'tozero' / 'withzero' -> autorange true with
 * rangemode 'tozero', and insiderange drops range. Returns the input itself
 * when nothing changes, else a shallow copy (changed axis containers copied);
 * the input is never mutated.
 */
function cleanLayout(layoutIn: Obj): Obj {
  let out = layoutIn;
  const own = () => (out === layoutIn ? (out = { ...layoutIn }) : out);
  for (const letter of ['x', 'y']) {
    const one = `${letter}axis1`;
    if (layoutIn[one]) {
      const o = own();
      if (!o[`${letter}axis`]) o[`${letter}axis`] = o[one];
      delete o[one];
    }
  }
  for (const key of Object.keys(out)) {
    if (!ATTR_REGEX.test(key)) continue;
    const ax = out[key];
    if (!isPlainObject(ax)) continue;
    let axOut = ax;
    const ownAx = () => {
      if (axOut === ax) own()[key] = axOut = { ...ax };
      return axOut;
    };
    if (ax.anchor && ax.anchor !== 'free') {
      const id = cleanId(ax.anchor);
      if (id !== ax.anchor) ownAx().anchor = id;
    }
    if (ax.overlaying) {
      const id = cleanId(ax.overlaying);
      if (id !== ax.overlaying) ownAx().overlaying = id;
    }
    if (!ax.type) {
      const type = ax.isdate ? 'date' : ax.islog ? 'log' : ax.isdate === false && ax.islog === false ? 'linear' : undefined;
      if (type) ownAx().type = type;
    }
    if (ax.autorange === 'withzero' || ax.autorange === 'tozero') {
      ownAx().autorange = true;
      axOut.rangemode = 'tozero';
    }
    if (ax.insiderange && 'range' in ax) delete ownAx().range;
  }
  return out;
}

// ---------------------------------------------------------------------------
// layout.grid (components/grid/index.js)

const GRID_XSIDES = ['bottom', 'bottom plot', 'top plot', 'top'] as const;
const GRID_YSIDES = ['left', 'left plot', 'right plot', 'right'] as const;

/** grid sizeDefaults: the shape and cell domains (before the traces are known) */
function gridSizeDefaults(layoutIn: Obj): FullGrid | null {
  const gridIn: Obj = isPlainObject(layoutIn.grid) ? layoutIn.grid : {};
  const xAxes = Array.isArray(gridIn.xaxes) ? gridIn.xaxes : undefined;
  const yAxes = Array.isArray(gridIn.yaxes) ? gridIn.yaxes : undefined;
  if (!layoutIn.grid && !xAxes && !yAxes) return null;

  let hasSubplotGrid = Array.isArray(gridIn.subplots) && Array.isArray(gridIn.subplots[0]);
  const hasXaxes = Array.isArray(xAxes);
  const hasYaxes = Array.isArray(yAxes);
  let dfltRows: number | undefined;
  let dfltColumns: number | undefined;
  if (hasSubplotGrid) {
    dfltRows = gridIn.subplots.length;
    dfltColumns = gridIn.subplots[0].length;
  } else {
    if (hasYaxes) dfltRows = yAxes!.length;
    if (hasXaxes) dfltColumns = xAxes!.length;
  }
  const rows = integer(gridIn.rows, dfltRows, 1);
  const columns = integer(gridIn.columns, dfltColumns, 1);
  if (rows === undefined || columns === undefined || !(rows * columns > 1)) return null;

  let pattern: FullGrid['pattern'];
  if (!hasSubplotGrid && !hasXaxes && !hasYaxes) {
    pattern = enumerated(gridIn.pattern, ['independent', 'coupled'] as const, 'coupled');
    if (pattern === 'independent') hasSubplotGrid = true;
  }
  const roworder = enumerated(gridIn.roworder, ['top to bottom', 'bottom to top'] as const, 'top to bottom');
  const reversed = roworder === 'top to bottom';
  const domainIn: Obj = isPlainObject(gridIn.domain) ? gridIn.domain : {};

  const fill = (letter: AxisLetter, dfltGap: number, len: number, rev?: boolean) => {
    const gap = number(gridIn[`${letter}gap`], dfltGap, 0, 1);
    const domain = fractionPair(domainIn[letter], [0, 1]);
    const out: [number, number][] = new Array(len);
    const start = domain[0];
    const step = (domain[1] - start) / (len - gap);
    const cellDomain = step * (1 - gap);
    for (let i = 0; i < len; i++) {
      const cellStart = start + step * i;
      out[rev ? len - 1 - i : i] = [cellStart, cellStart + cellDomain];
    }
    return { gap, domain, out };
  };
  const fx = fill('x', hasSubplotGrid ? 0.2 : 0.1, columns);
  const fy = fill('y', hasSubplotGrid ? 0.3 : 0.1, rows, reversed);
  const grid: FullGrid = {
    rows,
    columns,
    roworder,
    xgap: fx.gap,
    ygap: fy.gap,
    domain: { x: fx.domain, y: fy.domain },
    xside: enumerated(gridIn.xside, GRID_XSIDES, 'bottom plot'),
    yside: enumerated(gridIn.yside, GRID_YSIDES, 'left plot'),
    _domains: { x: fx.out, y: fy.out },
    _axisMap: {},
    _anchors: {},
    _hasSubplotGrid: hasSubplotGrid,
  };
  if (pattern) grid.pattern = pattern;
  return grid;
}

/** grid contentDefaults: which axes / subplots sit in which cells, and their default anchors */
function gridContentDefaults(layoutIn: Obj, grid: FullGrid, subplots: SubplotLayout['_subplots']) {
  const gridIn: Obj = isPlainObject(layoutIn.grid) ? layoutIn.grid : {};
  const { rows, columns } = grid;
  const useDefaultSubplots = grid.pattern === 'independent';
  const axisMap: Record<string, number> = (grid._axisMap = {});
  let subplotsOut: string[][] = [];

  if (grid._hasSubplotGrid) {
    const subplotsIn: unknown[] = Array.isArray(gridIn.subplots) ? gridIn.subplots : [];
    subplotsOut = grid.subplots = new Array(rows);
    let index = 1;
    for (let i = 0; i < rows; i++) {
      const rowOut: string[] = (subplotsOut[i] = new Array(columns));
      const rowIn = Array.isArray(subplotsIn[i]) ? (subplotsIn[i] as unknown[]) : [];
      for (let j = 0; j < columns; j++) {
        let subplotId: unknown;
        if (useDefaultSubplots) {
          subplotId = index === 1 ? 'xy' : `x${index}y${index}`;
          index++;
        } else subplotId = rowIn[j];
        rowOut[j] = '';
        if (typeof subplotId === 'string' && XY_REGEX.test(subplotId) && subplots.cartesian.indexOf(subplotId) !== -1) {
          const yPos = subplotId.indexOf('y');
          const xId = subplotId.slice(0, yPos);
          const yId = subplotId.slice(yPos);
          if ((axisMap[xId] !== undefined && axisMap[xId] !== j) || (axisMap[yId] !== undefined && axisMap[yId] !== i)) continue;
          rowOut[j] = subplotId;
          axisMap[xId] = j;
          axisMap[yId] = i;
        }
      }
    }
  } else {
    const fillGridAxes = (axesIn: unknown, allowed: string[], len: number, letter: AxisLetter) => {
      const out: string[] = new Array(len);
      const fillOne = (i: number, axisId: unknown) => {
        if (typeof axisId === 'string' && ID_REGEX[letter].test(axisId) && allowed.indexOf(axisId) !== -1 && axisMap[axisId] === undefined) {
          out[i] = axisId;
          axisMap[axisId] = i;
        } else out[i] = '';
      };
      if (Array.isArray(axesIn)) for (let i = 0; i < len; i++) fillOne(i, axesIn[i]);
      else {
        fillOne(0, letter);
        for (let i = 1; i < len; i++) fillOne(i, letter + (i + 1));
      }
      return out;
    };
    grid.xaxes = fillGridAxes(gridIn.xaxes, subplots.xaxis, columns, 'x');
    grid.yaxes = fillGridAxes(gridIn.yaxes, subplots.yaxis, rows, 'y');
  }

  const anchors: Record<string, string> = (grid._anchors = {});
  const reversed = grid.roworder === 'top to bottom';
  for (const axisId in axisMap) {
    const letter = axisId.charAt(0) as AxisLetter;
    const side: string = letter === 'x' ? grid.xside : grid.yside;
    let i0: number;
    let inc: number;
    let iFinal: number;
    if (side.length < 8) {
      // grid edge ('bottom', 'left', ...): free axes, there may be no subplot there
      anchors[axisId] = 'free';
    } else if (letter === 'x') {
      if ((side.charAt(0) === 't') === reversed) {
        i0 = 0;
        inc = 1;
        iFinal = rows;
      } else {
        i0 = rows - 1;
        inc = -1;
        iFinal = -1;
      }
      if (grid._hasSubplotGrid) {
        const column = axisMap[axisId];
        for (let i = i0; i !== iFinal; i += inc) {
          const subplotId = subplotsOut[i][column];
          if (!subplotId) continue;
          const yPos = subplotId.indexOf('y');
          if (subplotId.slice(0, yPos) === axisId) {
            anchors[axisId] = subplotId.slice(yPos);
            break;
          }
        }
      } else {
        for (let i = i0; i !== iFinal; i += inc) {
          const yId = grid.yaxes![i];
          if (subplots.cartesian.indexOf(axisId + yId) !== -1) {
            anchors[axisId] = yId;
            break;
          }
        }
      }
    } else {
      if (side.charAt(0) === 'l') {
        i0 = 0;
        inc = 1;
        iFinal = columns;
      } else {
        i0 = columns - 1;
        inc = -1;
        iFinal = -1;
      }
      if (grid._hasSubplotGrid) {
        const row = axisMap[axisId];
        for (let i = i0; i !== iFinal; i += inc) {
          const subplotId = subplotsOut[row][i];
          if (!subplotId) continue;
          const yPos = subplotId.indexOf('y');
          if (subplotId.slice(yPos) === axisId) {
            anchors[axisId] = subplotId.slice(0, yPos);
            break;
          }
        }
      } else {
        for (let i = i0; i !== iFinal; i += inc) {
          const xId = grid.xaxes![i];
          if (subplots.cartesian.indexOf(xId + axisId) !== -1) {
            anchors[axisId] = xId;
            break;
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// subplot lists

/**
 * include_components.js: annotations / selections / shapes / images (in
 * component registration order) referencing axes add them. Returns whether
 * any item referenced a cartesian axis (that makes the figure cartesian).
 */
function includeComponents(layoutIn: Obj, subplots: SubplotLayout['_subplots']): boolean {
  let any = false;
  for (const name of ['annotations', 'selections', 'shapes', 'images']) {
    const array = layoutIn[name];
    if (!Array.isArray(array)) continue;
    for (const item of array) {
      if (!isPlainObject(item)) continue;
      const xref = cleanId(item.xref, 'x', false);
      const yref = cleanId(item.yref, 'y', false);
      const hasXref = !!xref && ID_REGEX.x.test(xref);
      const hasYref = !!yref && ID_REGEX.y.test(yref);
      if (!hasXref && !hasYref) continue;
      any = true;
      let newAxis = false;
      if (hasXref && subplots.xaxis.indexOf(xref!) === -1) {
        subplots.xaxis.push(xref!);
        newAxis = true;
      }
      if (hasYref && subplots.yaxis.indexOf(yref!) === -1) {
        subplots.yaxis.push(yref!);
        newAxis = true;
      }
      // a subplot only when the item references both axes and adds an axis
      if (newAxis && hasXref && hasYref) subplots.cartesian.push(xref! + yref!);
    }
  }
  return any;
}

/**
 * annotations / shapes calcAutorange: visible items with a data reference (an
 * axis id; not 'paper' or '<id> domain') add their extremes to that axis'
 * autorange, when the figure has traces. Component extremes are not modelled,
 * so such an item on an autoranged axis is flagged. A missing or invalid ref
 * is coerceRef's default, the first axis of that letter.
 */
function flagComponentExtremes(fl: SubplotLayout, layoutIn: Obj, nTraces: number, unsupported: string[]) {
  if (!nTraces) return;
  for (const name of ['annotations', 'shapes']) {
    const array = layoutIn[name];
    if (!Array.isArray(array)) continue;
    array.forEach((item: unknown, i: number) => {
      if (!isPlainObject(item)) return;
      // annotations: boolean visible; shapes: true / false / 'legendonly' (filterVisible keeps true only)
      const vis = item.visible;
      if (vis === false || (name === 'shapes' && vis === 'legendonly')) return;
      for (const letter of ['x', 'y'] as const) {
        const ids = fl._subplots[`${letter}axis`];
        const ref = item[letter + 'ref'];
        const refs: unknown[] = Array.isArray(ref) ? ref : [ref];
        for (const r of refs) {
          let id: string | undefined;
          if (typeof r === 'string' && ids.includes(r)) id = r;
          else if (r === 'paper' || (typeof r === 'string' && r.endsWith(' domain') && ids.includes(r.slice(0, -7)))) id = undefined;
          else if (!Array.isArray(ref)) id = ids[0];
          const ax = id ? getAxis(fl, id) : undefined;
          if (ax && ax.autorange) {
            unsupported.push(`${name}[${i}].${letter}ref: ${id} autorange extremes`);
            return;
          }
        }
      }
    });
  }
}

/**
 * cartesian finalizeSubplots: every axis gets a subplot; no subplots at all ->
 * one from the layout's lowest axes. (Plotly pushes the subplot of an axis
 * without one twice, because its spSVG and spAll are the same array, which
 * leaves duplicate ids in _subplots.cartesian, _counterAxes and _subplotsWith;
 * we keep one.)
 */
function finalizeSubplots(layoutIn: Obj, subplots: SubplotLayout['_subplots']) {
  const { xaxis: xList, yaxis: yList, cartesian: spAll } = subplots;
  const allX: Record<string, 1> = {};
  const allY: Record<string, 1> = {};
  for (const sp of spAll) {
    const parts = sp.split('y');
    allX[parts[0]] = 1;
    allY['y' + parts[1]] = 1;
  }
  for (let i = 0; i < xList.length; i++) {
    const xi = xList[i];
    if (allX[xi]) continue;
    let yi = (layoutIn[id2name(xi)!] || {}).anchor;
    if (!ID_REGEX.y.test(yi)) yi = 'y';
    spAll.push(xi + yi);
    if (!allY[yi]) {
      allY[yi] = 1;
      pushUnique(yList, yi);
    }
  }
  for (let i = 0; i < yList.length; i++) {
    const yi = yList[i];
    if (allY[yi]) continue;
    let xi = (layoutIn[id2name(yi)!] || {}).anchor;
    if (!ID_REGEX.x.test(xi)) xi = 'x';
    spAll.push(xi + yi);
    if (!allX[xi]) {
      allX[xi] = 1;
      pushUnique(xList, xi);
    }
  }
  if (!spAll.length) {
    let xi = '';
    let yi = '';
    for (const ki in layoutIn) {
      if (!ATTR_REGEX.test(ki)) continue;
      if (ki.charAt(0) === 'x') {
        if (!xi || +ki.slice(5) < +xi.slice(5)) xi = ki;
      } else if (!yi || +ki.slice(5) < +yi.slice(5)) yi = ki;
    }
    const xId = xi ? name2id(xi)! : 'x';
    const yId = yi ? name2id(yi)! : 'y';
    xList.push(xId);
    yList.push(yId);
    spAll.push(xId + yId);
  }
}

// ---------------------------------------------------------------------------
// axis defaults

interface AxisContext {
  layoutIn: Obj;
  measured: { width: number; height: number };
  tokens: ThemeTokens | null;
  categories: Record<string, CategoryList>;
  unsupported: string[];
}

const AXIS_TYPES = ['-', 'linear', 'log', 'date', 'category', 'multicategory'];

/** type_defaults + axis_autotype for any axis id (axistype.ts resolveAxisType does the autotype) */
function axisTypeOf(ctx: AxisContext, axName: string, axIn: Obj, letter: AxisLetter, traces: TraceRef[]): AxisType {
  const explicit = AXIS_TYPES.includes(axIn.type) ? (axIn.type as string) : '-';
  let type: string = explicit;
  if (explicit === '-') type = autoType(ctx, axIn, letter, traces);
  if (type === 'multicategory') {
    ctx.unsupported.push(`${axName}.type: multicategory`);
    return 'linear';
  }
  return type === 'date' || type === 'log' || type === 'category' ? type : 'linear';
}

/** heatmap / contour (xyz_defaults): z is a non-empty array, else they return before coercing x / y */
function hasZ(t: TraceRef): boolean {
  return isArrayLike(t.input.z) && t.input.z.length > 0;
}

/**
 * A data array of the full trace (coerced data_array: only arrays survive;
 * nothing on invisible traces, nor x / y of a heatmap / contour without z).
 */
function fullArray(t: TraceRef, key: string): ArrayLike<unknown> | undefined {
  const v = t.input[key];
  if (!t.hasData || !isArrayLike(v)) return undefined;
  if (XYZ_TRACES.has(t.type) && !hasZ(t)) return undefined;
  return v;
}

/**
 * x0 / y0 of the full trace, where the trace module coerces it: scatter-like
 * traces (scatter/xy_defaults) only without an array for that letter and with
 * one for the other; heatmap / contour only with a non-empty 2-D z;
 * histograms, ohlc, carpet ... have none. box / violin / image keep the input.
 */
function fullX0(t: TraceRef, letter: AxisLetter): unknown {
  if (!t.hasData) return undefined;
  const key = letter + '0';
  if (XY_TRACES.has(t.type)) {
    const other = letter === 'x' ? 'y' : 'x';
    return !isArrayLike(t.input[letter]) && isArrayLike(t.input[other]) ? t.input[key] : undefined;
  }
  if (XYZ_TRACES.has(t.type)) return hasZ(t) && isArrayLike((t.input.z as ArrayLike<unknown>)[0]) ? t.input[key] : undefined;
  return t.type === 'box' || t.type === 'violin' || t.type === 'image' ? t.input[key] : undefined;
}

/**
 * box / violin traces without coordinates on their position axis are
 * positioned by name. Invisible traces have neither orientation nor
 * coordinates in fullData, so they count on their x axis.
 */
function isBoxWithoutPositionCoords(t: TraceRef, letter: AxisLetter): boolean {
  const posLetter = t.orientation === 'h' ? 'y' : 'x';
  return (
    (t.type === 'box' || t.type === 'violin') &&
    letter === posLetter &&
    fullArray(t, posLetter) === undefined &&
    (!t.hasData || t.input[posLetter + '0'] === undefined)
  );
}

function autoType(ctx: AxisContext, axIn: Obj, letter: AxisLetter, traces: TraceRef[]): string {
  // type_defaults getFirstNonEmptyTrace
  let d0: TraceRef | undefined;
  for (const t of traces) {
    if (isBoxWithoutPositionCoords(t, letter)) {
      d0 = t;
      break;
    }
    if (!t.hasData) continue;
    // x0 / y0 only exist on the full trace when it has no array for that letter
    const arr = fullArray(t, letter);
    if (arr ? arr.length > 0 : fullX0(t, letter)) {
      d0 = t;
      break;
    }
  }
  if (!d0) return '-';
  // the count axis of a histogram is linear
  if (d0.type === 'histogram' && letter === (d0.orientation === 'h' ? 'x' : 'y')) return 'linear';
  let values: unknown;
  if (isBoxWithoutPositionCoords(d0, letter)) {
    // every box / violin on the axis: its first position, else its name
    const posLetter = d0.orientation === 'h' ? 'y' : 'x';
    const positions: unknown[] = [];
    for (const t of traces) {
      if (t.type !== 'box' && t.type !== 'violin') continue;
      const p = fullArray(t, posLetter);
      positions.push(p !== undefined ? p[0] : traceName(t));
    }
    values = positions;
  } else {
    values = fullArray(d0, letter) ?? [fullX0(d0, letter)];
  }
  const atn = (v: unknown) => (v === 'strict' || v === 'convert types' ? v : undefined);
  const autotypenumbers = atn(axIn.autotypenumbers) ?? atn(ctx.layoutIn.autotypenumbers) ?? 'convert types';
  const kind = resolveAxisType(letter, [{ [letter]: values }], { [`${letter}axis`]: { autotypenumbers } });
  return kind === 'other' ? 'multicategory' : kind;
}

const AUTORANGE_VALUES: readonly (boolean | string)[] = [true, false, 'reversed', 'min reversed', 'max reversed', 'min', 'max'];
const MIN_MAX_AUTORANGE = ['min', 'max', 'min reversed', 'max reversed'];
/** numerical.js FP_SAFE */
const FP_SAFE = Number.MAX_VALUE * 1e-4;

/** set_convert dfltRange (x [-1, 6], y [-1, 4], dates 2000-2001), in linearized units */
function defaultRange(type: AxisType, letter: AxisLetter): [number, number] {
  if (type === 'date') return [dateTime2ms('2000-01-01'), dateTime2ms('2001-01-01')];
  return letter === 'x' ? [-1, 6] : [-1, 4];
}

/** an input range end in linearized units (NaN when it isn't one); date strings / ms on date axes, numbers elsewhere */
function rangeEndL(v: unknown, type: AxisType): number {
  if (type === 'date') return v === null || v === undefined ? NaN : dateTime2ms(v as string | number);
  return isNumeric(v) ? +(v as number) : NaN;
}

interface RangeDefaults {
  autorange: boolean | string;
  range: [number, number];
}

/**
 * range_defaults.js with set_convert getAutorangeDflt / cleanRange: the
 * autorange and the (pre-autorange) range of an axis. A range with one null
 * end defaults autorange to 'min' / 'max' (partial autorange); invalid
 * combinations (both ends null, a null end with autorange true / 'reversed',
 * 'min' with a given start, ...) become autorange true. cleanRange fills a bad
 * end from the good one (x0.1 / x10), splits equal ends and falls back to the
 * default range.
 */
function rangeDefaults(axIn: Obj, type: AxisType, letter: AxisLetter, reverseDflt: boolean, rangemode: string): RangeDefaults {
  // info_array of two 'any' items: undefined items are dropped
  let range: unknown[] | undefined;
  if (isArrayLike(axIn.range)) {
    range = [];
    for (let i = 0; i < 2; i++) if (axIn.range[i] !== undefined) range[i] = axIn.range[i];
  }
  const validNullOk = (r: unknown[] | undefined) =>
    !!r && r.length === 2 && (r[0] === null || Number.isFinite(rangeEndL(r[0], type))) && (r[1] === null || Number.isFinite(rangeEndL(r[1], type)));
  // getAutorangeDflt
  let autorangeDflt: boolean | string = !validNullOk(range);
  if (autorangeDflt && reverseDflt) autorangeDflt = 'reversed';
  else if (range) {
    if (range[0] === null && range[1] === null) autorangeDflt = true;
    else if (range[0] === null && range[1] !== null) autorangeDflt = 'min';
    else if (range[0] !== null && range[1] === null) autorangeDflt = 'max';
  }
  let autorange = enumerated(axIn.autorange, AUTORANGE_VALUES, autorangeDflt);
  if (
    range &&
    ((range[0] === null && range[1] === null) ||
      ((range[0] === null || range[1] === null) && (autorange === 'reversed' || autorange === true)) ||
      (range[0] !== null && (autorange === 'min' || autorange === 'max reversed')) ||
      (range[1] !== null && (autorange === 'max' || autorange === 'min reversed')))
  ) {
    // an invalid partial range: drop it and autorange (no reversed default)
    range = undefined;
    autorange = true;
  }

  // cleanRange (rangemode only exists on autoranged linear axes)
  const dflt = defaultRange(type, letter);
  if (autorange && type === 'linear' && (rangemode === 'tozero' || rangemode === 'nonnegative')) dflt[0] = 0;
  if (!range || range.length !== 2) return { autorange, range: dflt };
  const nullRange = range[0] === null || range[1] === null;
  let out: [number, number];
  if (type === 'date') {
    // a fixed date range goes through Lib.cleanDate first: numbers (and Date
    // objects) are epoch ms read in local time, so 2015 is 2015 ms after 1970,
    // not the year; then every end must pass Lib.isDateTime (no ms strings)
    const end = (v: unknown) => libDateTime2ms(autorange ? v : cleanDate(v, undefined));
    out = [end(range[0]), end(range[1])];
  } else out = [rangeEndL(range[0], type), rangeEndL(range[1], type)];
  for (let i = 0; i < 2; i++) {
    if (type === 'date') {
      if (!Number.isFinite(out[i])) return { autorange, range: dflt };
      if (out[0] === out[1]) {
        // split by +/- 1 second
        const c = Math.min(Math.max(out[0], MIN_MS + 1000), MAX_MS - 1000);
        return { autorange, range: [c - 1000, c + 1000] };
      }
      continue;
    }
    if (!Number.isFinite(out[i])) {
      if (!nullRange && Number.isFinite(out[1 - i])) out[i] = out[1 - i] * (i ? 10 : 0.1);
      else return { autorange, range: dflt };
    }
    if (out[i] < -FP_SAFE) out[i] = -FP_SAFE;
    else if (out[i] > FP_SAFE) out[i] = FP_SAFE;
    if (out[0] === out[1]) {
      // split by 1 or 1ppm, whichever is bigger
      const inc = Math.max(1, Math.abs(out[0] * 1e-6));
      out[0] -= inc;
      out[1] += inc;
    }
  }
  return { autorange, range: out };
}

interface AxisOptions {
  outerTicks: boolean;
  noGrid: boolean;
  visibleDflt: boolean;
  reverseDflt: boolean;
  traceIndices: number[];
}

/**
 * One full axis: defaults.ts' per-axis defaults (run through
 * supplyLayoutDefaults with this axis in the x or y slot), then the
 * attributes it doesn't cover (visible, mirror, grid defaults of oriented
 * traces, reversed default, uirevision).
 */
function axisDefaults(ctx: AxisContext, axName: string, axId: string, axIn: Obj, type: AxisType, o: AxisOptions): SubplotAxis {
  const letter = axId.charAt(0) as AxisLetter;
  // the input layout with this axis in the x or y slot (a prototype view: no copy of every axis per axis)
  const remap: Obj = Object.create(ctx.layoutIn);
  remap.xaxis = undefined;
  remap.yaxis = undefined;
  remap[`${letter}axis`] = axIn;
  const list = ctx.categories[axId];
  const base = supplyLayoutDefaults(remap, ctx.measured, ctx.tokens, { x: type, y: type }, o.outerTicks, list ? { [letter]: list } : {});
  const ax = (letter === 'x' ? base.xaxis : base.yaxis) as unknown as SubplotAxis;
  ax._id = axId;
  ax._name = axName;
  ax._attr = axName;
  ax._input = axIn;
  ax._traceIndices = o.traceIndices;
  ax._subplotsWith = [];
  ax._counterAxes = [];
  ax._mainAxis = null;
  ax._anchorAxis = null;
  ax._matchGroup = null;
  ax._constraintGroup = null;
  ax._padStart = 0;
  ax._padEnd = 0;
  ax._lw = 1;
  ax._mainLinePosition = 0;
  ax._mainMirrorPosition = null;
  ax._linepositions = {};
  ax._shift = 0;
  ax.uirevision = axIn.uirevision !== undefined ? axIn.uirevision : ctx.layoutIn.uirevision;
  ax.visible = bool(axIn.visible, !o.visibleDflt);

  // range_defaults: rangemode (an enumeration) only on axes that are autoranged and linear
  const rangemode = enumerated(axIn.rangemode, RANGEMODES, 'normal');
  const rd = rangeDefaults(axIn, type, letter, o.reverseDflt, rangemode);
  ax.autorange = rd.autorange as SubplotAxis['autorange'];
  ax.range = rd.range;
  ax._rangemodeCoerced = !!rd.autorange && type === 'linear';
  ax.rangemode = ax._rangemodeCoerced ? rangemode : 'normal';
  if (MIN_MAX_AUTORANGE.includes(rd.autorange as string)) {
    ctx.unsupported.push(axIn.autorange === rd.autorange ? `${axName}.autorange: ${rd.autorange}` : `${axName}.range: partial (autorange ${rd.autorange})`);
  }
  for (const k of ['rangebreaks', 'autorangeoptions', 'minallowed', 'maxallowed', 'insiderange']) {
    if (axIn[k] !== undefined && axIn[k] !== null && !(Array.isArray(axIn[k]) && !axIn[k].length)) ctx.unsupported.push(`${axName}.${k}`);
  }
  // inside tick labels pad the counter axes' autorange by their measured size
  if (typeof axIn.ticklabelposition === 'string' && axIn.ticklabelposition.includes('inside')) ctx.unsupported.push(`${axName}.ticklabelposition: ${axIn.ticklabelposition}`);
  if (letter === 'x') {
    const rs = axIn.rangeslider;
    if (rs && (!isPlainObject(rs) || rs.visible !== false)) ctx.unsupported.push(`${axName}.rangeslider`);
    const sel = axIn.rangeselector;
    if (type === 'date' && isPlainObject(sel) && (sel.visible === true || (sel.visible !== false && Array.isArray(sel.buttons) && sel.buttons.length > 0))) {
      ctx.unsupported.push(`${axName}.rangeselector`);
    }
  }

  if (!ax.visible) {
    // axis_defaults stops before titles, ticks, lines and grids
    ax.showline = false;
    ax.linewidth = 1;
    ax.ticks = '';
    // (tick_value_defaults never runs: no tickmode, whatever the base defaults carry)
    delete ax.tickmode;
    ax.showticklabels = false;
    ax.showgrid = false;
    ax.zeroline = false;
    ax.title = { ...ax.title, text: '' };
    return ax;
  }
  // tick_value_defaults: the tickmode default follows the tick inputs; an
  // overlaying (non-categorical) axis defaults to 'sync', which we do not
  // draw yet. position_defaults turns a 'sync' on an axis that does not
  // overlay (after validating the overlaying input) back into 'auto', and
  // flagging a resolved 'sync' happens there (positionDefaults' caller).
  {
    const tv = axIn.tickvals;
    const categorical = type === 'category'; // (no multicategory axes here)
    const tmDflt = Array.isArray(tv) || ArrayBuffer.isView(tv) ? 'array' : axIn.dtick ? 'linear' : axIn.overlaying && !categorical ? 'sync' : 'auto';
    let tm = enumerated(axIn.tickmode, TICKMODES, tmDflt);
    if (tm === 'array' && !(Array.isArray(tv) || ArrayBuffer.isView(tv))) tm = 'auto';
    ax.tickmode = tm;
  }
  // tick_mark_defaults / line_grid_defaults. Their defaults use Lib.coerce2:
  // any non-null input counts, as its coerced value (the attribute default
  // when the input is invalid, so an invalid colour or width still counts);
  // number attributes take numeric strings.
  const ticklen = number(axIn.ticklen, 5, 0);
  const tickwidth = number(axIn.tickwidth, 1, 0);
  ax.ticklen = ticklen;
  ax.tickwidth = tickwidth;
  const ticksDflt = o.outerTicks || (given(axIn.ticklen) && !!ticklen) || (given(axIn.tickwidth) && !!tickwidth) || given(axIn.tickcolor);
  ax.ticks = enumerated(axIn.ticks, ['outside', 'inside', ''] as const, ticksDflt ? 'outside' : '');
  const linewidth = number(axIn.linewidth, 1, 0);
  ax.showline = bool(axIn.showline, given(axIn.linecolor) || (given(axIn.linewidth) && !!linewidth));
  // (with no line Plotly deletes linewidth; it reads as 1 wherever it is used)
  ax.linewidth = ax.showline ? linewidth : 1;
  const gridwidth = number(axIn.gridwidth, 1, 0);
  ax.gridwidth = gridwidth;
  const gd = axIn.griddash;
  // dash is a string valType: numbers are stringified, anything else is the default 'solid'
  const griddash = typeof gd === 'string' ? gd : typeof gd === 'number' ? String(gd) : 'solid';
  ax.showgrid = bool(axIn.showgrid, !o.noGrid || given(axIn.gridcolor) || (given(axIn.gridwidth) && !!gridwidth) || (given(gd) && !!griddash));
  const zerolinewidth = number(axIn.zerolinewidth, 1);
  ax.zerolinewidth = zerolinewidth;
  ax.zeroline = bool(axIn.zeroline, !o.noGrid || given(axIn.zerolinecolor) || (given(axIn.zerolinewidth) && !!zerolinewidth));
  if (ax.showline || ax.ticks) ax.mirror = enumerated(axIn.mirror, [true, 'ticks', false, 'all', 'allticks'] as const, false);
  return ax;
}

interface PositionOptions {
  letter: AxisLetter;
  counterAxes: string[];
  overlayableAxes: string[];
  grid: FullGrid | null;
  overlayingDomain?: [number, number];
}

/** position_defaults.js */
function positionDefaults(axIn: Obj, ax: SubplotAxis, opts: PositionOptions) {
  const { letter, counterAxes, overlayableAxes, grid, overlayingDomain } = opts;
  let dfltAnchor: string | undefined;
  let dfltDomain: [number, number] | undefined;
  let dfltSide: AxisSide | undefined;
  let dfltPosition: number | undefined;
  if (grid) {
    const cell = grid._axisMap[ax._id];
    dfltDomain = cell === undefined ? undefined : grid._domains[letter][cell];
    dfltAnchor = grid._anchors[ax._id];
    if (dfltDomain) {
      dfltSide = (letter === 'x' ? grid.xside : grid.yside).split(' ')[0] as AxisSide;
      // (Plotly reads grid.domain[letter] here for both letters)
      dfltPosition = grid.domain[letter][dfltSide === 'right' || dfltSide === 'top' ? 1 : 0];
    }
  }
  const domainDflt: [number, number] = dfltDomain ? [dfltDomain[0], dfltDomain[1]] : [0, 1];
  dfltAnchor = dfltAnchor || (isNumeric(axIn.position) ? 'free' : counterAxes[0] || 'free');
  dfltSide = dfltSide || (letter === 'x' ? 'bottom' : 'left');
  dfltPosition = dfltPosition || 0;
  let dfltShift = 0;
  let dfltAutomargin: boolean | string = false;

  const anchor = enumerated(axIn.anchor, ['free', ...counterAxes], dfltAnchor);
  const side = enumerated<AxisSide>(axIn.side, letter === 'x' ? ['bottom', 'top'] : ['left', 'right'], dfltSide);
  ax.anchor = anchor;
  ax.side = side;
  if (anchor === 'free') {
    if (letter === 'y') {
      const autoshift = bool(axIn.autoshift, false);
      ax.autoshift = autoshift;
      if (autoshift) {
        const od = overlayingDomain || [0, 1];
        dfltPosition = side === 'left' ? od[0] : od[1];
        dfltAutomargin = true;
        dfltShift = side === 'left' ? -3 : 3;
      }
      ax.shift = number(axIn.shift, dfltShift);
    }
    ax.position = number(axIn.position, dfltPosition, 0, 1);
  }
  ax.automargin = automarginFlags(axIn.automargin, dfltAutomargin);

  let overlaying: string | false = false;
  if (overlayableAxes.length) {
    overlaying = enumerated<string | false>(axIn.overlaying, [false, ...overlayableAxes], false);
    ax.overlaying = overlaying;
  }
  if (!overlaying) {
    let domain = fractionPair(axIn.domain, domainDflt);
    // the plot area keeps at least 1/4096 of the canvas
    if (domain[0] > domain[1] - 1 / 4096) domain = [domainDflt[0], domainDflt[1]];
    ax.domain = domain;
    // Lib.noneOrAll(containerIn.domain, containerOut.domain, dfltDomain): Plotly passes the default
    // domain's VALUES as attribute names, so keys 0 / 1 are looked up in the input domain when a
    // default is 0 or 1; if only some of the keys are set, it copies the output over those keys
    if (isArrayLike(axIn.domain)) {
      const keys = [domainDflt[0], domainDflt[1]];
      const inD = Array.from(axIn.domain as ArrayLike<unknown>) as unknown[];
      const has = keys.map((k) => (k === 0 || k === 1) && inD[k] !== undefined && inD[k] !== null);
      if (has.some(Boolean) && !has.every(Boolean)) {
        keys.forEach((k) => {
          if (k === 0 || k === 1) inD[k] = domain[k];
        });
        ax._domainIn = inD;
      }
    }
    const padIn: Obj = isPlainObject(axIn.domainpad) ? axIn.domainpad : {};
    ax.domainpad =
      letter === 'x'
        ? { left: number(padIn.left, 0, 0), right: number(padIn.right, 0, 0) }
        : { top: number(padIn.top, 0, 0), bottom: number(padIn.bottom, 0, 0) };
  } else {
    // overlaying axes take the overlaid axis' domain (linkSubplots / setScale)
    ax.domain = undefined as unknown as [number, number];
    delete ax.domainpad;
  }
  ax.layer = enumerated(axIn.layer, ['above traces', 'below traces'] as const, 'above traces');
}

// ---------------------------------------------------------------------------
// constraints.js handleDefaults

const ALMOST_EQUAL = 1 - 1e-6;
const FROM_BL: Record<string, number> = { left: 0, center: 0.5, right: 1, bottom: 0, middle: 0.5, top: 1 };

function getConstraintGroup<T>(groups: Record<string, T>[], id: string): Record<string, T> | null {
  for (const g of groups) if (g[id]) return g;
  return null;
}

/** scales are numbers or 'x1.3' / 'yy4.5' strings that multiply by the as-yet-unknown x/y size ratio */
function multiplyScales(a: number | string, b: number | string): number | string {
  let aPrefix = '';
  let bPrefix = '';
  let aLen = 0;
  let bLen = 0;
  let an: number;
  let bn: number;
  if (typeof a === 'string') {
    aPrefix = a.match(/^[xy]*/)![0];
    aLen = aPrefix.length;
    an = +a.slice(aLen);
  } else an = a;
  if (typeof b === 'string') {
    bPrefix = b.match(/^[xy]*/)![0];
    bLen = bPrefix.length;
    bn = +b.slice(bLen);
  } else bn = b;
  const c = an * bn;
  if (!aLen && !bLen) return c;
  if (!aLen || !bLen || aPrefix.charAt(0) === bPrefix.charAt(0)) return aPrefix + bPrefix + an * bn;
  if (aLen === bLen) return c;
  return (aLen > bLen ? aPrefix.slice(bLen) : bPrefix.slice(aLen)) + c;
}

/** add thisID to the group of thatID (merging groups), with its scale relative to thatID */
function updateConstraintGroups(groups: Record<string, number | string>[], thisID: string, thatID: string, scaleratio: number | string) {
  let thisGroup = getConstraintGroup(groups, thisID);
  let thisGroupIndex: number;
  if (thisGroup === null) {
    thisGroup = { [thisID]: 1 };
    thisGroupIndex = groups.length;
    groups.push(thisGroup);
  } else thisGroupIndex = groups.indexOf(thisGroup);
  const thisGroupKeys = Object.keys(thisGroup);
  for (let i = 0; i < groups.length; i++) {
    const groupi = groups[i];
    if (i !== thisGroupIndex && groupi[thatID]) {
      const baseScale = groupi[thatID];
      for (const key of thisGroupKeys) groupi[key] = multiplyScales(baseScale, multiplyScales(scaleratio, thisGroup[key]));
      groups.splice(thisGroupIndex, 1);
      return;
    }
  }
  if (scaleratio !== 1) for (const key of thisGroupKeys) thisGroup[key] = multiplyScales(scaleratio, thisGroup[key]);
  thisGroup[thatID] = 1;
}

/** the domain length an axis had at defaults time (overlaying axes: the overlaid axis') */
function extent(fl: SubplotLayout, ax: SubplotAxis): number {
  let domain = ax.domain;
  if (!domain && ax.overlaying) domain = getAxis(fl, ax.overlaying)?.domain ?? [0, 1];
  if (!domain) domain = [0, 1];
  return domain[1] - domain[0];
}

function handleOneAxConstraints(fl: SubplotLayout, axIn: Obj, ax: SubplotAxis, axIds: string[], types: Record<string, AxisType>, hasImage: boolean) {
  const groups = fl._axisConstraintGroups;
  const matchGroups = fl._axisMatchGroups as Record<string, number | string>[];
  const thisID = ax._id;
  const isX = thisID.charAt(0) === 'x';
  ax._matchGroup = null;
  ax._constraintGroup = null;
  // the constraint mechanics are coerced even without scaleanchor: this axis may be another's anchor
  ax.constrain = enumerated(axIn.constrain, ['range', 'domain'] as const, hasImage ? 'domain' : 'range');
  ax.constraintoward = isX
    ? enumerated(axIn.constraintoward, ['left', 'center', 'right'] as const, 'center')
    : enumerated(axIn.constraintoward, ['bottom', 'middle', 'top'] as const, 'middle');

  // same-type axes, minus those already in this axis' group (no loops)
  let linkableAxes: string[] = [];
  for (const idi of axIds) {
    if (idi === thisID) continue;
    if (types[idi] === ax.type) linkableAxes.push(idi);
  }
  const thisGroup = getConstraintGroup(groups, thisID);
  if (thisGroup) linkableAxes = linkableAxes.filter((idi) => !thisGroup[idi]);
  const canLink = linkableAxes.length > 0;

  let matches: string | undefined;
  let scaleanchor: string | false | undefined;
  if (canLink && axIn.matches) {
    matches = enumerated<string | undefined>(axIn.matches, linkableAxes, undefined);
    if (matches !== undefined) ax.matches = matches;
  }
  // matches wins over scaleanchor; images default to square pixels
  const scaleanchorDflt = hasImage && !isX ? ax.anchor : undefined;
  if (canLink && !matches && (axIn.scaleanchor || scaleanchorDflt)) {
    scaleanchor = enumerated<string | false | undefined>(axIn.scaleanchor, [...linkableAxes, false], scaleanchorDflt);
    if (scaleanchor !== undefined) ax.scaleanchor = scaleanchor;
  }

  if (matches) {
    updateConstraintGroups(matchGroups, thisID, matches, 1);
    // matches are scale constraints too ('x'/'y' prefixes mark an x/y size ratio)
    const matchedAx = getAxis(fl, matches)!;
    let matchRatio: number | string = extent(fl, ax) / extent(fl, matchedAx);
    if (isX !== (matches.charAt(0) === 'x')) matchRatio = (isX ? 'x' : 'y') + matchRatio;
    updateConstraintGroups(groups, thisID, matches, matchRatio);
  }
  if (scaleanchor) {
    let scaleratio = number(axIn.scaleratio, 1, 0);
    if (!scaleratio) scaleratio = 1;
    ax.scaleratio = scaleratio;
    updateConstraintGroups(groups, thisID, scaleanchor, scaleratio);
  }
}

const MATCH_ATTRS = ['constrain', 'range', 'autorange', 'rangemode', 'categoryorder', 'categoryarray'] as const;

function handleConstraintDefaults(fl: SubplotLayout, inputs: Record<string, Obj>, axIds: string[], axHasImage: Record<string, boolean>, traces: readonly TraceRef[] = []) {
  const groups = (fl._axisConstraintGroups = []);
  const matchGroups = (fl._axisMatchGroups = []);
  const types: Record<string, AxisType> = {};
  for (const id of axIds) {
    const ax = getAxis(fl, id)!;
    types[id] = ax.type;
    // category_order_defaults, before matching axes share categoryorder / categoryarray
    if (ax.type === 'category' && ax.categoryorder === 'array' && isArrayLike(ax.categoryarray)) ax._initialCategories = Array.from(ax.categoryarray as ArrayLike<unknown>);
    else if (ax.type === 'category' && (ax.categoryorder === 'category ascending' || ax.categoryorder === 'category descending')) {
      // category_order_defaults findCategories(...).sort(): the names of this axis' own traces (object keys, so
      // integer-like names come first), sorted as strings, reversed for 'descending'
      const letter = ax._id[0] as AxisLetter;
      const lookup: Record<string, 1> = {};
      for (const t of traces) {
        if (!t.hasData || t[letter === 'x' ? 'xaxis' : 'yaxis'] !== ax._id) continue;
        const vals = t.input[letter];
        if (!isArrayLike(vals)) continue;
        for (const v of Array.from(vals as ArrayLike<unknown>)) if (v !== null && v !== undefined) lookup[String(v)] = 1;
      }
      const sorted = Object.keys(lookup).sort();
      ax._initialCategories = ax.categoryorder === 'category descending' ? sorted.reverse() : sorted;
    }
  }
  for (const id of axIds) handleOneAxConstraints(fl, inputs[id], getAxis(fl, id)!, axIds, types, !!axHasImage[id]);

  const stash = (list: Record<string, number | string>[], attr: '_matchGroup' | '_constraintGroup') => {
    for (const group of list) for (const id in group) (getAxis(fl, id)![attr] as unknown) = group;
  };
  stash(matchGroups, '_matchGroup');

  // one fixed axis fixes its whole constraint group
  for (const group of groups) {
    for (const id in group) {
      if (getAxis(fl, id)!.fixedrange) {
        for (const id2 in group) getAxis(fl, id2)!.fixedrange = true;
        break;
      }
    }
  }
  // drop constraint groups that only repeat a match group
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    for (const id in group) {
      const ax = getAxis(fl, id)!;
      if (ax._matchGroup && Object.keys(ax._matchGroup).length === Object.keys(group).length) {
        groups.splice(i, 1);
        i--;
      }
      break;
    }
  }
  stash(groups, '_constraintGroup');

  // matching axes share these: explicit value on the base axis (the one without
  // `matches`), else the first explicit value in the group, else the base's default
  for (const group of matchGroups) {
    let hasRange = false;
    for (const attr of MATCH_ATTRS) {
      let val: unknown = null;
      let baseAx: SubplotAxis | undefined;
      for (const id in group) {
        const axIn = inputs[id];
        const ax = getAxis(fl, id)!;
        // (Plotly skips axes without the attribute; ours carry rangemode everywhere)
        if (!(attr in ax) || (attr === 'rangemode' && !ax._rangemodeCoerced)) continue;
        const setVal = () => {
          val = ax[attr];
          if (attr === 'range') hasRange = !!(val && Array.isArray(axIn.range) && axIn.range.length === 2 && axIn.range[0] !== null && axIn.range[1] !== null);
        };
        if (!ax.matches) {
          baseAx = ax;
          if (attr in axIn) {
            setVal();
            break;
          }
        }
        if (val === null && attr in axIn) setVal();
      }
      // an explicit range without an explicit autorange turns autorange off
      if (attr === 'autorange' && val === null && hasRange) val = false;
      if (val === null && baseAx && attr in baseAx) val = baseAx[attr];
      if (val !== null) {
        for (const id in group) {
          const ax = getAxis(fl, id)! as Obj;
          ax[attr] = attr === 'range' ? (val as number[]).slice() : Array.isArray(val) ? val.slice() : val;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// plots.linkSubplots / makeSubplotData

function linkSubplots(fl: SubplotLayout, traces: TraceRef[]) {
  const plots: Record<string, SubplotInfo> = (fl._plots = {});
  for (const id of fl._subplots.cartesian) {
    const xaxis = getAxis(fl, id, 'x')!;
    const yaxis = getAxis(fl, id, 'y')!;
    xaxis._counterAxes.push(yaxis._id);
    yaxis._counterAxes.push(xaxis._id);
    xaxis._subplotsWith.push(id);
    yaxis._subplotsWith.push(id);
    plots[id] = {
      id,
      xaxis,
      yaxis,
      overlays: [],
      _hasClipOnAxisFalse: traces.some((t) => t.xaxis === xaxis._id && t.yaxis === yaxis._id && t.clipOnAxisFalse),
      rect: { x: 0, y: 0, w: 0, h: 0 },
    };
  }
  const axList = listAxes(fl);
  for (const ax of axList) {
    let mainAx: SubplotAxis | null = null;
    if (ax.overlaying) {
      mainAx = getAxis(fl, ax.overlaying) ?? null;
      // an axis can't overlay an axis that overlays another
      if (mainAx && mainAx.overlaying) {
        ax.overlaying = false;
        mainAx = null;
      }
    }
    ax._mainAxis = mainAx || ax;
    // overlays cover their main axis completely
    if (mainAx) ax.domain = mainAx.domain.slice() as [number, number];
    else if (!ax.domain) ax.domain = [0, 1];
    ax._anchorAxis = ax.anchor === 'free' ? null : (getAxis(fl, ax.anchor) ?? null);
  }
  for (const ax of axList) {
    ax._counterAxes.sort(idSort);
    ax._subplotsWith.sort(subplotSort);
    ax._mainSubplot = findMainSubplot(fl, ax);
    if (ax._counterAxes.length && ax.automargin && ax.mirror && ax.anchor !== 'free') {
      let min = 1;
      let max = 0;
      for (const id of ax._counterAxes) {
        const ax2 = getAxis(fl, id)!;
        min = Math.min(min, ax2.domain[0]);
        max = Math.max(max, ax2.domain[1]);
      }
      if (min < max) {
        ax._counterDomainMin = min;
        ax._counterDomainMax = max;
      }
    }
  }
  // makeSubplotData: overlaid subplots (both axes' main axes form another subplot) draw into that one
  const overlays: string[] = [];
  for (const id of fl._subplots.cartesian) {
    const p = plots[id];
    const mainplot = p.xaxis._mainAxis!._id + p.yaxis._mainAxis!._id;
    if (mainplot !== id && plots[mainplot]) {
      p.mainplot = mainplot;
      overlays.push(id);
    }
  }
  for (const id of overlays) plots[plots[id].mainplot!].overlays.push(id);
}

/** plots.js findMainSubplot: the subplot that draws this axis' ticks and line */
function findMainSubplot(fl: SubplotLayout, ax: SubplotAxis): string {
  const isX = ax._id.charAt(0) === 'x';
  const anchorAx = ax._mainAxis!._anchorAxis;
  let mainSubplotID = '';
  let nextBestMainSubplotID = '';
  let anchorID = '';
  if (anchorAx) {
    anchorID = anchorAx._mainAxis ? anchorAx._mainAxis._id : anchorAx._id;
    mainSubplotID = isX ? ax._id + anchorID : anchorID + ax._id;
  }
  if (!mainSubplotID || !fl._plots[mainSubplotID]) {
    mainSubplotID = '';
    for (const counterPart of ax._counterAxes) {
      const id = isX ? ax._id + counterPart : counterPart + ax._id;
      if (!nextBestMainSubplotID) nextBestMainSubplotID = id;
      const counterAx = getAxis(fl, counterPart)!;
      if (anchorID && counterAx.overlaying === anchorID) {
        mainSubplotID = id;
        break;
      }
    }
  }
  return mainSubplotID || nextBestMainSubplotID;
}

/** the subplots in drawing order: regular subplots, then overlaid ones (makeSubplotData) */
export function subplotDrawOrder(fl: SubplotLayout): string[] {
  const ids = fl._subplots.cartesian;
  return ids.filter((id) => !fl._plots[id]?.mainplot).concat(ids.filter((id) => !!fl._plots[id]?.mainplot));
}

// ---------------------------------------------------------------------------
// supplyDefaults

/**
 * cartesian layout defaults for a figure: subplot lists, every axis with its
 * defaults, positions, constraints and links, and the initial pixel scales
 * from the margins alone (Plotly's calc-time setScale). When the margins are
 * pushed, set fl._size and run doAutoRangeAndConstraints (it rescales each
 * axis as it goes, then every axis and subplot rect); call setScaleAll alone
 * only when no autorange pass follows.
 */
export function supplySubplotDefaults(layoutIn: Obj, data: readonly unknown[], opts: SubplotDefaultsOptions = {}): SubplotLayout {
  const lin: Obj = cleanLayout(isPlainObject(layoutIn) ? layoutIn : {});
  const ctx: AxisContext = {
    layoutIn: lin,
    measured: opts.measured ?? { width: 0, height: 0 },
    tokens: opts.tokens ?? null,
    categories: opts.categories ?? {},
    unsupported: [],
  };
  const base = supplyLayoutDefaults(lin, ctx.measured, ctx.tokens) as Obj;
  delete base.xaxis;
  delete base.yaxis;
  const fl = base as SubplotLayout;
  const subplots: SubplotLayout['_subplots'] = (fl._subplots = { cartesian: [], xaxis: [], yaxis: [] });
  fl._plots = {};
  fl._axisMatchGroups = [];
  fl._axisConstraintGroups = [];
  fl._hyperplotUnsupported = ctx.unsupported;

  const grid = gridSizeDefaults(lin);
  const traces = scanTraces(data, ctx.unsupported);
  for (const t of traces) {
    pushUnique(subplots.xaxis, t.xaxis);
    pushUnique(subplots.yaxis, t.yaxis);
    pushUnique(subplots.cartesian, t.xaxis + t.yaxis);
  }
  data.forEach((t, i) => {
    if (isPlainObject(t) && t.type === 'splom') ctx.unsupported.push(`data[${i}].type: splom`);
  });
  const fromComponents = includeComponents(lin, subplots);
  // only cartesian traces, axis references in components or an empty figure make cartesian axes
  const hasCartesian = traces.length > 0 || data.length === 0 || fromComponents;
  if (hasCartesian) {
    if (grid) gridContentDefaults(lin, grid, subplots);
    finalizeSubplots(lin, subplots);
  }
  subplots.cartesian.sort(subplotSort);
  subplots.xaxis.sort(subplotSort);
  subplots.yaxis.sort(subplotSort);
  if (grid) fl.grid = grid;

  // look for axes in the data (cartesian layout_defaults)
  const ax2traces: Record<string, TraceRef[]> = {};
  const xaMayHide: Record<string, boolean> = {};
  const yaMayHide: Record<string, boolean> = {};
  const xaMustDisplay: Record<string, boolean> = {};
  const yaMustDisplay: Record<string, boolean> = {};
  const yaMustNotReverse: Record<string, boolean> = {};
  const yaMayReverse: Record<string, boolean> = {};
  const axHasImage: Record<string, boolean> = {};
  const outerTicks: Record<string, boolean> = {};
  const noGrids: Record<string, boolean> = {};
  for (const t of traces) {
    if (NOT_CARTESIAN_CATEGORY.has(t.type)) continue;
    const xaName = id2name(t.xaxis)!;
    const yaName = id2name(t.yaxis)!;
    (ax2traces[xaName] ||= []).push(t);
    (ax2traces[yaName] ||= []).push(t);
    if (t.type === 'funnel') {
      if (t.orientation === 'h') {
        xaMayHide[xaName] = true;
        yaMayReverse[yaName] = true;
      } else yaMayHide[yaName] = true;
    } else if (t.type === 'image') {
      axHasImage[yaName] = true;
      axHasImage[xaName] = true;
    } else {
      yaMustDisplay[yaName] = true;
      yaMustNotReverse[yaName] = true;
      // carpet-category traces only show their x axis for non-cheater carpets
      if (!CARPET_CATEGORY.has(t.type) || (t.type === 'carpet' && !t.cheater)) xaMustDisplay[xaName] = true;
    }
    if (t.type === 'carpet' && t.cheater) xaMayHide[xaName] = true;
    if (MAP_2D.has(t.type)) {
      outerTicks[xaName] = true;
      outerTicks[yaName] = true;
    }
    if (ORIENTED.has(t.type)) noGrids[t.orientation === 'h' ? yaName : xaName] = true;
  }

  const xIds = subplots.xaxis;
  const yIds = subplots.yaxis;
  const counterAxes = { x: yIds, y: xIds };
  const allAxisIds = counterAxes.x.concat(counterAxes.y);
  const inputs: Record<string, Obj> = {};
  const missingLookup: Record<string, string> = {};
  let missingIds: string[] = [];
  // axes another axis may overlay: those whose input doesn't overlay anything itself
  const overlayableIds = {
    x: xIds.filter((id) => !(lin[id2name(id)!] || {}).overlaying),
    y: yIds.filter((id) => !(lin[id2name(id)!] || {}).overlaying),
  };
  const overlayable = (letter: AxisLetter, axId: string) => overlayableIds[letter].filter((id) => id !== axId);
  const addMissingMatched = (axIn: Obj, type: unknown) => {
    const m = axIn.matches;
    if (typeof m === 'string' && AX_ID_PATTERN.test(m) && allAxisIds.indexOf(m) === -1) {
      missingLookup[m] = type as string;
      missingIds = Object.keys(missingLookup);
    }
  };

  for (const id of xIds.concat(yIds)) {
    const axName = id2name(id)!;
    const letter = id.charAt(0) as AxisLetter;
    const axIn: Obj = isPlainObject(lin[axName]) ? lin[axName] : {};
    inputs[id] = axIn;
    const onAxis = ax2traces[axName] || [];
    const type = axisTypeOf(ctx, axName, axIn, letter, onAxis);
    // the axis' INPUT type once autotype copied its result back (type_defaults)
    let typeIn: unknown = axIn.type;
    if (AXIS_TYPES.includes(axIn.type) && axIn.type !== '-') typeIn = axIn.type;
    else {
      const auto = autoType(ctx, axIn, letter, onAxis);
      if (auto !== '-') typeIn = auto === 'multicategory' ? 'linear' : auto;
      else if (AXIS_TYPES.includes(axIn.type)) typeIn = '-';
    }
    const ax = axisDefaults(ctx, axName, id, axIn, type, {
      outerTicks: !!outerTicks[axName],
      noGrid: !!noGrids[axName],
      visibleDflt: letter === 'x' ? !xaMustDisplay[axName] && !!xaMayHide[axName] : !yaMustDisplay[axName] && !!yaMayHide[axName],
      reverseDflt: letter === 'y' && ((!yaMustNotReverse[axName] && !!yaMayReverse[axName]) || !!axHasImage[axName]),
      traceIndices: onAxis.map((t) => t.index),
    });
    fl[axName] = ax;
    // the domain of the overlaid axis' anchor (autoshift's default position)
    let overlayingDomain: [number, number] = [0, 1];
    const overlaid = fl[id2name(axIn.overlaying) ?? ''] as SubplotAxis | undefined;
    if (overlaid) {
      const overlaidAnchor = fl[id2name(overlaid.anchor) ?? ''] as SubplotAxis | undefined;
      if (overlaidAnchor && overlaidAnchor.domain) overlayingDomain = overlaidAnchor.domain;
    }
    positionDefaults(axIn, ax, { letter, counterAxes: counterAxes[letter], overlayableAxes: overlayable(letter, id), grid, overlayingDomain });
    // position_defaults: tickmode sync needs an overlaying axis, otherwise it is 'auto'
    if (ax.tickmode === 'sync' && !ax.overlaying) ax.tickmode = 'auto';
    if (ax.tickmode === 'sync') ctx.unsupported.push(`${axName}.tickmode: sync`);
    addMissingMatched(axIn, typeIn);
  }

  // axes that only exist because another axis matches them
  for (let i = 0; i < missingIds.length; i++) {
    const id = missingIds[i];
    const axName = id2name(id)!;
    const letter = id.charAt(0) as AxisLetter;
    const axIn: Obj = isPlainObject(lin[axName]) ? lin[axName] : {};
    inputs[id] = axIn;
    const looked = missingLookup[id];
    const type: AxisType = looked === 'date' || looked === 'log' || looked === 'category' ? looked : 'linear';
    // an id that aliases an existing axis ('x1') rebuilds that axis, which keeps
    // its traces (newAxLayoutOut reads ax2traces by name), outer ticks and grid default
    const existed = !!fl[axName];
    const ax = axisDefaults(ctx, axName, id, axIn, type, {
      outerTicks: !!outerTicks[axName],
      noGrid: !!noGrids[axName],
      visibleDflt: false,
      reverseDflt: false,
      traceIndices: (ax2traces[axName] || []).map((t) => t.index),
    });
    if (!existed) ax._matchedOnly = true;
    fl[axName] = ax;
    positionDefaults(axIn, ax, { letter, counterAxes: counterAxes[letter], overlayableAxes: overlayable(letter, id), grid });
    if (ax.tickmode === 'sync' && !ax.overlaying) ax.tickmode = 'auto';
    if (ax.tickmode === 'sync') ctx.unsupported.push(`${axName}.tickmode: sync`);
    // Plotly records the matching axis' raw input type, not the one it inherited
    addMissingMatched(axIn, axIn.type);
  }

  // scale constraints and matching axes, once every axis has its type and fixedrange
  const constraintIds = allAxisIds.concat(missingIds).sort(idSort);
  const imageById: Record<string, boolean> = {};
  for (const id of constraintIds) imageById[id] = !!axHasImage[id2name(id)!];
  handleConstraintDefaults(fl, inputs, constraintIds, imageById, traces);
  flagConstrainedRedraw(fl, ctx.unsupported);
  flagComponentExtremes(fl, lin, data.length, ctx.unsupported);
  shareMatchedCategories(fl, ctx.categories);
  linkSubplots(fl, traces);
  for (const ax of listAxes(fl)) {
    // Plotly 4.3.1 places an overlay subplot (plot group and clip) with its
    // overlaying axis' scale from before constraints.enforce, so when the
    // overlaid axis' domain shrinks its traces are drawn shifted from their
    // axis. Our rects follow the constrained domain: fall back instead.
    const main = ax.overlaying ? getAxis(fl, ax.overlaying) : undefined;
    if (main && main._constraintGroup && main.constrain === 'domain') ctx.unsupported.push(`${ax._name}.overlaying: ${main._id} (domain-constrained)`);
  }
  for (const ax of allAxes(fl)) if (!ax.domain) ax.domain = [0, 1];
  setScaleAll(fl);
  return fl;
}

/** matched category axes share one category list (set_convert clearCalc) */
/**
 * A domain-constrained group with rangemode tozero / nonnegative in a figure
 * that redraws for automargin / shift: Plotly's second pass re-pads and
 * re-enforces from the first pass' stale lengths and domains, which the
 * two-pass port here does not reproduce. Fall back.
 */
function flagConstrainedRedraw(fl: SubplotLayout, unsupported: string[]) {
  const redraws = allAxes(fl).some((a) => !!a.automargin || !!a.autoshift || (a.shift ?? 0) !== 0);
  if (!redraws) return;
  for (const group of fl._axisConstraintGroups) {
    const members = Object.keys(group).map((id) => getAxis(fl, id)).filter((a): a is SubplotAxis => !!a);
    if (members.some((a) => a.constrain === 'domain') && members.some((a) => a.rangemode === 'tozero' || a.rangemode === 'nonnegative')) {
      unsupported.push(`${members[0]._name}: constrain domain with rangemode tozero / nonnegative and an automargin / shift redraw`);
    }
  }
}

/**
 * The categories a category axis' list starts with before any trace adds data
 * (set_convert clearCalc: `_initialCategories` of every axis of its match
 * group, in axis order, since matched axes share one list; just its own
 * categoryarray for an unmatched axis; 'category ascending / descending'
 * orders seed the sorted names of the axis' own traces, like Plotly). Pass a layout from supplySubplotDefaults.
 */
export function categorySeed(fl: SubplotLayout, axId: string): unknown[] {
  const ax = getAxis(fl, axId);
  if (!ax) return [];
  const ids = ax._matchGroup ? Object.keys(ax._matchGroup).sort(idSort) : [axId];
  const seed: unknown[] = [];
  for (const id of ids) {
    const a = getAxis(fl, id);
    if (a && a.type === 'category' && a._initialCategories) seed.push(...a._initialCategories);
  }
  return seed;
}

function shareMatchedCategories(fl: SubplotLayout, lists: Record<string, CategoryList>) {
  for (const group of fl._axisMatchGroups) {
    const ids = Object.keys(group);
    const first = ids.find((id) => lists[id] && getAxis(fl, id)!.type === 'category');
    if (!first) continue;
    for (const id of ids) {
      const ax = getAxis(fl, id)!;
      if (ax.type === 'category') setAxisCategories(ax as unknown as FullAxis, lists[first]);
    }
  }
}

/**
 * Point the axes at category lists built from the data (category.ts), sharing
 * one list per match group like supplySubplotDefaults' `categories` option.
 */
export function attachCategoryLists(fl: SubplotLayout, lists: Record<string, CategoryList>) {
  for (const ax of allAxes(fl)) if (ax.type === 'category' && lists[ax._id]) setAxisCategories(ax as unknown as FullAxis, lists[ax._id]);
  shareMatchedCategories(fl, lists);
}

// ---------------------------------------------------------------------------
// scales (set_convert.js setScale)

const MIN_PADDED_LENGTH = 2;

/** the part of the requested domainpad that fits in the band (factor for each pad) */
function padFactor(wanted: number, bandLength: number): number {
  if (wanted <= 0) return 0;
  const room = Math.max(0, bandLength - MIN_PADDED_LENGTH);
  return wanted > room ? room / wanted : 1;
}

/**
 * set_convert cleanRange as setScale runs it, on a linearized range: equal
 * ends are split (dates by 1 s, others by 1 or 1ppm), ends past FP_SAFE are
 * clamped, a bad end is filled from the good one, else the default range.
 */
function cleanAxisRange(ax: SubplotAxis) {
  const r = ax.range;
  const letter = ax._id.charAt(0) as AxisLetter;
  // _cleanRange's default starts at 0 for rangemode tozero / nonnegative, whatever the type
  const dflt = (): [number, number] => {
    const d = defaultRange(ax.type, letter);
    if (ax.rangemode === 'tozero' || ax.rangemode === 'nonnegative') d[0] = 0;
    return d;
  };
  if (!r || r.length !== 2) {
    ax.range = dflt();
    return;
  }
  let r0 = r[0];
  let r1 = r[1];
  if (ax.type === 'date') {
    if (!Number.isFinite(r0) || !Number.isFinite(r1)) ax.range = dflt();
    else if (r0 === r1) {
      const c = Math.min(Math.max(r0, MIN_MS + 1000), MAX_MS - 1000);
      ax.range = [c - 1000, c + 1000];
    }
    return;
  }
  if (!Number.isFinite(r0) && !Number.isFinite(r1)) {
    ax.range = dflt();
    return;
  }
  if (!Number.isFinite(r0)) r0 = r1 * 0.1;
  if (!Number.isFinite(r1)) r1 = r0 * 10;
  r0 = Math.min(Math.max(r0, -FP_SAFE), FP_SAFE);
  r1 = Math.min(Math.max(r1, -FP_SAFE), FP_SAFE);
  if (r0 === r1) {
    const inc = Math.max(1, Math.abs(r0 * 1e-6));
    r0 -= inc;
    r1 += inc;
  }
  if (r0 !== r[0] || r1 !== r[1]) ax.range = [r0, r1];
}

/** ax.setScale: _offset, _length and the l2p transform from the domain, domainpad, range and fl._size */
export function setAxisScale(fl: SubplotLayout, ax: SubplotAxis) {
  const gs = fl._size;
  if (ax.overlaying) {
    const ax2 = getAxis(fl, ax.overlaying);
    if (ax2) {
      ax.domain = ax2.domain;
      ax.domainpad = ax2.domainpad;
    }
  }
  cleanAxisRange(ax);
  const rl0 = ax.range[0];
  const rl1 = ax.range[1];
  const isY = ax._id.charAt(0) === 'y';
  const bandLength = (isY ? gs.h : gs.w) * (ax.domain[1] - ax.domain[0]);
  const pad = ax.domainpad;
  let padStart = 0;
  let padEnd = 0;
  if (pad) {
    padStart = (isY ? pad.top : pad.left) || 0;
    padEnd = (isY ? pad.bottom : pad.right) || 0;
    const fits = padFactor(padStart + padEnd, bandLength);
    padStart *= fits;
    padEnd *= fits;
  }
  ax._length = bandLength - padStart - padEnd;
  ax._padStart = padStart;
  ax._padEnd = padEnd;
  if (isY) {
    ax._offset = gs.t + (1 - ax.domain[1]) * gs.h + padStart;
    ax._m = ax._length / (rl0 - rl1);
    ax._b = -ax._m * rl1;
  } else {
    ax._offset = gs.l + ax.domain[0] * gs.w + padStart;
    ax._m = ax._length / (rl1 - rl0);
    ax._b = -ax._m * rl0;
  }
}

/** setScale on every axis, then refresh the subplot rectangles */
export function setScaleAll(fl: SubplotLayout) {
  for (const ax of allAxes(fl)) setAxisScale(fl, ax);
  for (const id in fl._plots) {
    const p = fl._plots[id];
    p.rect = { x: p.xaxis._offset, y: p.yaxis._offset, w: p.xaxis._length, h: p.yaxis._length };
  }
}

/** the subplots in order, with their axes and plot rectangles (px) */
export function subplotRects(fl: SubplotLayout): { id: string; xaxis: string; yaxis: string; x: number; y: number; w: number; h: number; mainplot?: string }[] {
  return fl._subplots.cartesian.map((id) => {
    const p = fl._plots[id];
    return { id, xaxis: p.xaxis._id, yaxis: p.yaxis._id, x: p.xaxis._offset, y: p.yaxis._offset, w: p.xaxis._length, h: p.yaxis._length, mainplot: p.mainplot };
  });
}

// ---------------------------------------------------------------------------
// autorange (autorange.js concatExtremes / collapseArray / doAutoRange)

/** autorange.js collapseArray: keep only the extremes that can bind */
function collapseArray(array: Extreme[], newVal: number, newPad: number, extrapad: boolean, atLeastAsExtreme: (a: number, b: number) => boolean) {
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
  if (includeThis) array.push({ val: newVal, pad: newPad, extrapad });
}
const lessOrEqual = (a: number, b: number) => a <= b;
const greaterOrEqual = (a: number, b: number) => a >= b;
export function collapseMinArray(array: Extreme[], val: number, pad: number, extrapad: boolean) {
  collapseArray(array, val, pad, extrapad, lessOrEqual);
}
export function collapseMaxArray(array: Extreme[], val: number, pad: number, extrapad: boolean) {
  collapseArray(array, val, pad, extrapad, greaterOrEqual);
}

/**
 * autorange.js concatExtremes: the extremes of every trace on the axis and,
 * unless `noMatch`, of the axes it matches (their pads scaled to this axis'
 * length). `extremes[i]` is trace i's _extremes; null for traces that are not
 * visible: true.
 */
export function concatExtremes(fl: SubplotLayout, ax: SubplotAxis, extremes: ReadonlyArray<TraceExtremes | null | undefined>, noMatch = false): AxisExtremes {
  const minArray: Extreme[] = [];
  const maxArray: Extreme[] = [];
  for (const i of ax._traceIndices) {
    const e = extremes[i]?.[ax._id];
    if (!e) continue;
    for (const d of e.min) collapseMinArray(minArray, d.val, d.pad, !!d.extrapad);
    for (const d of e.max) collapseMaxArray(maxArray, d.val, d.pad, !!d.extrapad);
  }
  if (ax._matchGroup && !noMatch) {
    for (const id2 in ax._matchGroup) {
      if (id2 === ax._id) continue;
      const ax2 = getAxis(fl, id2);
      if (!ax2) continue;
      const e2 = concatExtremes(fl, ax2, extremes, true);
      const lenRatio = ax._length / ax2._length;
      for (const d of e2.min) collapseMinArray(minArray, d.val, d.pad * lenRatio, !!d.extrapad);
      for (const d of e2.max) collapseMaxArray(maxArray, d.val, d.pad * lenRatio, !!d.extrapad);
    }
  }
  return { min: minArray, max: maxArray };
}

/** makePadFn's extra pad (5% of the length; domain-constrained axes use the unconstrained length) */
function extraPad(ax: SubplotAxis): number {
  let extrappad = 0.05 * ax._length;
  if (ax.constrain === 'domain' && ax._inputDomain) extrappad *= (ax._inputDomain[1] - ax._inputDomain[0]) / (ax.domain[1] - ax.domain[0]);
  return extrappad;
}

function padOf(pt: Extreme, extrappad: number): number {
  return pt.nopad ? 0 : pt.pad + (pt.extrapad ? extrappad : 0);
}

/**
 * autorange.js getAutoRange for one axis. Without extremes it returns the
 * current range as numbers (r2l), which on a date axis the next _cleanRange
 * rejects (Lib.isDateTime(number) is false): the default 2000-2001 range.
 */
export function getAxisAutoRange(fl: SubplotLayout, ax: SubplotAxis, extremes: ReadonlyArray<TraceExtremes | null | undefined>): [number, number] {
  const { min, max } = concatExtremes(fl, ax, extremes);
  if (!min.length || !max.length) return ax.type === 'date' ? defaultRange('date', 'x') : [ax.range[0], ax.range[1]];
  let axReverse = ax.autorange === 'reversed';
  if (!axReverse && ax.range) axReverse = ax.range[1] < ax.range[0];
  // one-time setting to easily reverse the axis from code
  if (ax.autorange === 'reversed') ax.autorange = true;
  const extrappad = extraPad(ax);
  // bake makePadFn's pads in; autorange.ts getAutoRange then only adds pt.pad
  const baked = (pt: Extreme): Extreme => ({ val: pt.val, pad: padOf(pt, extrappad), extrapad: false });
  const r = getAutoRange(min.map(baked), max.map(baked), { length: ax._length, rangemode: ax.rangemode, type: ax.type, reversed: axReverse });
  if (!r) return [ax.range[0], ax.range[1]];
  // Plotly returns l2r(range): date strings, so 0.1 ms resolution (out of range: undefined -> NaN)
  if (ax.type === 'date') return [r[0], r[1]].map((v) => (ms2DateTime(v) ? dateTime2ms(ms2DateTime(v)) : NaN)) as [number, number];
  return r;
}

function doAutoRange(fl: SubplotLayout, ax: SubplotAxis, extremes: ReadonlyArray<TraceExtremes | null | undefined>, presetRange?: [number, number]) {
  setAxisScale(fl, ax);
  if (ax.autorange) {
    ax.range = presetRange ? [presetRange[0], presetRange[1]] : getAxisAutoRange(fl, ax, extremes);
    // doAutoRange reports its result back to the input layout (axIn.range, axIn.autorange)
    ax._rangeWritten = { range: [ax.range[0], ax.range[1]], autorange: ax.autorange };
  }
}

/**
 * The input layout Plotly's next supplyDefaults sees after this layout was
 * built: its first pass mutated the input. doAutoRange wrote every autoranged
 * axis' range and autorange back (dates as strings), and position_defaults'
 * noneOrAll rewrote some input domains. A chart that redraws (an automargin
 * push changed the margins, or the first draw of an autoshift / shift figure)
 * must run supplySubplotDefaults on THIS layout for its second pass, not on the
 * original one: defaults like rangemode propagation and constrained domains
 * depend on it. Returns a copy; `layoutIn` is not changed.
 */
export function redrawLayoutIn(layoutIn: Obj, fl: SubplotLayout): Obj {
  const clone = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(clone) : isPlainObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) : v;
  const out = clone(layoutIn) as Obj;
  for (const ax of allAxes(fl)) {
    const written = ax._rangeWritten;
    const domainIn = ax._domainIn;
    if (!written && !domainIn) continue;
    const axIn: Obj = isPlainObject(out[ax._name]) ? out[ax._name] : (out[ax._name] = {});
    if (written) {
      axIn.range = written.range.map((v) => (ax.type === 'date' ? ms2DateTime(v) || undefined : v));
      axIn.autorange = written.autorange;
    }
    if (domainIn) axIn.domain = domainIn.slice();
  }
  return out;
}

/** constraints.clean: before autoranging, undo a domain shrink that no longer applies */
function cleanAxisConstraints(fl: SubplotLayout, ax: SubplotAxis) {
  if (!ax._inputDomain) return;
  const constrained = fl._axisConstraintGroups.some((g) => !!g[ax._id]);
  if (!constrained || ax.constrain !== 'domain') {
    ax.domain = ax._inputDomain;
    delete ax._inputDomain;
  }
}

/**
 * subroutines.doAutoRangeAndConstraints: autorange each axis that wants it
 * (a match group from its first axis, then the same range on the others) and
 * enforce the constraint groups. `extremes[i]` is trace i's _extremes (by
 * axis id), null for traces that are not visible: true.
 */
export function doAutoRangeAndConstraints(fl: SubplotLayout, extremes: ReadonlyArray<TraceExtremes | null | undefined>) {
  // No setScale on every axis first: like Plotly, each axis is rescaled (to
  // fl._size) only in its own doAutoRange, so an axis autoranged before the
  // other axes of its match group converts their pads with the lengths they
  // had before this pass (Plotly: from calc, i.e. before the legend / colour
  // bars pushed the margins; on a replot, from the previous pass).
  const done: Record<string, 1> = {};
  for (const ax of listAxes(fl)) {
    if (done[ax._id]) continue;
    done[ax._id] = 1;
    cleanAxisConstraints(fl, ax);
    doAutoRange(fl, ax, extremes);
    if (ax._matchGroup) {
      for (const id2 in ax._matchGroup) {
        const ax2 = getAxis(fl, id2);
        if (!ax2) continue;
        doAutoRange(fl, ax2, extremes, ax.range);
        done[id2] = 1;
      }
    }
  }
  enforceConstraints(fl, extremes);
  setScaleAll(fl);
}

// ---------------------------------------------------------------------------
// constraints.js enforce

/** scale_zoom.js: zoom the range by `factor` about constraintoward */
function scaleZoom(fl: SubplotLayout, ax: SubplotAxis, factor: number, centerFraction?: number) {
  const cf = centerFraction ?? FROM_BL[ax.constraintoward || 'center'];
  const r0 = ax.range[0];
  const r1 = ax.range[1];
  const center = r0 + (r1 - r0) * cf;
  ax.range = [center + (r0 - center) * factor, center + (r1 - center) * factor];
  setAxisScale(fl, ax);
}

function domainPadFraction(ax: SubplotAxis, fl: SubplotLayout): number {
  const pad = ax.domainpad;
  if (!pad) return 0;
  const gs = fl._size;
  return ax._id.charAt(0) === 'y' ? ((pad.top || 0) + (pad.bottom || 0)) / gs.h : ((pad.left || 0) + (pad.right || 0)) / gs.w;
}

function updateDomain(fl: SubplotLayout, ax: SubplotAxis, factor: number) {
  const inputDomain = ax._inputDomain!;
  const centerFraction = FROM_BL[ax.constraintoward];
  const center = inputDomain[0] + (inputDomain[1] - inputDomain[0]) * centerFraction;
  let divisor = factor;
  const padFraction = domainPadFraction(ax, fl);
  if (padFraction > 0) {
    const inputSpan = inputDomain[1] - inputDomain[0];
    const drawnSpan = inputSpan - padFraction;
    if (drawnSpan > 0) divisor = inputSpan / (drawnSpan / factor + padFraction);
  }
  ax.domain = [center + (inputDomain[0] - center) / divisor, center + (inputDomain[1] - center) / divisor];
  setAxisScale(fl, ax);
}

/** the group's scales with the x/y size ratio placeholders resolved */
function finalRatios(group: Record<string, number | string>, fl: SubplotLayout): Record<string, number> {
  const size = fl._size;
  const yRatio = size.h / size.w;
  const out: Record<string, number> = {};
  for (const key of Object.keys(group)) {
    let val = group[key];
    if (typeof val === 'string') {
      const prefix = val.match(/^[xy]*/)![0];
      const pLen = prefix.length;
      let n = +val.slice(pLen);
      const mult = prefix.charAt(0) === 'y' ? yRatio : 1 / yRatio;
      for (let j = 0; j < pLen; j++) n *= mult;
      val = n;
    }
    out[key] = val;
  }
  return out;
}

/** constraints.enforce: make every axis of a constraint group keep its relative scale */
export function enforceConstraints(fl: SubplotLayout, extremes: ReadonlyArray<TraceExtremes | null | undefined> = []) {
  for (const group0 of fl._axisConstraintGroups) {
    const group = finalRatios(group0, fl);
    const axisIDs = Object.keys(group);
    let minScale = Infinity;
    let maxScale = 0;
    let matchScale = Infinity;
    const normScales: Record<string, number> = {};
    const axes: Record<string, SubplotAxis> = {};
    let hasAnyDomainConstraint = false;
    for (const id of axisIDs) {
      const ax = (axes[id] = getAxis(fl, id)!);
      if (ax._inputDomain) ax.domain = ax._inputDomain.slice() as [number, number];
      else ax._inputDomain = ax.domain.slice() as [number, number];
      if (!ax._inputRange) ax._inputRange = ax.range.slice() as [number, number];
      setAxisScale(fl, ax);
      // abs: inverted scales still satisfy the constraint
      const normScale = (normScales[id] = Math.abs(ax._m) / group[id]);
      minScale = Math.min(minScale, normScale);
      if (ax.constrain === 'domain' || !ax._constraintShrinkable) matchScale = Math.min(matchScale, normScale);
      delete ax._constraintShrinkable;
      maxScale = Math.max(maxScale, normScale);
      if (ax.constrain === 'domain') hasAnyDomainConstraint = true;
    }
    // already consistent (allowing for rounding)
    if (minScale > ALMOST_EQUAL * maxScale && !hasAnyDomainConstraint) continue;

    for (const id of axisIDs) {
      const normScale = normScales[id];
      const ax = axes[id];
      const mode = ax.constrain;
      // with domain constraints, recompute even at the same scale (constraintoward may have changed)
      if (normScale === matchScale && mode !== 'domain') continue;
      let factor = normScale / matchScale;
      if (mode === 'range') {
        scaleZoom(fl, ax, factor);
        continue;
      }
      const inputDomain = ax._inputDomain!;
      const inputRange = ax._inputRange!;
      const domainShrunk = (ax.domain[1] - ax.domain[0]) / (inputDomain[1] - inputDomain[0]);
      const rangeShrunk = (ax.range[1] - ax.range[0]) / (inputRange[1] - inputRange[0]);
      factor /= domainShrunk;
      if (factor * rangeShrunk < 1) {
        // more magnification than the domain can give: constrict the range instead
        ax.domain = inputDomain.slice() as [number, number];
        scaleZoom(fl, ax, factor);
        continue;
      }
      if (rangeShrunk < 1) {
        // the range was constricted before; back to the domain-constricted regime
        ax.range = inputRange.slice() as [number, number];
        factor *= rangeShrunk;
      }
      if (ax.autorange) {
        // the range was autoranged for the larger domain: re-fit the pads at the new scale,
        // ignoring anything that would need more than the original domain
        const rl0 = ax.range[0];
        const rl1 = ax.range[1];
        const rangeCenter = (rl0 + rl1) / 2;
        let rangeMin = rangeCenter;
        let rangeMax = rangeCenter;
        const halfRange = Math.abs(rl1 - rangeCenter);
        const outerMin = rangeCenter - halfRange * factor * 1.0001;
        const outerMax = rangeCenter + halfRange * factor * 1.0001;
        const extrappad = extraPad(ax);
        updateDomain(fl, ax, factor);
        const m = Math.abs(ax._m);
        const ext = concatExtremes(fl, ax, extremes);
        for (const pt of ext.min) {
          const v = pt.val - padOf(pt, extrappad) / m;
          if (v > outerMin && v < rangeMin) rangeMin = v;
        }
        for (const pt of ext.max) {
          const v = pt.val + padOf(pt, extrappad) / m;
          if (v < outerMax && v > rangeMax) rangeMax = v;
        }
        const domainExpand = (rangeMax - rangeMin) / (2 * halfRange);
        factor /= domainExpand;
        ax.range = rl0 < rl1 ? [rangeMin, rangeMax] : [rangeMax, rangeMin];
      }
      updateDomain(fl, ax, factor);
    }
  }
}

// ---------------------------------------------------------------------------
// axis shifts (axes.draw / drawOne)

/**
 * axes.draw's shift bookkeeping: ax._shift for every axis (px added to its
 * line position). Only autoshift / shift on free y axes move anything; the
 * autoshift amounts depend on the axes drawn before on the same side, through
 * `depth(ax)`, Plotly's ax._fullDepth (the measured distance from the axis
 * line to the far edge of its labels and title). Run after the axes have
 * their ranges, before computeLinePositions.
 */
export function computeAxisShifts(fl: SubplotLayout, depth: (ax: SubplotAxis) => number = () => 0) {
  const fullAxList = listAxes(fl);
  const overlayingShiftedAx: (string | false | undefined)[] = fullAxList.filter((ax) => ax.autoshift).map((ax) => ax.overlaying);
  const axShifts: Record<string, Record<string, number>> = { false: { left: 0, right: 0 } };
  const increment = (ax: SubplotAxis, shiftVal: number, normalize: boolean) => {
    // anchored axes (not overlaying) keep their own bucket
    const overlay = String(ax.anchor !== 'free' && (ax.overlaying === undefined || ax.overlaying === false) ? ax._id : ax.overlaying);
    const adj = normalize ? (ax.side === 'right' ? shiftVal : -shiftVal) : shiftVal;
    const bucket = (axShifts[overlay] ||= {});
    bucket[ax.side] = (bucket[ax.side] || 0) + adj;
  };
  for (const ax of fullAxList) {
    // drawOne bails out for axes without a main subplot
    if (!ax._mainSubplot || !fl._plots[ax._mainSubplot]) continue;
    // (an autoshift axis with nothing to overlay puts undefined in the list, which every axis without overlaying matches)
    ax._shiftPusher = !!ax.autoshift || overlayingShiftedAx.indexOf(ax._id) !== -1 || overlayingShiftedAx.indexOf(ax.overlaying) !== -1;
    if (ax._shiftPusher && ax.anchor === 'free') {
      // half its own line width (Plotly deletes linewidth when there is no line) and inside ticks
      let selfPush = ax.showline ? ax.linewidth / 2 || 0 : 0;
      if (ax.ticks === 'inside') selfPush += ax.ticklen;
      increment(ax, selfPush, true);
      increment(ax, ax.shift || 0, false);
    }
    ax._shift = ax.autoshift ? (axShifts[String(ax.overlaying)]?.[ax.side] ?? 0) : ax.shift || 0;
    if (ax._shiftPusher) increment(ax, depth(ax) || 0, true);
  }
}

// ---------------------------------------------------------------------------
// axis lines (subroutines.lsInner)

const OPPOSITE_SIDE: Record<AxisSide, AxisSide> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };

/** Drawing.crispRound: integer widths of at least 1 (static plots keep the width) */
export function crispRound(lineWidth: unknown, dflt: number, staticPlot = false): number {
  if (!lineWidth || !isNumeric(lineWidth)) return dflt || 0;
  const w = +(lineWidth as number);
  if (staticPlot) return w;
  if (w < 1) return 1;
  return Math.round(w);
}

function shouldShowLinesOrTicks(ax: SubplotAxis, subplot: string): boolean {
  return !!(ax.ticks || ax.showline) && (subplot === ax._mainSubplot || ax.mirror === 'all' || ax.mirror === 'allticks');
}

/** does counterAx draw a line at this side of ax? */
function shouldShowLineThisSide(ax: SubplotAxis, side: AxisSide, counterAx: SubplotAxis): boolean {
  if (!counterAx.showline || !counterAx._lw) return false;
  if (counterAx.mirror === 'all' || counterAx.mirror === 'allticks') return true;
  const anchorAx = counterAx._anchorAxis;
  // free axes only get side lines with all(ticks) mirroring
  if (!anchorAx) return false;
  const sideIndex = FROM_BL[side];
  if (counterAx.side === side) return anchorAx.domain[sideIndex] === ax.domain[sideIndex];
  return !!counterAx.mirror && anchorAx.domain[1 - sideIndex] === ax.domain[1 - sideIndex];
}

/** the line width of the first axis with a line at `side` of ax (counterAx first) */
function findCounterAxisLineWidth(ax: SubplotAxis, side: AxisSide, counterAx: SubplotAxis, axList: SubplotAxis[]): number {
  if (shouldShowLineThisSide(ax, side, counterAx)) return counterAx._lw;
  for (const axi of axList) if (axi._mainAxis === counterAx._mainAxis && shouldShowLineThisSide(ax, side, axi)) return axi._lw;
  return 0;
}

/**
 * lsInner: each axis' crisp line width (_lw), main and mirror line positions
 * (_mainLinePosition / _mainMirrorPosition, px from the paper's top / left),
 * _linepositions for mirror 'all' / 'allticks', and every subplot's x / y
 * axis-line paths (plotinfo.xlines / ylines). Free y axes include ax._shift
 * (computeAxisShifts) in their path.
 */
export function computeLinePositions(fl: SubplotLayout, opts: { staticPlot?: boolean } = {}) {
  const gs = fl._size;
  const pad = gs.p;
  const axList = listAxes(fl);

  const getLinePosition = (ax: SubplotAxis, counterAx: SubplotAxis | null, side: AxisSide): number => {
    const lwHalf = ax._lw / 2;
    if (ax._id.charAt(0) === 'x') {
      if (!counterAx) return gs.t + gs.h * (1 - (ax.position || 0)) + (lwHalf % 1);
      else if (side === 'top') return counterAx._offset - pad - lwHalf;
      return counterAx._offset + counterAx._length + pad + lwHalf;
    }
    if (!counterAx) return gs.l + gs.w * (ax.position || 0) + (lwHalf % 1);
    else if (side === 'right') return counterAx._offset + counterAx._length + pad + lwHalf;
    return counterAx._offset - pad - lwHalf;
  };

  for (const ax of axList) {
    const counterAx = ax._anchorAxis;
    ax._linepositions = {};
    // Plotly deletes linewidth when there is no line, so those axes count as 1px
    ax._lw = crispRound(ax.showline ? ax.linewidth : undefined, 1, opts.staticPlot);
    ax._mainLinePosition = getLinePosition(ax, counterAx, ax.side);
    ax._mainMirrorPosition = ax.mirror && counterAx ? getLinePosition(ax, counterAx, OPPOSITE_SIDE[ax.side]) : null;
  }

  for (const subplot of fl._subplots.cartesian) {
    const plotinfo = fl._plots[subplot];
    if (!plotinfo) continue;
    const xa = plotinfo.xaxis;
    const ya = plotinfo.yaxis;

    let xPath = 'M0,0';
    if (shouldShowLinesOrTicks(xa, subplot)) {
      // x lines reach into the corners where they meet y lines
      const leftYLineWidth = findCounterAxisLineWidth(xa, 'left', ya, axList);
      const xLinesXLeft = xa._offset - (leftYLineWidth ? pad + leftYLineWidth : 0);
      const rightYLineWidth = findCounterAxisLineWidth(xa, 'right', ya, axList);
      const xLinesXRight = xa._offset + xa._length + (rightYLineWidth ? pad + rightYLineWidth : 0);
      const xLinesYBottom = getLinePosition(xa, ya, 'bottom');
      const xLinesYTop = getLinePosition(xa, ya, 'top');
      const xLinePath = (y: number) => 'M' + xLinesXLeft + ',' + y + 'H' + xLinesXRight;
      const xLinePathFree = (y: number) => 'M' + xa._offset + ',' + y + 'h' + xa._length;
      const extraSubplot = !xa._anchorAxis || subplot !== xa._mainSubplot;
      if (extraSubplot && (xa.mirror === 'allticks' || xa.mirror === 'all')) xa._linepositions[subplot] = [xLinesYBottom, xLinesYTop];
      xPath = mainPath(xa, subplot, xLinePath, xLinePathFree);
      if (extraSubplot && xa.showline && (xa.mirror === 'all' || xa.mirror === 'allticks')) xPath += xLinePath(xLinesYBottom) + xLinePath(xLinesYTop);
    }
    plotinfo.xlines = { d: xPath, strokeWidth: xa._lw, stroke: xa.showline ? xa.linecolor : 'rgba(0,0,0,0)', layer: xa.layer === 'below traces' ? 'below' : 'above' };

    let yPath = 'M0,0';
    if (shouldShowLinesOrTicks(ya, subplot)) {
      // y lines meeting x axes only grow by margin.pad: the x lines fill the corners
      const connectYBottom = findCounterAxisLineWidth(ya, 'bottom', xa, axList);
      const yLinesYBottom = ya._offset + ya._length + (connectYBottom ? pad : 0);
      const connectYTop = findCounterAxisLineWidth(ya, 'top', xa, axList);
      const yLinesYTop = ya._offset - (connectYTop ? pad : 0);
      const yLinesXLeft = getLinePosition(ya, xa, 'left');
      const yLinesXRight = getLinePosition(ya, xa, 'right');
      const yLinePath = (x: number) => 'M' + x + ',' + yLinesYTop + 'V' + yLinesYBottom;
      const yLinePathFree = (x: number) => 'M' + (ya._shift !== undefined ? x + ya._shift : x) + ',' + ya._offset + 'v' + ya._length;
      const extraSubplot = !ya._anchorAxis || subplot !== ya._mainSubplot;
      if (extraSubplot && (ya.mirror === 'allticks' || ya.mirror === 'all')) ya._linepositions[subplot] = [yLinesXLeft, yLinesXRight];
      yPath = mainPath(ya, subplot, yLinePath, yLinePathFree);
      if (extraSubplot && ya.showline && (ya.mirror === 'all' || ya.mirror === 'allticks')) yPath += yLinePath(yLinesXLeft) + yLinePath(yLinesXRight);
    }
    plotinfo.ylines = { d: yPath, strokeWidth: ya._lw, stroke: ya.showline ? ya.linecolor : 'rgba(0,0,0,0)', layer: ya.layer === 'below traces' ? 'below' : 'above' };
  }
}

function mainPath(ax: SubplotAxis, subplot: string, pathFn: (v: number) => string, pathFnFree: (v: number) => string): string {
  if (!ax.showline || subplot !== ax._mainSubplot) return '';
  if (!ax._anchorAxis) return pathFnFree(ax._mainLinePosition);
  let out = pathFn(ax._mainLinePosition);
  if (ax.mirror) out += pathFn(ax._mainMirrorPosition!);
  return out;
}

// ---------------------------------------------------------------------------
// all phases

export interface LayoutSubplotsOptions extends SubplotDefaultsOptions {
  /** the plot area after margin pushes (legend, colour bars, automargin); default: from the margins */
  size?: FullLayout['_size'];
  /** trace i's _extremes by axis id; null for traces that are not visible: true */
  extremes?: ReadonlyArray<TraceExtremes | null | undefined>;
  /** measured axis depth (Plotly's ax._fullDepth) for autoshift */
  depth?: (ax: SubplotAxis) => number;
  staticPlot?: boolean;
}

/** supplySubplotDefaults, then autorange + constraints, shifts and axis lines. */
export function layoutSubplots(layoutIn: Obj, data: readonly unknown[], opts: LayoutSubplotsOptions = {}): SubplotLayout {
  // the axes keep the scales from the margins alone (Plotly's calc-time
  // setScale) until doAutoRange rescales each one to the final plot area
  const fl = supplySubplotDefaults(layoutIn, data, opts);
  if (opts.size) fl._size = { ...opts.size };
  doAutoRangeAndConstraints(fl, opts.extremes ?? []);
  computeAxisShifts(fl, opts.depth);
  computeLinePositions(fl, { staticPlot: opts.staticPlot });
  return fl;
}

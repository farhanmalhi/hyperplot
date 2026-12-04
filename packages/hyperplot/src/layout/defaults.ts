/**
 * Defaults for the accelerated subset, mirroring plotly.js v4 supplyDefaults
 * (layout_attributes, cartesian axis defaults, scatter/scattergl defaults).
 */
import type { RGBA, TraceStyle } from '../engine/protocol';
import { layerRank } from '../engine/order';
import { parseColor } from '../util/color';
import { toLog, toLogClipped, type TickAxis } from './ticks';
import type { ThemeTokens } from './theme';
import { dateTime2ms, isNumeric, ms2DateTime } from './dates';
import { CategoryList, categoryOrderDefaults, type CategoryOrder } from './category';
import { colorscaleLUT, hasColorscale, type FullColorscale } from './colorscale';

export const DEFAULT_COLORWAY = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd',
  '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf',
];
export const DEFAULT_FONT = { family: '"Open Sans", verdana, arial, sans-serif', size: 12, color: '#444' };
const PTS_LINESONLY = 20;

type Obj = Record<string, any>;

export interface Font {
  family: string;
  size: number;
  color: string;
}

/** Cartesian axis types with a layout port (log and category: see ticks.ts / category.ts). */
export type AxisType = 'linear' | 'date' | 'log' | 'category';

/**
 * The full axis. Linearized (l) values: data for linear, ms for date, log10
 * for log, the category index for category. `range` is kept in l units, which
 * is also Plotly's `range` for linear, log and category axes (dates write
 * back as strings through l2r).
 */
export interface FullAxis extends TickAxis {
  _id: 'x' | 'y';
  _name: 'xaxis' | 'yaxis';
  type: AxisType;
  /** category axes only (category_order_defaults) */
  categoryorder?: CategoryOrder;
  categoryarray?: unknown[];
  /** log axes only: labels between powers of ten on 'D1'/'D2' ticks */
  minorloglabels?: 'small digits' | 'complete' | 'none';
  /** ax._categories / ax._categoriesMap; empty on non-category axes, like Plotly after calc */
  _categories: unknown[];
  _categoriesMap: Record<string, number>;
  /** the list behind _categories and the category converters (setAxisCategories swaps it) */
  _categoryList: CategoryList;
  autorange: boolean | 'reversed';
  rangemode: 'normal' | 'tozero' | 'nonnegative';
  showgrid: boolean;
  gridcolor: string;
  gridwidth: number;
  zeroline: boolean;
  zerolinecolor: string;
  zerolinewidth: number;
  showticklabels: boolean;
  tickfont: Font;
  ticks: '' | 'outside' | 'inside';
  ticklen: number;
  tickwidth: number;
  tickcolor: string;
  showline: boolean;
  linecolor: string;
  linewidth: number;
  fixedrange: boolean;
  title: { text: string; font: Font; standoff: number };
  domain: [number, number];
  side: 'bottom' | 'left';
  _offset: number;
  _m: number;
  _b: number;
  l2p(v: number): number;
  p2l(px: number): number;
  /** log: `clip` puts nonpositive values far below the range instead of NaN; category: adds new categories */
  d2l(v: unknown, clip?: boolean): number;
  /** category: the category name (may be a non-string, e.g. a boolean) */
  l2d(v: number): number | string;
  r2l(v: unknown): number;
  l2r(v: number): number | string;
  /** log: c is the data value; `clip` as in d2l */
  c2p(v: number, clip?: boolean): number;
  p2c(px: number): number;
  d2p(v: unknown, clip?: boolean): number;
  p2d(px: number): number | string;
  /** category: adds new categories (setCategoryIndex) */
  d2c(v: unknown): number;
  c2d(v: number): number | string;
  /** calcdata to linearized: log10 on log axes, identity otherwise */
  c2l(v: unknown): number;
  l2c(v: number): number;
}

export interface FullLayout {
  width: number;
  height: number;
  autosize: boolean;
  margin: { l: number; r: number; t: number; b: number; pad: number; autoexpand: boolean };
  paper_bgcolor: string;
  plot_bgcolor: string;
  font: Font;
  title: { text: string; font: Font };
  showlegend: boolean;
  /** legend/defaults.js (null when no legend is drawn) */
  legend?: import('../overlay/legend').FullLegend | null;
  hovermode: 'closest' | false;
  hoverdistance: number;
  dragmode: 'zoom' | 'pan' | false;
  separators: string;
  colorway: string[];
  xaxis: FullAxis;
  yaxis: FullAxis;
  uirevision: unknown;
  _size: { l: number; r: number; t: number; b: number; w: number; h: number; p: number };
  _hyperplot: true;
  [key: string]: unknown;
}

export interface FullTrace {
  type: 'scatter' | 'scattergl' | 'heatmap';
  index: number;
  _input: Obj;
  _length: number;
  name: string;
  uid: string;
  visible: boolean | 'legendonly';
  mode: string;
  opacity: number;
  hoverinfo: string;
  /** axis ids ('x', 'x2'): cleaned by subplots.ts traceAxisId */
  xaxis: string;
  yaxis: string;
  marker: { color: string; size: number; opacity: number; symbol: 'circle' };
  line: { color: string; width: number; dash: 'solid'; shape: 'linear' };
  _rgba: { marker: RGBA; line: RGBA };
  [key: string]: unknown;
}

function pick<T>(v: unknown, dflt: T, ok: (v: unknown) => boolean = (x) => x !== undefined && x !== null): T {
  return ok(v) ? (v as T) : dflt;
}
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const nonNeg = (v: unknown) => num(v) && (v as number) >= 0;
const str = (v: unknown) => typeof v === 'string';
const bool = (v: unknown) => typeof v === 'boolean';
const color = (v: unknown) => typeof v === 'string' && parseColor(v) !== null;

function fontDefaults(f: Obj | undefined, base: Font, sizeOverride?: number): Font {
  f = f || {};
  return {
    family: pick(f.family, base.family, str),
    size: pick(f.size, sizeOverride ?? base.size, nonNeg),
    color: pick(f.color, base.color, color),
  };
}

export function arrayLength(v: unknown): number {
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return (v as ArrayLike<number>).length;
  return 0;
}

/** Number of points (Plotly trace._length): min of provided coordinate arrays. */
export function traceLength(t: Obj): number {
  const hasX = t.x !== undefined && t.x !== null;
  const hasY = t.y !== undefined && t.y !== null;
  if (hasX && hasY) return Math.min(arrayLength(t.x), arrayLength(t.y));
  if (hasY) return arrayLength(t.y);
  if (hasX) return arrayLength(t.x);
  return 0;
}

/** Heatmap z as rows x cols (Plotly: z[row][col], ragged rows padded with gaps). */
export function heatmapShape(z: unknown): { rows: number; cols: number } {
  if (!Array.isArray(z)) return { rows: 0, cols: 0 };
  let cols = 0;
  for (const row of z) if (Array.isArray(row) || ArrayBuffer.isView(row)) cols = Math.max(cols, (row as ArrayLike<unknown>).length);
  return { rows: z.length, cols };
}

/**
 * plots.supplyTraceDefaults. `colorIndex` counts only earlier traces whose
 * input isn't `visible: false` (plots.supplyDataDefaults colorCnt).
 */
export function supplyTraceDefaults(
  input: Obj,
  index: number,
  layout: Pick<FullLayout, 'colorway'>,
  dataLength: number,
  colorIndex = index,
  axes: { xaxis: string; yaxis: string } = { xaxis: 'x', yaxis: 'y' },
): FullTrace {
  if (input.type === 'heatmap') {
    const { rows, cols } = heatmapShape(input.z);
    const dflt = layout.colorway[colorIndex % layout.colorway.length];
    const rgba = parseColor(dflt)!;
    const t: FullTrace = {
      type: 'heatmap',
      index,
      _input: input,
      _length: rows * cols,
      name: input.name !== undefined && input.name !== null ? String(input.name) : `trace ${index}`,
      uid: input.uid !== undefined ? String(input.uid) : `hp-${index}`,
      visible: rows * cols === 0 ? false : pick(input.visible, true, (v) => v === true || v === false || v === 'legendonly'),
      mode: '',
      opacity: pick(input.opacity, 1, num),
      // plots.supplyTraceDefaults: hoverinfo isn't coerced on hovertemplate traces
      hoverinfo: input.hovertemplate ? 'all' : pick(input.hoverinfo, dataLength === 1 ? 'x+y+z+text' : 'all', str),
      xaxis: axes.xaxis,
      yaxis: axes.yaxis,
      marker: { color: dflt, size: 6, opacity: 1, symbol: 'circle' },
      line: { color: dflt, width: 0, dash: 'solid', shape: 'linear' },
      _rgba: { marker: rgba, line: rgba },
      zsmooth: input.zsmooth === 'fast' || input.zsmooth === 'best' ? input.zsmooth : false,
      _rows: rows,
      _cols: cols,
    };
    for (const k of ['x', 'y', 'z', 'x0', 'dx', 'y0', 'dy', 'text', 'hovertext', 'customdata', 'meta', ...HOVER_KEYS]) if (input[k] !== undefined) t[k] = input[k];
    return t;
  }
  const len = traceLength(input);
  const colorway = layout.colorway;
  const dflt = colorway[colorIndex % colorway.length];
  const m = input.marker || {};
  const l = input.line || {};
  const lineColor = pick(l.color, pick(m.color, dflt, color), color);
  const markerColor = pick(m.color, lineColor, color);
  let visible: boolean | 'legendonly' = pick(input.visible, true, (v) => v === true || v === false || v === 'legendonly');
  if (len === 0) visible = false;
  const mode = pick(input.mode, len < PTS_LINESONLY ? 'lines+markers' : 'lines', str);
  const trace: FullTrace = {
    type: input.type === 'scattergl' ? 'scattergl' : 'scatter',
    index,
    _input: input,
    _length: len,
    name: input.name !== undefined && input.name !== null ? String(input.name) : `trace ${index}`,
    uid: input.uid !== undefined ? String(input.uid) : `hp-${index}`,
    visible,
    mode,
    opacity: pick(input.opacity, 1, num),
    // plots.supplyTraceDefaults: single-trace figures hide the name; hoverinfo
    // isn't coerced on hovertemplate traces
    hoverinfo: input.hovertemplate ? 'all' : pick(input.hoverinfo, dataLength === 1 ? 'x+y+z+text' : 'all', str),
    xaxis: axes.xaxis,
    yaxis: axes.yaxis,
    marker: {
      color: markerColor,
      size: pick(m.size, 6, nonNeg),
      opacity: pick(m.opacity, 1, num),
      symbol: 'circle',
    },
    line: {
      color: lineColor,
      width: pick(l.width, 2, nonNeg),
      dash: 'solid',
      shape: 'linear',
    },
    _rgba: { marker: parseColor(markerColor)!, line: parseColor(lineColor)! },
  };
  for (const k of ['x', 'y', 'x0', 'dx', 'y0', 'dy', 'text', 'hovertext', 'customdata', 'ids', 'meta', 'legendgroup', ...HOVER_KEYS]) {
    if (input[k] !== undefined) trace[k] = input[k];
  }
  return trace;
}

/** hover attributes copied as given (scatter / heatmap defaults coerce them as-is) */
const HOVER_KEYS = ['hovertemplate', 'hovertemplatefallback', 'xhoverformat', 'yhoverformat'];

/** Markers coloured per point through a colour scale (numeric marker.color array). */
export function usesMarkerScale(t: FullTrace): boolean {
  const m = t._input.marker;
  if (t.type === 'heatmap' || !m) return false;
  const c = m.color;
  return (Array.isArray(c) || ArrayBuffer.isView(c)) && hasColorscale(m);
}

/** Worker-side style; `cs` is the trace's resolved colour scale, when it has one. */
export function traceStyle(t: FullTrace, cs: FullColorscale | null = null): TraceStyle {
  if (t.type === 'heatmap') {
    return {
      index: t.index,
      kind: 'heatmap',
      visible: t.visible === true && !!cs,
      lines: false,
      markers: false,
      marker: { size: 0, color: t._rgba.marker, opacity: 1, scale: null },
      line: { width: 0, color: t._rgba.line },
      opacity: t.opacity,
      xaxis: t.xaxis,
      yaxis: t.yaxis,
      rank: layerRank(t.type),
      heatmap: cs ? { scale: { lut: colorscaleLUT(cs.scale, 256, 'heatmap'), min: cs.min, max: cs.max }, smooth: t.zsmooth !== false } : null,
    };
  }
  const modes = t.mode.split('+');
  const scale = cs && usesMarkerScale(t) ? { lut: colorscaleLUT(cs.scale, 256, 'color'), min: cs.min, max: cs.max } : null;
  return {
    index: t.index,
    kind: 'scatter',
    visible: t.visible === true,
    lines: modes.includes('lines'),
    markers: modes.includes('markers'),
    marker: { size: t.marker.size, color: t._rgba.marker, opacity: t.marker.opacity, scale },
    line: { width: t.line.width, color: t._rgba.line },
    opacity: t.opacity,
    heatmap: null,
    xaxis: t.xaxis,
    yaxis: t.yaxis,
    rank: layerRank(t.type),
  };
}

function axisDefaults(
  input: Obj | undefined,
  letter: 'x' | 'y',
  layoutFont: Font,
  separators: string,
  tokens: ThemeTokens | null,
  type: AxisType,
  outerTicks: boolean,
  categories?: CategoryList,
): FullAxis {
  const a = input || {};
  const isDate = type === 'date';
  const isCategory = type === 'category';
  // log ranges are log10 numbers and category ranges index numbers (cleanRange drops category names)
  const toL = isDate ? dateTime2ms : (v: unknown) => (num(v) ? (v as number) : NaN);
  const userRange = Array.isArray(a.range) && a.range.length === 2 ? [toL(a.range[0]), toL(a.range[1])] : null;
  const hasRange = !!userRange && Number.isFinite(userRange[0]) && Number.isFinite(userRange[1]);
  // set_convert dfltRange: dates default to 2000-2001
  const dflt: [number, number] = isDate ? [dateTime2ms('2000-01-01'), dateTime2ms('2001-01-01')] : letter === 'x' ? [-1, 6] : [-1, 4];
  const t = a.title;
  const titleText = typeof t === 'string' ? t : t && typeof t.text === 'string' ? t.text : '';
  const titleFont = fontDefaults(t && typeof t === 'object' ? t.font : undefined, layoutFont, Math.round(layoutFont.size * 1.2));
  const tickfont = fontDefaults(a.tickfont, layoutFont);
  const autorange = a.autorange === 'reversed' ? 'reversed' : a.autorange === false ? false : a.autorange === true ? true : !hasRange;
  const ax = {
    _id: letter,
    _name: letter === 'x' ? 'xaxis' : 'yaxis',
    _letter: letter,
    type,
    autorange,
    range: hasRange ? [userRange![0], userRange![1]] : dflt,
    // range_defaults: rangemode is only coerced for linear axes
    rangemode: type === 'log' || isCategory ? 'normal' : pick(a.rangemode, 'normal', str),
    showgrid: pick(a.showgrid, true, bool),
    gridcolor: pick(a.gridcolor, tokens?.grid ?? '#eee', color),
    gridwidth: pick(a.gridwidth, 1, nonNeg),
    zeroline: pick(a.zeroline, true, bool),
    zerolinecolor: pick(a.zerolinecolor, tokens?.zeroline ?? '#444', color),
    zerolinewidth: pick(a.zerolinewidth, 1, nonNeg),
    showticklabels: pick(a.showticklabels, true, bool),
    tickfont,
    // tick_mark_defaults: 2D maps (heatmaps) and any explicit tick styling default to outside ticks
    ticks: pick(a.ticks, outerTicks || a.ticklen !== undefined || a.tickwidth !== undefined || a.tickcolor !== undefined ? 'outside' : '', str),
    ticklen: pick(a.ticklen, 5, nonNeg),
    tickwidth: pick(a.tickwidth, 1, nonNeg),
    tickcolor: pick(a.tickcolor, tokens?.line ?? '#444', color),
    // line_grid_defaults: setting linecolor/linewidth turns the line on; with
    // no line, linewidth is deleted (and reads as 1 wherever it is used)
    showline: pick(a.showline, color(a.linecolor) || (nonNeg(a.linewidth) && (a.linewidth as number) > 0), bool),
    linecolor: pick(a.linecolor, tokens?.line ?? '#444', color),
    linewidth: pick(a.showline, color(a.linecolor) || (nonNeg(a.linewidth) && (a.linewidth as number) > 0), bool) ? pick(a.linewidth, 1, nonNeg) : 1,
    nticks: pick(a.nticks, 0, nonNeg),
    tickmode: 'auto',
    dtick: 1,
    tick0: 0,
    // category axes take neither (tick_label_defaults / axis_defaults)
    tickformat: isCategory ? '' : pick(a.tickformat, '', str),
    hoverformat: isCategory ? '' : pick(a.hoverformat, '', str),
    exponentformat: pick(a.exponentformat, 'B', str),
    showexponent: pick(a.showexponent, 'all', str),
    minexponent: pick(a.minexponent, 3, nonNeg),
    separatethousands: pick(a.separatethousands, false, bool),
    _separators: separators,
    fixedrange: pick(a.fixedrange, false, bool),
    title: { text: titleText, font: titleFont, standoff: 15 },
    domain: [0, 1],
    side: letter === 'x' ? 'bottom' : 'left',
    _length: 0,
    _offset: 0,
    _m: 1,
    _b: 0,
  } as unknown as FullAxis;
  if (type === 'log') {
    const m = a.minorloglabels;
    ax.minorloglabels = m === 'complete' || m === 'none' ? m : 'small digits';
  }
  let list = categories;
  if (isCategory) {
    const spec = categoryOrderDefaults(a);
    ax.categoryorder = spec.categoryorder;
    if (spec.categoryarray) ax.categoryarray = spec.categoryarray;
    // categoryarray seeds the list (_initialCategories); the data adds the rest
    if (!list) list = new CategoryList(spec.categoryarray);
  }
  setAxisCategories(ax, isCategory && list ? list : new CategoryList());
  attachConverters(ax);
  return ax;
}

/**
 * Point a category axis at its category list (ax._categories,
 * ax._categoriesMap and the d2c/l2d/... converters follow it). Call after
 * building the list from the data (category.ts CategoryBuilder), and again on
 * every new FullAxis unless the list is passed to supplyLayoutDefaults.
 */
export function setAxisCategories(ax: FullAxis, list: CategoryList) {
  ax._categoryList = list;
  ax._categories = list.categories;
  ax._categoriesMap = list.map;
}

/** Lib.ensureNumber */
function ensureNumber(v: unknown): number {
  if (!isNumeric(v)) return NaN;
  const n = Number(v);
  return n > FP_SAFE || n < -FP_SAFE ? NaN : n;
}
const FP_SAFE = Number.MAX_VALUE * 1e-4;

/** Plotly's conversion functions (set_convert.js). */
function attachConverters(ax: FullAxis) {
  if (ax.type === 'log') return attachLogConverters(ax);
  if (ax.type === 'category') return attachCategoryConverters(ax);
  const isDate = ax.type === 'date';
  // linearized values are ms for dates; r/d/c values are date strings (set_convert.js)
  const toL = isDate ? dateTime2ms : (v: unknown) => cleanNumber(v);
  const fromL = isDate ? (v: number) => ms2DateTime(v) : (v: number) => v;
  ax.l2p = (v) => Math.round((ax._b + ax._m * v) * 100) / 100;
  ax.p2l = (px) => (px - ax._b) / ax._m;
  ax.c2p = ax.l2p;
  ax.p2c = ax.p2l;
  ax.d2l = toL;
  ax.d2c = toL;
  ax.r2l = toL;
  ax.l2d = fromL as FullAxis['l2d'];
  ax.c2d = fromL as FullAxis['c2d'];
  ax.l2r = fromL as FullAxis['l2r'];
  ax.d2p = (v) => ax.l2p(toL(v));
  ax.p2d = ((px: number) => fromL(ax.p2l(px))) as FullAxis['p2d'];
  ax.c2l = ensureNumber;
  ax.l2c = ensureNumber;
}

function attachPixelConverters(ax: FullAxis) {
  ax.l2p = (v) => Math.round((ax._b + ax._m * v) * 100) / 100;
  ax.p2l = (px) => (px - ax._b) / ax._m;
}

/**
 * Log axes: d and c are data values, l and r are log10 (set_convert.js).
 * Nonpositive values have no l value (NaN) unless `clip` is set.
 */
function attachLogConverters(ax: FullAxis) {
  attachPixelConverters(ax);
  const fromLog = (v: number) => Math.pow(10, v);
  const log = (v: number, clip?: boolean) => (clip ? toLogClipped(v, ax.range) : toLog(v));
  ax.c2l = (v) => log(v as number);
  ax.l2c = fromLog;
  ax.c2p = (v, clip) => ax.l2p(log(v, clip));
  ax.p2c = (px) => fromLog(ax.p2l(px));
  ax.d2l = (v, clip) => log(cleanNumber(v), clip);
  ax.d2c = cleanNumber;
  ax.r2l = cleanNumber;
  ax.c2d = ensureNumber;
  ax.l2r = ensureNumber;
  ax.l2d = fromLog;
  ax.d2p = (v, clip) => ax.l2p(log(cleanNumber(v), clip));
  ax.p2d = (px) => fromLog(ax.p2l(px));
}

/**
 * Category axes: d is the category (any value), c and l are its index, r is an
 * index or a category name (set_convert.js). d2c/d2l add unseen categories.
 */
function attachCategoryConverters(ax: FullAxis) {
  attachPixelConverters(ax);
  const name = ((v: number) => ax._categoryList.name(v)) as FullAxis['l2d'];
  // r2c: positions or names; anything else lands mid-range (fraction2r(0.5))
  const r2c = (v: unknown) => {
    const i = ax._categoryList.rangePosition(v);
    return Number.isNaN(i) ? (ax.range[0] + ax.range[1]) / 2 : i;
  };
  ax.c2l = ensureNumber;
  ax.l2c = ensureNumber;
  ax.c2p = (v) => ax.l2p(v);
  ax.p2c = (px) => ax.p2l(px);
  ax.d2c = (v) => ax._categoryList.add(v);
  ax.d2l = (v) => ax._categoryList.add(v);
  ax.l2d = name;
  ax.c2d = name;
  ax.r2l = (v) => ax._categoryList.rangePosition(v);
  ax.l2r = ensureNumber;
  ax.d2p = (v) => ax.l2p(r2c(v));
  ax.p2d = ((px: number) => name(ax.p2l(px))) as FullAxis['p2d'];
}

/** Recompute pixel transforms after range or size changes (setScale). */
export function setScale(ax: FullAxis, size: FullLayout['_size']) {
  if (ax._id.charAt(0) === 'x') {
    ax._offset = size.l + ax.domain[0] * size.w;
    ax._length = size.w * (ax.domain[1] - ax.domain[0]);
    ax._m = ax._length / (ax.range[1] - ax.range[0]);
    ax._b = -ax._m * ax.range[0];
  } else {
    ax._offset = size.t + (1 - ax.domain[1]) * size.h;
    ax._length = size.h * (ax.domain[1] - ax.domain[0]);
    ax._m = ax._length / (ax.range[0] - ax.range[1]);
    ax._b = -ax._m * ax.range[1];
  }
}

const JUNK = /^['"%,$#\s']+|[, ]|['"%,$#\s']+$/g;
export function cleanNumber(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string') {
    const s = v.replace(JUNK, '');
    if (s === '') return NaN;
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

export function supplyLayoutDefaults(
  input: Obj,
  measured: { width: number; height: number },
  tokens: ThemeTokens | null = null,
  types: { x: AxisType; y: AxisType } = { x: 'linear', y: 'linear' },
  outerTicks = false,
  /** category lists built from the data (kept across re-layouts such as resize) */
  categories: { x?: CategoryList; y?: CategoryList } = {},
): FullLayout {
  const l = input || {};
  const baseFont = tokens ? { ...DEFAULT_FONT, color: tokens.font ?? DEFAULT_FONT.color, family: tokens.fontFamily ?? DEFAULT_FONT.family } : DEFAULT_FONT;
  const font = fontDefaults(l.font, baseFont);
  const separators = pick(l.separators, '.,', (v) => typeof v === 'string' && v.length >= 1);
  const autosize = pick(l.autosize, !(nonNeg(l.width) && nonNeg(l.height)), bool);
  const width = Math.max(10, nonNeg(l.width) ? l.width : autosize ? measured.width || 700 : 700);
  const height = Math.max(10, nonNeg(l.height) ? l.height : autosize ? measured.height || 450 : 450);
  const mi = l.margin || {};
  const margin = {
    l: pick(mi.l, 80, nonNeg),
    r: pick(mi.r, 80, nonNeg),
    t: pick(mi.t, 100, nonNeg),
    b: pick(mi.b, 80, nonNeg),
    pad: pick(mi.pad, 0, nonNeg),
    autoexpand: pick(mi.autoexpand, true, bool),
  };
  // plots.sanitizeMargins: keep at least a 64px plot area
  const MIN = 64;
  if (margin.l + margin.r > width - MIN) {
    const s = (width - MIN) / (margin.l + margin.r);
    margin.l = Math.floor(margin.l * s);
    margin.r = Math.floor(margin.r * s);
  }
  if (margin.t + margin.b > height - MIN) {
    const s = (height - MIN) / (margin.t + margin.b);
    margin.t = Math.floor(margin.t * s);
    margin.b = Math.floor(margin.b * s);
  }
  const t = l.title;
  const titleText = typeof t === 'string' ? t : t && typeof t.text === 'string' ? t.text : '';
  const full: FullLayout = {
    width,
    height,
    autosize,
    margin,
    paper_bgcolor: pick(l.paper_bgcolor, tokens?.paper ?? '#fff', color),
    plot_bgcolor: pick(l.plot_bgcolor, tokens?.plot ?? '#fff', color),
    font,
    title: { text: titleText, font: fontDefaults(t && typeof t === 'object' ? t.font : undefined, font, Math.round(font.size * 1.4)) },
    showlegend: false,
    hovermode: l.hovermode === false ? false : 'closest',
    hoverdistance: pick(l.hoverdistance, 20, nonNeg),
    dragmode: l.dragmode === 'pan' ? 'pan' : l.dragmode === false ? false : 'zoom',
    separators,
    colorway: pick(l.colorway, tokens?.colorway?.length ? tokens.colorway : DEFAULT_COLORWAY, (v) => Array.isArray(v) && v.length > 0),
    xaxis: axisDefaults(l.xaxis, 'x', font, separators, tokens, types.x, outerTicks, categories.x),
    yaxis: axisDefaults(l.yaxis, 'y', font, separators, tokens, types.y, outerTicks, categories.y),
    uirevision: l.uirevision,
    _size: {
      l: margin.l,
      r: margin.r,
      t: margin.t,
      b: margin.b,
      w: width - margin.l - margin.r,
      h: height - margin.t - margin.b,
      p: margin.pad,
    },
    _hyperplot: true,
  };
  setScale(full.xaxis, full._size);
  setScale(full.yaxis, full._size);
  return full;
}

/**
 * Histogram traces, ported from plotly.js v4.3.1
 * (src/traces/histogram/defaults.js, cross_trace_defaults.js, calc.js,
 * bin_functions.js, norm_functions.js, average.js, bin_label_vals.js,
 * hover.js, event_data.js; src/traces/histogram2d/calc.js, defaults.js,
 * sample_defaults.js; src/plots/cartesian/axes.js autoBin / autoTicks /
 * tickIncrement / tickFirst / hoverLabelText, clean_ticks.js;
 * src/lib/search.js findBin, src/lib/stats.js aggNums / stdev,
 * src/lib/dates.js findExactDates; src/plots/plots.js colour indices).
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * Pure functions, no DOM. Histograms reuse bar.ts for everything after
 * binning: their calcdata is a BarCalcTrace (one item per drawn bin) with
 * `hist` extras for hover and events. Gaps in the samples are NaN (Plotly's
 * BADNUM) in calcdata units.
 *
 * Performance: binning is one pass (uniform bins: a multiply and a floor per
 * sample; month bins: a binary search). Auto-binning is a few O(n) passes:
 * Plotly's distinctVals sort is replaced by an exact O(n) shortcut whenever it
 * can't change the result (see autoBinMinSize), falling back to the sort only
 * for data with many distinct, widely spaced values.
 */
import {
  appendArrayPointValue,
  barColorscales,
  barCrossTraceCalc,
  barCrossTraceDefaults,
  barStyleDefaults,
  coerceBoolean,
  coerceDataArray,
  coerceEnum,
  coerceInteger,
  coerceString,
  distinctSorted,
  distinctVals,
  finishTraceDefaults,
  fxHover,
  handleGroupingDefaults,
  hoverOnBars,
  isArrayOrTypedArray,
  makeCalcdata,
  minRowLength,
  newBarCalc,
  noteCommonUnsupported,
  traceBaseDefaults,
  validateCornerradius,
} from './bar';
import type {
  AlignmentOpts,
  BarAxis,
  BarCalcTrace,
  BarColorscales,
  BarHoverOptions,
  BarHoverPoint,
  BarMode,
  CrossTraceResult,
  FullBarLayout,
  FullBarTrace,
  FxHoverAxis,
  FxHoverOptions,
  FxHoverTrace,
  Letter,
  Orientation,
  TraceDefaultsOptions,
} from './bar';
import {
  cleanDate,
  cleanDateDtick,
  dateTick0,
  dateTickFirst,
  dateTickIncrement,
  isNumeric,
  ms2DateTime,
  ONEAVGMONTH,
  ONEAVGYEAR,
  ONEDAY,
  ONEHOUR,
  ONEMIN,
  ONESEC,
} from './dates';
import { roundUp } from './ticks';

type Obj = Record<string, any>;

export type HistFunc = 'count' | 'sum' | 'avg' | 'min' | 'max';
export type HistNorm = '' | 'percent' | 'probability' | 'density' | 'probability density';
/** a bin size: a number (calcdata units: ms on dates), or 'M<n>' months on date axes */
export type Dtick = number | string;

export interface BinSpecIn {
  start?: unknown;
  end?: unknown;
  size?: unknown;
}

export interface Cumulative {
  enabled: boolean;
  direction?: 'increasing' | 'decreasing';
  currentbin?: 'include' | 'exclude' | 'half';
}

/** The fullData entry of a histogram trace. */
export interface FullHistogramTrace extends FullBarTrace {
  type: 'histogram';
  /** only when the other coordinate holds aggregation data */
  histfunc?: HistFunc;
  histnorm: HistNorm;
  cumulative: Cumulative;
  /** coerced for Plotly.validate only (boolean or unset) */
  autobinx?: boolean;
  autobiny?: boolean;
  /** start/end/size as crossTraceDefaults and calc leave them in fullData */
  xbins?: BinSpecIn;
  ybins?: BinSpecIn;
  nbinsx?: number;
  nbinsy?: number;
  bingroup?: string;
  /** bin group ids (crossTraceDefaults) */
  _xbingroup?: string;
  _ybingroup?: string;
  /** cleanData: a truthy autobinx / autobiny in the input drops it and xbins / ybins */
  _droppedBins?: { x?: boolean; y?: boolean };
}

/** histogram2d (stretch): binned into a heatmap grid */
export interface FullHistogram2dTrace {
  type: 'histogram2d';
  index: number;
  _input: Obj;
  uid: string;
  name: string;
  visible: boolean | 'legendonly';
  _length: number;
  xaxis: string;
  yaxis: string;
  x?: ArrayLike<unknown>;
  y?: ArrayLike<unknown>;
  z?: ArrayLike<unknown>;
  marker?: { color?: unknown };
  histfunc?: HistFunc;
  histnorm: HistNorm;
  autobinx?: boolean;
  autobiny?: boolean;
  xbins?: BinSpecIn;
  ybins?: BinSpecIn;
  nbinsx?: number;
  nbinsy?: number;
  bingroup?: string;
  xbingroup?: string;
  ybingroup?: string;
  _xbingroup?: string;
  _ybingroup?: string;
  _droppedBins?: { x?: boolean; y?: boolean };
  opacity: number;
  showlegend: boolean;
  legendgroup: string;
  hoverinfo: unknown;
  hovertemplate: unknown;
  xhoverformat: string;
  yhoverformat: string;
  _unsupported: string[];
  [key: string]: unknown;
}

type AnyHist = FullHistogramTrace | FullHistogram2dTrace;

const is2dMap = (t: { type: string }) => t.type === 'histogram2d';

// --------------------------------------------------------------------------
// defaults (histogram/defaults.js, histogram2d/defaults.js + sample_defaults.js)
// --------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Obj {
  return Object.prototype.toString.call(v) === '[object Object]' && Object.getPrototypeOf(v) === Object.prototype;
}

function coerceStringArrayOk(v: unknown, dflt: string): unknown {
  return isArrayOrTypedArray(v) ? v : coerceString(v, dflt);
}

/**
 * plot_api/helpers.js cleanData, without mutating the input: a truthy
 * autobinx (autobiny) is deleted along with xbins (ybins), so the trace
 * auto-bins (figures exported with stale bins next to autobinx: true).
 */
function droppedBins(traceIn: Obj): { x?: boolean; y?: boolean } | undefined {
  if (!traceIn.autobinx && !traceIn.autobiny) return undefined;
  const out: { x?: boolean; y?: boolean } = {};
  if (traceIn.autobinx) out.x = true;
  if (traceIn.autobiny) out.y = true;
  return out;
}

/** plots.supplyTraceDefaults + histogram/defaults.js. Bins are coerced cross-trace (histogramCrossTraceDefaults). */
export function supplyHistogramDefaults(traceIn: Obj, opts: TraceDefaultsOptions): FullHistogramTrace {
  const t = traceBaseDefaults('histogram', traceIn, opts) as FullHistogramTrace;
  t.histnorm = '';
  t.cumulative = { enabled: false };
  const dropped = droppedBins(traceIn);
  if (dropped) t._droppedBins = dropped;
  if (!t.visible) return t;

  const x = coerceDataArray(traceIn.x);
  const y = coerceDataArray(traceIn.y);
  if (x) t.x = x;
  if (y) t.y = y;

  const cIn = isPlainObject(traceIn.cumulative) ? traceIn.cumulative : {};
  const enabled = coerceBoolean(cIn.enabled, false);
  t.cumulative = { enabled };
  if (enabled) {
    t.cumulative.direction = coerceEnum(cIn.direction, ['increasing', 'decreasing'] as const, 'increasing');
    t.cumulative.currentbin = coerceEnum(cIn.currentbin, ['include', 'exclude', 'half'] as const, 'include');
  }

  t.text = coerceStringArrayOk(traceIn.text, '');
  const textposition = coerceEnum(traceIn.textposition, ['inside', 'outside', 'auto', 'none'] as const, 'auto');
  if ((t.text || traceIn.texttemplate) && textposition !== 'none') t._unsupported.push('text');
  t.hovertext = coerceStringArrayOk(traceIn.hovertext, '');
  t.hovertemplate = coerceStringArrayOk(traceIn.hovertemplate, '');
  t.hovertemplatefallback = traceIn.hovertemplatefallback === undefined ? '-' : traceIn.hovertemplatefallback === null ? undefined : traceIn.hovertemplatefallback;
  t.xhoverformat = coerceString(traceIn.xhoverformat, '');
  t.yhoverformat = coerceString(traceIn.yhoverformat, '');

  const orientation = coerceEnum(traceIn.orientation, ['v', 'h'] as const, y && !x ? 'h' : 'v');
  t.orientation = orientation;
  const sampleLetter: Letter = orientation === 'v' ? 'x' : 'y';
  const aggLetter: Letter = orientation === 'v' ? 'y' : 'x';

  // `Math.min(a && b)`: with both x and y the length is y's unless x is empty
  const len = x && y ? minRowLength(x) && minRowLength(y) : minRowLength(t[sampleLetter] || []);
  if (!len) {
    t.visible = false;
    return t;
  }
  t._length = len;
  if (isArrayOrTypedArray(t[sampleLetter]?.[0])) t._unsupported.push('multicategory');

  if (t[aggLetter]) t.histfunc = coerceEnum(traceIn.histfunc, ['count', 'sum', 'avg', 'min', 'max'] as const, 'count');
  t.histnorm = coerceEnum(traceIn.histnorm, ['', 'percent', 'probability', 'density', 'probability density'] as const, '');
  // (cleanData already removed a truthy autobin with its bins)
  const autobin = t._droppedBins?.[sampleLetter] ? undefined : coerceBoolean(traceIn['autobin' + sampleLetter], undefined);
  if (autobin !== undefined) t[('autobin' + sampleLetter) as 'autobinx' | 'autobiny'] = autobin;

  barStyleDefaults(traceIn, t, opts.defaultColor);
  noteCommonUnsupported(traceIn, t);
  finishTraceDefaults(t, traceIn, opts);
  return t;
}

/** plots.supplyTraceDefaults + histogram2d/defaults.js (samples, aggregation, histnorm; heatmap style is the heatmap path's). */
export function supplyHistogram2dDefaults(traceIn: Obj, opts: TraceDefaultsOptions): FullHistogram2dTrace {
  const base = traceBaseDefaults('histogram', traceIn, opts);
  const t: FullHistogram2dTrace = {
    type: 'histogram2d',
    index: base.index,
    _input: traceIn,
    uid: base.uid,
    name: base.name,
    visible: base.visible,
    _length: 0,
    xaxis: 'x',
    yaxis: 'y',
    histnorm: '',
    opacity: 1,
    // heatmap-like traces have no legend item (plots.supplyTraceDefaults)
    showlegend: false,
    legendgroup: base.legendgroup,
    hoverinfo: base.hoverinfo,
    hovertemplate: '',
    xhoverformat: '',
    yhoverformat: '',
    _unsupported: base._unsupported,
  };
  const dropped = droppedBins(traceIn);
  if (dropped) t._droppedBins = dropped;
  if (!t.visible) return t;
  const x = coerceDataArray(traceIn.x);
  const y = coerceDataArray(traceIn.y);
  if (x) t.x = x;
  if (y) t.y = y;
  const xlen = minRowLength(x);
  const ylen = minRowLength(y);
  if (!xlen || !ylen) {
    t.visible = false;
    return t;
  }
  t._length = Math.min(xlen, ylen);
  const z = coerceDataArray(traceIn.z);
  if (z) t.z = z;
  const mc = isPlainObject(traceIn.marker) ? coerceDataArray(traceIn.marker.color) : undefined;
  if (mc) t.marker = { color: mc };
  if (z || mc) t.histfunc = coerceEnum(traceIn.histfunc, ['count', 'sum', 'avg', 'min', 'max'] as const, 'count');
  t.histnorm = coerceEnum(traceIn.histnorm, ['', 'percent', 'probability', 'density', 'probability density'] as const, '');
  for (const L of ['x', 'y'] as const) {
    const a = t._droppedBins?.[L] ? undefined : coerceBoolean(traceIn['autobin' + L], undefined);
    if (a !== undefined) t[('autobin' + L) as 'autobinx' | 'autobiny'] = a;
  }
  t.hovertemplate = coerceStringArrayOk(traceIn.hovertemplate, '');
  t.xhoverformat = coerceString(traceIn.xhoverformat, '');
  t.yhoverformat = coerceString(traceIn.yhoverformat, '');
  noteCommonUnsupported(traceIn, t as unknown as FullBarTrace);
  // heatmap style (colorscale, zsmooth, gaps, ...) belongs to the heatmap path
  for (const k of ['zsmooth', 'xgap', 'ygap']) if (traceIn[k]) t._unsupported.push(k);
  finishTraceDefaults(t as unknown as FullBarTrace, traceIn, opts);
  return t;
}

/**
 * plots.supplyDataDefaults colour indices: trace i takes colorway[k % n],
 * k counting the traces before it whose input isn't visible: false.
 */
export function colorIndices(dataIn: readonly Obj[]): number[] {
  const out: number[] = [];
  let cnt = 0;
  for (const t of dataIn) {
    out.push(cnt);
    if (!t || t.visible !== false) cnt++;
  }
  return out;
}

// --------------------------------------------------------------------------
// cross-trace defaults: bin groups (histogram/cross_trace_defaults.js)
// --------------------------------------------------------------------------

/** fullLayout._histogramBinOpts[group] */
export interface BinOpts {
  traces: AnyHist[];
  dirs: Letter[];
  axType: string;
  calendar: string;
  start?: unknown;
  end?: unknown;
  size?: unknown;
  nbins?: number;
  startFound?: boolean;
  endFound?: boolean;
  sizeFound?: boolean;
  nbinsFound?: boolean;
}

export type HistogramBinOpts = Record<string, BinOpts>;

const BINATTRS = [
  { name: 'start', aStr: { x: 'xbins.start', y: 'ybins.start' } },
  { name: 'end', aStr: { x: 'xbins.end', y: 'ybins.end' } },
  { name: 'size', aStr: { x: 'xbins.size', y: 'ybins.size' } },
  { name: 'nbins', aStr: { x: 'nbinsx', y: 'nbinsy' } },
] as const;

function getNested(obj: unknown, path: string): unknown {
  let cur = obj as any;
  for (const p of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

/**
 * A bin attribute of the trace input, as Plotly sees it after cleanData:
 * `autobinx: true` (or y) deletes xbins (ybins) from the input.
 */
function binInput(trace: AnyHist, aStr: string): unknown {
  if (trace._droppedBins && trace._droppedBins[aStr.charAt(0) as Letter] && aStr.slice(1, 5) === 'bins') return undefined;
  return getNested(trace._input, aStr);
}

/** nestedProperty(...).set: null/undefined delete the key, other values create containers */
function setNested(obj: Obj, path: string, v: unknown): void {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (cur[p] === null || typeof cur[p] !== 'object') {
      if (v === undefined || v === null) return;
      cur[p] = {};
    }
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (v === undefined || v === null) delete cur[last];
  else cur[last] = v;
}

/** Lib.coerce of a bin attribute ('any' for start/end/size, integer >= 0 for nbins) into fullData */
function coerceBinAttr(trace: AnyHist, aStr: string, dflt?: unknown): unknown {
  const vIn = binInput(trace, aStr);
  let out: unknown;
  if (aStr.startsWith('nbins')) out = coerceInteger(vIn, dflt === undefined ? 0 : dflt, 0);
  else out = vIn == null ? dflt : vIn;
  setNested(trace as Obj, aStr, out);
  return out === null ? undefined : out;
}

const orientation2binDir = (t: AnyHist): Letter => ((t as FullHistogramTrace).orientation === 'v' ? 'x' : 'y');

/**
 * histogram/cross_trace_defaults.js for one subplot: marker.cornerradius,
 * alignment / offset groups, then the bin groups. Traces "have to match"
 * (share bins) when they're 1D histograms with the same orientation on the
 * subplot in a non-overlay barmode, or in the same alignmentgroup in group
 * mode; others share only through `bingroup`. Start/end/size/nbins come from
 * the first trace in a group that sets them. `axisTypes` are the axes' types.
 * Traces that aren't histograms (or histogram2d) are skipped.
 */
export function histogramCrossTraceDefaults(
  fullData: readonly { type: string }[],
  fullLayout: FullBarLayout | null,
  alignmentOpts: AlignmentOpts,
  axisTypes: { x: string; y: string },
): HistogramBinOpts {
  const allBinOpts: HistogramBinOpts = Object.create(null);
  const histTraces: AnyHist[] = [];
  const mustMatchTracesLookup: Record<string, AnyHist[]> = Object.create(null);
  const mustMatchOrder: string[] = [];
  const otherTracesList: AnyHist[] = [];
  const barmode = fullLayout?.barmode;

  const fillBinOpts = (traceOut: AnyHist, groupName: string | undefined, binDir: Letter) => {
    // N.B. group traces that don't have a bingroup with themselves
    const fallbackGroupName = traceOut.uid + '__' + binDir;
    if (!groupName) groupName = fallbackGroupName;
    const axType = axisTypes[binDir];
    // handleCalendarDefaults only runs for traces that get past the length check, so
    // hidden and empty traces have no <dir>calendar (''), all others 'gregorian'
    const calIn = (traceOut._input as Obj)[binDir + 'calendar'];
    const calendar = traceOut.visible && (traceOut._length as number) > 0 ? (typeof calIn === 'string' && calIn ? calIn : 'gregorian') : '';
    const binOpts = allBinOpts[groupName];
    let needsNewItem = true;
    if (binOpts) {
      if (axType === binOpts.axType && calendar === binOpts.calendar) {
        needsNewItem = false;
        binOpts.traces.push(traceOut);
        binOpts.dirs.push(binDir);
      } else {
        groupName = fallbackGroupName;
      }
    }
    if (needsNewItem) allBinOpts[groupName] = { traces: [traceOut], dirs: [binDir], axType, calendar };
    traceOut[('_' + binDir + 'bingroup') as '_xbingroup'] = groupName;
  };

  for (const t of fullData) {
    if (t.type !== 'histogram' && t.type !== 'histogram2d') continue;
    const traceOut = t as AnyHist;
    histTraces.push(traceOut);
    delete traceOut._xautoBinFinished;
    delete traceOut._yautoBinFinished;
    if (traceOut.type === 'histogram') {
      const h = traceOut as FullHistogramTrace;
      // (Lib.coerce treats null as unset: the layout default applies)
      const crIn = getNested(h._input, 'marker.cornerradius');
      const r = validateCornerradius(crIn == null ? fullLayout?.barcornerradius : crIn);
      if (h.marker) {
        h.marker.cornerradius = r;
        if (r && h.visible) h._unsupported.push('marker.cornerradius');
      }
      // alignmentgroup before bingroup: traces in the same alignmentgroup have to match
      handleGroupingDefaults(h._input, h, alignmentOpts, barmode);
    }
  }

  for (const traceOut of histTraces) {
    let groupName = '';
    if (!is2dMap(traceOut)) {
      const h = traceOut as FullHistogramTrace;
      const binDir = orientation2binDir(h);
      if (barmode === 'group' && h.alignmentgroup) {
        const pa = binDir === 'x' ? h.xaxis : h.yaxis;
        const aGroupId = String(pa) + h.orientation;
        if ((alignmentOpts[aGroupId] || {})[h.alignmentgroup]) groupName = aGroupId;
      }
      if (!groupName && barmode !== 'overlay') groupName = String(h.xaxis) + String(h.yaxis) + binDir;
    }
    if (groupName) {
      if (!mustMatchTracesLookup[groupName]) {
        mustMatchTracesLookup[groupName] = [];
        mustMatchOrder.push(groupName);
      }
      mustMatchTracesLookup[groupName].push(traceOut);
    } else otherTracesList.push(traceOut);
  }

  for (const name of mustMatchOrder) {
    const traces = mustMatchTracesLookup[name];
    // no need to 'force' anything when a single trace is detected as "must match"
    if (traces.length === 1) {
      otherTracesList.push(traces[0]);
      continue;
    }
    const first = traces[0];
    const binGroupFound = (first.bingroup = coerceString(first._input.bingroup, ''));
    const groupName = binGroupFound || name;
    for (const traceOut of traces) {
      traceOut.bingroup = groupName;
      fillBinOpts(traceOut, groupName, orientation2binDir(traceOut));
    }
  }

  for (const traceOut of otherTracesList) {
    const binGroup = (traceOut.bingroup = coerceString(traceOut._input.bingroup, ''));
    if (is2dMap(traceOut)) {
      for (const binDir of ['x', 'y'] as const) {
        const key = (binDir + 'bingroup') as 'xbingroup';
        const v = coerceString(traceOut._input[key], binGroup ? binGroup + '__' + binDir : undefined);
        if (v !== undefined) (traceOut as FullHistogram2dTrace)[key] = v;
        fillBinOpts(traceOut, v, binDir);
      }
    } else fillBinOpts(traceOut, binGroup, orientation2binDir(traceOut));
  }

  // coerce bin attrs!
  for (const groupName in allBinOpts) {
    const binOpts = allBinOpts[groupName];
    const traces = binOpts.traces;
    for (const spec of BINATTRS) {
      const attr = spec.name;
      // nbins is moot if we have a size (size comes first)
      if (attr === 'nbins' && binOpts.sizeFound) continue;
      let i = 0;
      let binDir: Letter = binOpts.dirs[0];
      let aStr: string = spec.aStr[binDir];
      for (; i < traces.length; i++) {
        binDir = binOpts.dirs[i];
        aStr = spec.aStr[binDir];
        // (nestedProperty().get() reads null as undefined)
        if (binInput(traces[i], aStr) != null) {
          (binOpts as Obj)[attr] = coerceBinAttr(traces[i], aStr);
          (binOpts as Obj)[attr + 'Found'] = true;
          break;
        }
      }
      // start and end are coerced anyway, in case a trace restricts its data to a range
      if (attr === 'start' || attr === 'end') {
        for (; i < traces.length; i++) {
          if (traces[i][('_' + binDir + 'bingroup') as '_xbingroup']) coerceBinAttr(traces[i], aStr, undefined);
        }
      }
      if (attr === 'nbins' && !binOpts.sizeFound && !binOpts.nbinsFound) {
        binOpts.nbins = coerceBinAttr(traces[0], aStr) as number;
      }
    }
  }
  return allBinOpts;
}

/**
 * Bar and histogram cross-trace defaults in Plotly's order (each module's
 * crossTraceDefaults runs once, in the order the modules first appear among
 * visible: true traces; a module with no visible: true trace is skipped).
 */
export function barLikeCrossTraceDefaults(
  fullData: readonly { type: string; visible: boolean | 'legendonly' }[],
  fullLayout: FullBarLayout | null,
  axisTypes: { x: string; y: string },
): { alignmentOpts: AlignmentOpts; binOpts: HistogramBinOpts } {
  const alignmentOpts: AlignmentOpts = Object.create(null);
  let binOpts: HistogramBinOpts = Object.create(null);
  const order: string[] = [];
  for (const t of fullData) {
    if (t.visible !== true) continue;
    const m = t.type === 'histogram2d' ? 'histogram' : t.type;
    if ((m === 'bar' || m === 'histogram') && order.indexOf(m) === -1) order.push(m);
  }
  for (const m of order) {
    if (m === 'bar') barCrossTraceDefaults(fullData as FullBarTrace[], fullLayout, alignmentOpts);
    else binOpts = histogramCrossTraceDefaults(fullData, fullLayout, alignmentOpts, axisTypes);
  }
  return { alignmentOpts, binOpts };
}

// --------------------------------------------------------------------------
// axes.js tick helpers on plain values (the dummy axes of autoBin)
// --------------------------------------------------------------------------

const roundBase10 = [2, 5, 10];
const roundBase24 = [1, 2, 3, 6, 12];
const roundBase60 = [1, 2, 5, 10, 15, 30];
const roundDays = [1, 2, 3, 7, 14];
const roundDTick = (rough: number, base: number, set: number[]) => base * roundUp(rough / base, set);

/** axes.tickIncrement for numeric and 'M<n>' steps */
export function tickIncrement(x: number, dtick: Dtick, axrev = false): number {
  return dateTickIncrement(x, dtick, axrev);
}

/** axes.tickFirst on a linear or date axis: `range` and `tick0` linearized (tick0 may be a date string) */
function tickFirst(range: [number, number], dtick: Dtick, tick0: number | string): number {
  return dateTickFirst({ range, dtick, tick0 });
}

/** axes.autoTicks for a linear or date (dummy) axis without tickformat */
function autoTicks(type: string, roughDTick: number): { dtick: Dtick; tick0: number | string } {
  const getBase = (v: number) => Math.pow(v, Math.floor(Math.log(roughDTick) / Math.LN10));
  let dtick: Dtick;
  let tick0: number | string;
  if (type === 'date') {
    tick0 = dateTick0(0);
    // the criteria are all based on the rough spacing being > half of the final unit
    const roughX2 = 2 * roughDTick;
    if (roughX2 > ONEAVGYEAR) {
      roughDTick /= ONEAVGYEAR;
      dtick = 'M' + 12 * roundDTick(roughDTick, getBase(10), roundBase10);
    } else if (roughX2 > ONEAVGMONTH) {
      roughDTick /= ONEAVGMONTH;
      dtick = 'M' + roundDTick(roughDTick, 1, roundBase24);
    } else if (roughX2 > ONEDAY) {
      dtick = roundDTick(roughDTick, ONEDAY, roundDays);
      // week ticks on Sunday
      tick0 = dateTick0(1);
    } else if (roughX2 > ONEHOUR) dtick = roundDTick(roughDTick, ONEHOUR, roundBase24);
    else if (roughX2 > ONEMIN) dtick = roundDTick(roughDTick, ONEMIN, roundBase60);
    else if (roughX2 > ONESEC) dtick = roundDTick(roughDTick, ONESEC, roundBase60);
    else dtick = roundDTick(roughDTick, getBase(10), roundBase10);
  } else {
    // auto ticks always start at 0
    tick0 = 0;
    dtick = roundDTick(roughDTick, getBase(10), roundBase10);
  }
  if (dtick === 0) dtick = 1;
  return { dtick, tick0 };
}

/** clean_ticks.dtick for a linear or date axis */
function cleanDtick(dtick: unknown, type: string): Dtick {
  if (type === 'date') return cleanDateDtick(dtick);
  if (!dtick) return 1;
  if (isNumeric(dtick)) {
    const n = Number(dtick);
    return n <= 0 ? 1 : n;
  }
  return 1;
}

/** r2c / c2r of the axis (calendar-free) */
function r2c(pa: BarAxis, v: unknown): number {
  const l = pa.r2l(v);
  return pa.type === 'log' ? Math.pow(10, l) : l;
}
function c2r(pa: BarAxis, v: number): unknown {
  // linear / category c2r is Lib.ensureNumber: BADNUM beyond ±FP_SAFE (so a bin
  // bound out there is unset in fullData, and nothing is binned)
  const r = pa.type === 'log' ? pa.c2l(v) : pa.type === 'date' ? pa.l2r(v) : isNumeric(v) && Math.abs(v) <= FP_SAFE ? +v : NaN;
  return (typeof r === 'number' && Number.isNaN(r)) || r === '' ? undefined : r;
}
const FP_SAFE = Number.MAX_VALUE * 1e-4;

/** BADNUM-aware equality: two invalid values are equal (undefined === undefined in Plotly) */
const sameNum = (a: number, b: number) => a === b || (Number.isNaN(a) && Number.isNaN(b));

// --------------------------------------------------------------------------
// autoBin (axes.js)
// --------------------------------------------------------------------------

export interface AutoBinSpec {
  /** range ('r') values: numbers, date strings, log10 on log axes; NaN / '' when invalid */
  start: unknown;
  end: unknown;
  size: Dtick;
  _dataSpan: number;
}

interface SampleStats {
  /** finite values */
  count: number;
  /** Lib.aggNums(min / max) (the last sample when none is finite, false-y 0 for no samples) */
  min: number;
  max: number;
  /** ±Infinity among the samples (typed arrays on linear / log axes keep them) */
  hasInf: boolean;
}

function sampleStats(data: ArrayLike<number>): SampleStats {
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  let hasInf = false;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v - v !== 0) {
      // NaN / ±Infinity
      if (v === Infinity || v === -Infinity) hasInf = true;
      continue;
    }
    count++;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!count) {
    // aggNums returns the last value when nothing is numeric (false for no data)
    const last = data.length ? data[data.length - 1] : 0;
    min = max = last;
  }
  return { count, min, max, hasInf };
}

/**
 * Lib.stdev (Lib.mean, Lib.variance) over the finite values, two passes as
 * Plotly, with aggNums' quirk: once the running total is not numeric (it
 * overflowed to ±Infinity) it restarts from the next raw value. So data near
 * ±1e300 gives a finite stdev in Plotly, not Infinity.
 */
function stdev(data: ArrayLike<number>, count: number): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (sum - sum !== 0) sum = v;
    else if (v - v === 0) sum += v;
  }
  const mean = sum / count;
  let acc = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (acc - acc !== 0) acc = v;
    else if (v - v === 0) acc += Math.pow(v - mean, 2);
  }
  return Math.sqrt(acc / count);
}

const EXACT_SORT_LIMIT = 1 << 16;
const SAMPLE_SIZE = 1 << 16;
const HASH_CAP = 1 << 18;

function finiteValues(data: ArrayLike<number>, count: number): Float64Array {
  const out = new Float64Array(count);
  let k = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v - v === 0) out[k++] = v;
  }
  return out;
}

/** distinctVals(data).minDiff by sorting the finite values */
function exactMinDiff(data: ArrayLike<number>, count: number): number {
  return distinctSorted(finiteValues(data, count).sort()).minDiff;
}

/**
 * distinctVals' walk over sorted unique values, with the lumping threshold of
 * the full data (duplicates never start a new value, so they can be dropped).
 */
function minDiffOfUnique(sortedUnique: Float64Array, count: number): number {
  const n = sortedUnique.length;
  let minDiff = sortedUnique[n - 1] - sortedUnique[0] || 1;
  const errDiff = minDiff / (count - 1 || 1) / 10000;
  let preV = sortedUnique[0];
  for (let i = 1; i < n; i++) {
    const v = sortedUnique[i];
    const diff = v - preV;
    if (diff > errDiff) {
      minDiff = Math.min(minDiff, diff);
      preV = v;
    }
  }
  return minDiff;
}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** the distinct finite values (0 for -0), or null past `cap` of them */
function distinctFinite(data: ArrayLike<number>, cap: number): Float64Array | null {
  let size = 1024;
  let mask = size - 1;
  let keys = new Float64Array(size);
  let used = new Uint8Array(size);
  let n = 0;
  const insert = (v: number): boolean => {
    f64[0] = v;
    let h = Math.imul(u32[0] ^ Math.imul(u32[1], 0x9e3779b1), 0x85ebca6b);
    h ^= h >>> 15;
    let j = h & mask;
    while (used[j]) {
      if (keys[j] === v) return false;
      j = (j + 1) & mask;
    }
    used[j] = 1;
    keys[j] = v;
    return true;
  };
  for (let i = 0; i < data.length; i++) {
    const v = data[i] + 0; // -0 -> 0
    if (v - v !== 0) continue;
    if (insert(v) && ++n * 2 > size) {
      if (n > cap) return null;
      const oldKeys = keys;
      const oldUsed = used;
      size *= 2;
      mask = size - 1;
      keys = new Float64Array(size);
      used = new Uint8Array(size);
      for (let k = 0; k < oldKeys.length; k++) if (oldUsed[k]) insert(oldKeys[k]);
    }
  }
  const out = new Float64Array(n);
  let k = 0;
  for (let j = 0; j < size; j++) if (used[j]) out[k++] = keys[j];
  return out;
}

/**
 * The `size0` of axes.autoBin's totally-auto branch:
 *   max(minSize, 2 * stdev / n^(0.4 | 0.25))
 * with minSize the 'nice' rounded-down minimum difference between distinct
 * values (Lib.distinctVals). minSize never exceeds that minimum difference, so
 * whenever two samples are provably closer than the stdev term, the stdev
 * term wins and the O(n log n) sort is skipped. Otherwise the minimum
 * difference is computed exactly from the distinct values (hashing them, so
 * integer and quantized data stay O(n)), sorting only past HASH_CAP distinct
 * values.
 */
function autoBinSize0(data: ArrayLike<number>, stats: SampleStats, is2d: boolean): number {
  const { count } = stats;
  // distinctVals keeps ±Infinity (sorted to an end), so its minDiff is Infinity
  // and size0 is not numeric: the fallback size applies
  if (stats.hasInf) return 1;
  const sdTerm = (2 * stdev(data, count)) / Math.pow(data.length, is2d ? 0.25 : 0.4);
  const minSizeOf = (minDiff: number) => {
    const msexp = Math.pow(10, Math.floor(Math.log(minDiff) / Math.LN10));
    return msexp * roundUp(minDiff / msexp, [0.9, 1.9, 4.9, 9.9], true);
  };
  let size0: number;
  if (count <= EXACT_SORT_LIMIT) size0 = Math.max(minSizeOf(exactMinDiff(data, count)), sdTerm);
  else {
    // errDiff of distinctVals: values closer than this to the previous kept one are lumped
    const errDiff = (stats.max - stats.min || 1) / (count - 1 || 1) / 10000;
    // proof by sample: two samples a < b with errDiff < b - a means two consecutive
    // kept values within (b - a) + errDiff of each other
    let proven = false;
    if (sdTerm - sdTerm === 0) {
      const sample = new Float64Array(SAMPLE_SIZE);
      const stride = data.length / SAMPLE_SIZE;
      let k = 0;
      for (let s = 0; s < SAMPLE_SIZE; s++) {
        const v = data[Math.floor(s * stride)];
        if (v - v === 0) sample[k++] = v;
      }
      const sorted = sample.subarray(0, k).sort();
      for (let j = 1; j < k && !proven; j++) {
        const d = sorted[j] - sorted[j - 1];
        if (d > errDiff && (d + errDiff) * (1 + 1e-9) <= sdTerm) proven = true;
      }
    }
    if (proven) size0 = sdTerm;
    else {
      const unique = distinctFinite(data, HASH_CAP);
      const minDiff = unique ? minDiffOfUnique(unique.sort(), count) : exactMinDiff(data, count);
      size0 = Math.max(minSizeOf(minDiff), sdTerm);
    }
  }
  // fallback if ax.d2c output BADNUMs
  return isNumeric(size0) ? size0 : 1;
}

/** Lib.findExactDates: fractions of values at whole days / month starts / year starts */
function findExactDates(data: ArrayLike<number>): { exactYears: number; exactMonths: number; exactDays: number } {
  let exactYears = 0;
  let exactMonths = 0;
  let exactDays = 0;
  let blankCount = 0;
  for (let i = 0; i < data.length; i++) {
    const di = data[i];
    if (di - di !== 0) {
      blankCount++;
      continue;
    }
    if (di % ONEDAY) continue;
    // civil date of a day number (proleptic Gregorian, as Date): Hinnant's algorithm
    const z = di / ONEDAY + 719468;
    const era = Math.floor(z / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    if (d === 1) {
      if (mp === 10) exactYears++; // January
      else exactMonths++;
    } else exactDays++;
  }
  exactMonths += exactYears;
  exactDays += exactMonths;
  const dataCount = data.length - blankCount;
  return { exactYears: exactYears / dataCount, exactMonths: exactMonths / dataCount, exactDays: exactDays / dataCount };
}

function autoShiftNumericBins(binStart: number, data: ArrayLike<number>, dtick: number, type: string, dataMin: number, dataMax: number): number {
  let edgecount = 0;
  let midcount = 0;
  let intcount = 0;
  let blankCount = 0;
  const start0 = binStart;
  // is a value within 1% of a bin edge? ((1 + (v - start0) * 100 / dtick) % 100 < 2)
  const nearEdge = (v: number) => {
    const x = 1 + ((v - start0) * 100) / dtick;
    // the remainder of a negative x is <= 0 (NaN for NaN / ±Infinity)
    if (x < 0) return x !== -Infinity;
    if (!(x < 1e15)) return x % 100 < 2;
    // x - 100 * floor(x / 100) is exact here (Sterbenz); the quotient can only
    // round up to the next integer, when the true remainder is close to 100
    const r = x - Math.floor(x / 100) * 100;
    return r >= 0 && r < 2;
  };
  const half = dtick / 2;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (Number.isInteger(v)) intcount++;
    else if (v - v !== 0) blankCount++;
    if (nearEdge(v)) edgecount++;
    if (nearEdge(v + half)) midcount++;
  }
  const dataCount = data.length - blankCount;
  if (intcount === dataCount && type !== 'date') {
    if (dtick < 1) {
      // all integers with bins < 1 (a large nbins): centre the bins on the integers
      binStart = dataMin - 0.5 * dtick;
    } else {
      // start half an integer down to clear up endpoint ambiguity
      binStart -= 0.5;
      if (binStart + dtick < dataMin) binStart += dtick;
    }
  } else if (midcount < dataCount * 0.1) {
    if (edgecount > dataCount * 0.3 || nearEdge(dataMin) || nearEdge(dataMax)) {
      // lots of points at the edge, not many in the middle: shift half a bin
      const binshift = dtick / 2;
      binStart += binStart + binshift < dataMin ? binshift : -binshift;
    }
  }
  return binStart;
}

function autoShiftMonthBins(binStart: number, data: ArrayLike<number>, dtick: string, dataMin: number): number {
  const stats = findExactDates(data);
  // fraction of data points that needs to be an exact value to shift that increment to (near) the bin centre
  const threshold = 0.8;
  if (stats.exactDays > threshold) {
    const numMonths = Number(dtick.slice(1));
    if (stats.exactYears > threshold && numMonths % 12 === 0) {
      // the exact middle of a non-leap-year is 1.5 days into July
      binStart = tickIncrement(binStart, 'M6', true) + ONEDAY * 1.5;
    } else if (stats.exactMonths > threshold) {
      // shift half the longest month
      binStart = tickIncrement(binStart, 'M1', true) + ONEDAY * 15.5;
    } else {
      binStart -= ONEDAY / 2;
    }
    const nextBinStart = tickIncrement(binStart, dtick);
    if (nextBinStart <= dataMin) return nextBinStart;
  }
  return binStart;
}

/**
 * axes.autoBin: 'nice' bins for samples `data` (calcdata units) on axis `ax`.
 * `size` (an explicit bin size) or `nbins` steer the size; otherwise it comes
 * from the spread of the data. Log axes bin linearly in data space; category
 * axes in whole categories.
 */
export function autoBin(data: ArrayLike<number>, ax: BarAxis, nbins: number | undefined, is2d: boolean, size: unknown): AutoBinSpec {
  const stats = sampleStats(data);
  const dataMin = stats.min;
  const dataMax = stats.max;
  const dataSpan = stats.count ? dataMax - dataMin : data.length ? NaN : 0;

  if (ax.type === 'category') {
    return { start: dataMin - 0.5, end: dataMax + 0.5, size: Math.max(1, Math.round(Number(size)) || 1), _dataSpan: dataSpan };
  }

  // piggyback off tick code to make "nice" bin sizes and edges
  const dummyType = ax.type === 'log' ? 'linear' : ax.type;
  const toL = (v: number) => (ax.type === 'log' || ax.type !== 'date' ? v : ax.r2l(ax.l2r(v)));
  const range: [number, number] = [toL(dataMin), toL(dataMax)];

  let dtick: Dtick;
  let tick0: number | string;
  const cleanSize = size ? cleanDtick(size, dummyType) : undefined;
  if (cleanSize) {
    dtick = cleanSize;
    tick0 = dummyType === 'date' ? dateTick0(0) : 0;
  } else {
    let size0: number;
    if (nbins) size0 = (dataMax - dataMin) / nbins;
    else size0 = autoBinSize0(data, stats, is2d);
    ({ dtick, tick0 } = autoTicks(dummyType, size0));
  }

  const finalSize = dtick;
  let binStart = tickIncrement(tickFirst(range, finalSize, tick0), finalSize, true);
  let binEnd: number;

  // check for too many data points right at the edges of bins (>50% within 1%
  // of bin edges) or all data points integral, and offset the bins accordingly
  if (typeof finalSize === 'number') {
    binStart = autoShiftNumericBins(binStart, data, finalSize, dummyType, dataMin, dataMax);
    const bincount = 1 + Math.floor((dataMax - binStart) / finalSize);
    binEnd = binStart + bincount * finalSize;
  } else {
    // month bins - the only nonlinear kind at this point
    if (finalSize.charAt(0) === 'M') binStart = autoShiftMonthBins(binStart, data, finalSize, dataMin);
    // nonlinear ends: increment until done
    binEnd = binStart;
    let guard = 0;
    while (binEnd <= dataMax && guard++ < 1e7) binEnd = tickIncrement(binEnd, finalSize, false);
  }

  return { start: c2r(ax, binStart), end: c2r(ax, binEnd), size: finalSize, _dataSpan: dataSpan };
}

// --------------------------------------------------------------------------
// calc context and calcAllAutoBins (histogram/calc.js)
// --------------------------------------------------------------------------

export interface HistogramCalcContext {
  barmode: BarMode | undefined;
  binOpts: HistogramBinOpts;
  /** every trace in fullData order (handleSingleValueOverlays looks at its neighbours) */
  fullData: readonly { type: string }[];
  /** fullLayout._roundFnOpts: per bin group, the smallest sample distances to bin edges */
  roundFnOpts: Record<string, { leftGap: number; rightGap: number }>;
  /** bins handleSingleValueOverlays wrote to trace._input (Plotly mutates the input; kept aside here) */
  inputBins: Map<AnyHist, Record<string, BinSpecIn>>;
}

/** A context for one calc pass over a subplot (clears the per-trace autobin flags). */
export function newHistogramCalcContext(fullData: readonly { type: string }[], layout: FullBarLayout | null, binOpts: HistogramBinOpts): HistogramCalcContext {
  for (const t of fullData) {
    if (t.type === 'histogram' || t.type === 'histogram2d') {
      const h = t as AnyHist;
      delete h._xautoBinFinished;
      delete h._yautoBinFinished;
      delete h._xpos0;
      delete h._ypos0;
      delete h._autoBin;
    }
  }
  return { barmode: layout?.barmode, binOpts, fullData, roundFnOpts: Object.create(null), inputBins: new Map() };
}

function inputBinsOf(ctx: HistogramCalcContext, trace: AnyHist, binAttr: string): BinSpecIn | undefined {
  const over = ctx.inputBins.get(trace);
  if (over && over[binAttr]) return over[binAttr];
  const v = binInput(trace, binAttr);
  return isPlainObject(v) ? v : undefined;
}

export interface TraceBinSpec {
  /** range values (see AutoBinSpec) */
  start: unknown;
  end: unknown;
  size: Dtick;
}

interface AutoBinsResult {
  spec: TraceBinSpec;
  pos0: Float64Array;
  singleValued?: boolean;
}

function concatPos(parts: Float64Array[]): Float64Array {
  if (parts.length === 1) return parts[0];
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Float64Array(n);
  let k = 0;
  for (const p of parts) {
    out.set(p, k);
    k += p.length;
  }
  return out;
}

function sampleCalcdata(pa: BarAxis, trace: AnyHist, letter: Letter): Float64Array {
  return makeCalcdata(pa, trace as unknown as FullBarTrace, letter);
}

/**
 * calcAllAutoBins: the bins of `trace` along `mainData`. All histograms in a
 * bin group share autobinned specs (computed once, from all their samples,
 * when the first of them is calculated); each trace may still restrict its
 * own start/end.
 */
function calcAllAutoBins(ctx: HistogramCalcContext, trace: AnyHist, pa: BarAxis, mainData: Letter, overlayEdgeCase = false): AutoBinsResult {
  const binAttr = mainData + 'bins';
  const groupName = trace[('_' + mainData + 'bingroup') as '_xbingroup'] as string;
  const binOpts = ctx.binOpts[groupName];
  const isOverlay = ctx.barmode === 'overlay';
  const finishedKey = '_' + mainData + 'autoBinFinished';
  const pos0Key = '_' + mainData + 'pos0';
  const cleanBound =
    pa.type === 'date' ? (v: unknown) => (v || v === 0 ? cleanDate(v, null) : null) : (v: unknown) => (isNumeric(v) ? Number(v) : null);
  let pos0: Float64Array | undefined;

  if (trace[finishedKey]) {
    // all but the first trace in the group were marked finished
    delete trace[finishedKey];
  } else {
    const traces = binOpts.traces;
    const parts: Float64Array[] = [];
    let isFirstVisible = true;
    let has2dMap = false;
    let tracei: AnyHist = traces[0];
    for (let i = 0; i < traces.length; i++) {
      tracei = traces[i];
      if (tracei.visible) {
        // legendonly traces count too, so toggling them keeps the bins
        const mainDatai = binOpts.dirs[i];
        pos0 = sampleCalcdata(pa, tracei, mainDatai);
        tracei['_' + mainDatai + 'pos0'] = pos0;
        parts.push(pos0);
        delete tracei[finishedKey];
        if (trace.visible === true) {
          if (isFirstVisible) isFirstVisible = false;
          else {
            delete tracei._autoBin;
            tracei[finishedKey] = 1;
          }
          if (is2dMap(tracei)) has2dMap = true;
        }
      }
    }
    let newBinSpec: TraceBinSpec & { _dataSpan?: number } = autoBin(
      concatPos(parts),
      pa,
      binOpts.nbins,
      has2dMap,
      binOpts.sizeFound && binOpts.size,
    );
    const autoVals: Obj = {};
    traces[0]._autoBin = { [binOpts.dirs[0]]: autoVals };

    // edge case: single-valued histogram overlaying others
    if (
      isOverlay &&
      !is2dMap(trace) &&
      newBinSpec._dataSpan === 0 &&
      pa.type !== 'category' &&
      trace.bingroup === '' &&
      !inputBinsOf(ctx, trace, binAttr)?.size
    ) {
      if (overlayEdgeCase) return { spec: newBinSpec, pos0: pos0 ?? new Float64Array(0), singleValued: true };
      newBinSpec = handleSingleValueOverlays(ctx, trace, pa, mainData, binAttr);
    }

    // adjust for CDF edge cases (Plotly reads the group's last trace here)
    const cumulativeSpec = ((tracei as FullHistogramTrace).cumulative || {}) as Cumulative;
    if (cumulativeSpec.enabled && cumulativeSpec.currentbin !== 'include') {
      if (cumulativeSpec.direction === 'decreasing') {
        newBinSpec.start = c2r(pa, tickIncrement(r2c(pa, newBinSpec.start), newBinSpec.size, true));
      } else {
        newBinSpec.end = c2r(pa, tickIncrement(r2c(pa, newBinSpec.end), newBinSpec.size, false));
      }
    }

    binOpts.size = newBinSpec.size;
    if (!binOpts.sizeFound) {
      autoVals.size = newBinSpec.size;
      setNested(traces[0] as Obj, binAttr + '.size', newBinSpec.size);
    }
    const setBound = (attr: 'start' | 'end') => {
      if (binOpts[(attr + 'Found') as 'startFound']) {
        binOpts[attr] = cleanBound(binOpts[attr]);
        if (binOpts[attr] === null) binOpts[attr] = newBinSpec[attr];
      } else {
        autoVals[attr] = binOpts[attr] = newBinSpec[attr];
        setNested(traces[0] as Obj, binAttr + '.' + attr, newBinSpec[attr]);
      }
    };
    setBound('start');
    setBound('end');
  }

  pos0 = (trace[pos0Key] as Float64Array | undefined) ?? new Float64Array(0);
  delete trace[pos0Key];

  // each trace can specify its own start/end; otherwise they're beyond its
  // data, with start aligned to the main start
  const traceInputBins = inputBinsOf(ctx, trace, binAttr) || {};
  const traceBinOptsCalc: TraceBinSpec = { start: binOpts.start, end: binOpts.end, size: binOpts.size as Dtick };
  const mainStart = binOpts.start;
  const startIn = pa.r2l(traceInputBins.start);
  const hasStart = !Number.isNaN(startIn);
  if ((binOpts.startFound || hasStart) && !sameNum(startIn, pa.r2l(mainStart))) {
    // an explicit start to reconcile: shift it down to a bin edge (past our data
    // when another trace set it)
    const traceStart = hasStart ? startIn : aggMin(pos0);
    const dummyType = pa.type === 'category' ? 'linear' : pa.type;
    const toL = (v: unknown) => (dummyType === 'linear' ? Number(v) : pa.r2l(v));
    const rng: [number, number] = [toL(pa.l2r(traceStart)), toL(pa.l2r(tickIncrement(traceStart, binOpts.size as Dtick, false)))];
    const tick0 = dummyType === 'linear' ? Number(mainStart) : pa.r2l(mainStart);
    let newStart = tickFirst(rng, binOpts.size as Dtick, tick0);
    if (newStart > pa.r2l(traceStart)) newStart = tickIncrement(newStart, binOpts.size as Dtick, true);
    traceBinOptsCalc.start = pa.l2r(newStart);
    if (!hasStart) setNested(trace as Obj, binAttr + '.start', traceBinOptsCalc.start);
  }
  const mainEnd = binOpts.end;
  const endIn = pa.r2l(traceInputBins.end);
  const hasEnd = !Number.isNaN(endIn);
  if ((binOpts.endFound || hasEnd) && !sameNum(endIn, pa.r2l(mainEnd))) {
    // an explicit end is easier: it doesn't need to match bin edges
    const traceEnd = hasEnd ? endIn : aggMax(pos0);
    traceBinOptsCalc.end = pa.l2r(traceEnd);
    // (sic: Plotly writes the end into fullData's start)
    if (!hasEnd) setNested(trace as Obj, binAttr + '.start', traceBinOptsCalc.end);
  }
  // one-time autobinning: autobin false leaves fullData once the bins are known
  // (Plotly also writes them into the input, which a later calc would read)
  const autoBinAttr = 'autobin' + mainData;
  if (trace._input[autoBinAttr] === false) delete (trace as Obj)[autoBinAttr];
  return { spec: traceBinOptsCalc, pos0 };
}

/** Lib.aggNums(Math.min, null, a) */
function aggMin(a: ArrayLike<number>): number {
  let v = NaN;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x - x !== 0) continue;
    if (Number.isNaN(v) || x < v) v = x;
  }
  return v;
}
function aggMax(a: ArrayLike<number>): number {
  let v = NaN;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x - x !== 0) continue;
    if (Number.isNaN(v) || x > v) v = x;
  }
  return v;
}

/** histograms sharing axes and orientation (visible: true) */
function getConnectedHistograms(ctx: HistogramCalcContext, trace: AnyHist): FullHistogramTrace[] {
  const out: FullHistogramTrace[] = [];
  const h = trace as FullHistogramTrace;
  for (const t of ctx.fullData) {
    const ti = t as FullHistogramTrace;
    if (ti.type === 'histogram' && ti.visible === true && ti.orientation === h.orientation && ti.xaxis === h.xaxis && ti.yaxis === h.yaxis) out.push(ti);
  }
  return out;
}

/** Single-valued histograms in overlay mode take the bin size of their neighbours. */
function handleSingleValueOverlays(ctx: HistogramCalcContext, trace: AnyHist, pa: BarAxis, mainData: Letter, binAttr: string): TraceBinSpec {
  const group = getConnectedHistograms(ctx, trace);
  let pastThisTrace = false;
  let minSize = Infinity;
  const singleValuedTraces: AnyHist[] = [trace];
  const pos0Key = '_' + mainData + 'pos0';
  for (const tracei of group) {
    if (tracei === trace) pastThisTrace = true;
    else if (!pastThisTrace) {
      // already autobinned: part of a bingroup, or not single-valued
      const binOpts = ctx.binOpts[tracei[('_' + mainData + 'bingroup') as '_xbingroup'] as string];
      minSize = Math.min(minSize, (binOpts.size || (tracei[binAttr as 'xbins'] as BinSpecIn | undefined)?.size) as number);
    } else {
      const resulti = calcAllAutoBins(ctx, tracei, pa, mainData, true);
      tracei['_' + mainData + 'autoBinFinished'] = 1;
      tracei[pos0Key] = resulti.pos0;
      if (resulti.singleValued) singleValuedTraces.push(tracei);
      else minSize = Math.min(minSize, resulti.spec.size as number);
    }
  }
  // the first valid value of each single-valued trace
  const dataVals: number[] = [];
  for (const t of singleValuedTraces) {
    const p = (t[pos0Key] as Float64Array | undefined) ?? new Float64Array(0);
    let v = NaN;
    for (let j = 0; j < p.length; j++) {
      if (!Number.isNaN(p[j])) {
        v = p[j];
        break;
      }
    }
    dataVals.push(v);
  }
  // all single-valued: the smallest difference between their values (1 if there's one)
  if (!isFinite(minSize)) minSize = distinctVals(dataVals).minDiff;
  for (let i = 0; i < singleValuedTraces.length; i++) {
    const tracei = singleValuedTraces[i];
    const newBins = { start: c2r(pa, dataVals[i] - minSize / 2), end: c2r(pa, dataVals[i] + minSize / 2), size: minSize };
    const over = ctx.inputBins.get(tracei) || {};
    over[binAttr] = newBins;
    ctx.inputBins.set(tracei, over);
    tracei[binAttr] = { ...newBins };
    const binOpts = ctx.binOpts[tracei[('_' + mainData + 'bingroup') as '_xbingroup'] as string];
    if (binOpts) Object.assign(binOpts, newBins);
  }
  return trace[binAttr as 'xbins'] as TraceBinSpec;
}

// --------------------------------------------------------------------------
// calc
// --------------------------------------------------------------------------

/** Lib.findBin for uniform bins {start, size} */
function findBinUniform(val: number, start: number, size: number): number {
  return Math.floor((val - start) / size + 1e-9);
}

/** Lib.findBin for explicit (increasing) edges */
function findBinEdges(val: number, edges: Float64Array): number {
  let n1 = 0;
  let n2 = edges.length;
  let c = 0;
  const binSize = n2 > 1 ? (edges[n2 - 1] - edges[0]) / (n2 - 1) : 1;
  const ascending = binSize >= 0;
  val += binSize * 1e-9 * (ascending ? 1 : -1);
  while (n1 < n2 && c++ < 100) {
    const n = Math.floor((n1 + n2) / 2);
    if (ascending ? edges[n] <= val : edges[n] > val) n1 = n + 1;
    else n2 = n;
  }
  return n1 - 1;
}

/** Per-trace histogram calc output kept next to the bar calcdata. */
export interface HistogramCalcExtras {
  /** bin edges, calcdata units (bins + 1 of them) */
  binEdges: Float64Array;
  /** the samples (calcdata units) and the bin of each (-1: outside the bins) */
  pos0: Float64Array;
  binOf: Int32Array;
  /** the bin of each calcdata item */
  cdBin: Int32Array;
  /** cumulative traces have no pts / ph0 / ph1 */
  cumulative: boolean;
  /** hover label span per calcdata item; equal when the bin holds one distinct value */
  ph0: Float64Array;
  ph1: Float64Array;
  /** ph0/ph1 wait for the bin group's final gaps (resolveHistogramPh) */
  computePh: boolean;
  groupName: string;
  /** the trace's bin spec as calc used it */
  binSpec: TraceBinSpec;
  /** sample indices in calcdata item j's bin (Plotly's cd[j].pts), built on first use */
  pts(j: number): number[];
}

export function histExtras(cd: BarCalcTrace): HistogramCalcExtras | undefined {
  return cd.hist as HistogramCalcExtras | undefined;
}

/**
 * histogram/calc.js: bin the samples of one visible histogram trace into a
 * bar calcdata trace (one item per bin between the first and last non-empty
 * bin). Run traces in fullData order with one context per calc pass.
 */
export function histogramCalc(ctx: HistogramCalcContext, trace: FullHistogramTrace, xa: BarAxis, ya: BarAxis): BarCalcTrace {
  const isHorizontal = trace.orientation === 'h';
  const pa = isHorizontal ? ya : xa;
  const mainData: Letter = isHorizontal ? 'y' : 'x';
  const counterData: Letter = isHorizontal ? 'x' : 'y';
  const cumulativeSpec = trace.cumulative;

  const { spec: binSpec, pos0 } = calcAllAutoBins(ctx, trace, pa, mainData);
  const nonuniformBins = typeof binSpec.size === 'string';
  let norm: string = trace.histnorm;
  const func = trace.histfunc;
  let densityNorm = norm.indexOf('density') !== -1;
  if (cumulativeSpec.enabled && densityNorm) {
    // cumulative with a density norm is an integral: the same as without "density"
    norm = norm.replace(/ ?density$/, '');
    densityNorm = false;
  }
  const extremeFunc = func === 'max' || func === 'min';
  let rawCounterData: ArrayLike<unknown> | undefined;
  let binFunc: HistFunc = 'count';
  let isAvg = false;
  const counter = trace[counterData];
  if (isArrayOrTypedArray(counter) && func !== 'count') {
    rawCounterData = counter;
    isAvg = func === 'avg';
    binFunc = func as HistFunc;
  }

  // the bins (more than 1e6 is an error)
  const size = binSpec.size;
  const edges: number[] = [];
  let i = r2c(pa, binSpec.start);
  // decrease end a little in case of rounding errors
  const binEnd = r2c(pa, binSpec.end) + (i - tickIncrement(i, size, false)) / 1e6;
  while (i < binEnd && edges.length < 1e6) {
    const i2 = tickIncrement(i, size, false);
    edges.push(i);
    if (i2 <= i) break;
    i = i2;
  }
  const nMax = edges.length;
  edges.push(i);
  const binEdges = Float64Array.from(edges);
  const pos = new Float64Array(nMax);
  for (let k = 0; k < nMax; k++) {
    // (the break above leaves the last bin's end equal to its start)
    const a = binEdges[k];
    const b = k + 1 < nMax ? binEdges[k + 1] : tickIncrement(a, size, false);
    pos[k] = (a + b) / 2;
  }
  // nonuniform bins need nonuniform normalization factors
  let inc: Float64Array | undefined;
  if (densityNorm) {
    inc = new Float64Array(nMax);
    for (let k = 0; k < nMax; k++) {
      const a = binEdges[k];
      inc[k] = 1 / (tickIncrement(a, size, false) - a);
    }
  }

  // sizes: null (Plotly's initial value for min/max) is kept as a flag; any
  // arithmetic turns it into 0
  const sizes = new Float64Array(nMax);
  const isNull = new Uint8Array(nMax);
  if (extremeFunc) isNull.fill(1);
  const counts = isAvg ? new Float64Array(nMax) : undefined;

  // uniform bins on date axes: bin bounds in calcdata; other uniform bins
  // read start as given (on log axes that's log10 - Plotly's quirk)
  const start = nonuniformBins ? NaN : pa.type === 'date' ? r2c(pa, binSpec.start) : Number(binSpec.start);
  const uniformOk = !nonuniformBins && isNumeric(binSpec.start) || (!nonuniformBins && pa.type === 'date' && isNumeric(start));
  const binSize = Number(size);

  const groupName = trace[('_' + mainData + 'bingroup') as '_xbingroup'] as string;
  let rfo = ctx.roundFnOpts[groupName];
  if (!rfo) rfo = ctx.roundFnOpts[groupName] = { leftGap: Infinity, rightGap: Infinity };

  const n = pos0.length;
  const binOf = new Int32Array(n);
  const firstPt = new Int32Array(nMax).fill(-1);
  let uniqueValsPerBin = true;
  let leftGap = rfo.leftGap;
  let rightGap = rfo.rightGap;
  let total = 0;
  const numeric = (v: unknown) => isNumeric(v);
  for (let k = 0; k < n; k++) {
    const posi = pos0[k];
    let bin: number;
    if (nonuniformBins) bin = findBinEdges(posi, binEdges);
    else bin = uniformOk ? findBinUniform(posi, start, binSize) : -1;
    if (bin >= 0 && bin < nMax) {
      binOf[k] = bin;
      switch (binFunc) {
        case 'count':
          sizes[bin]++;
          isNull[bin] = 0;
          total += 1;
          break;
        case 'sum': {
          const v = rawCounterData![k];
          if (numeric(v)) {
            const x = Number(v);
            sizes[bin] += x;
            isNull[bin] = 0;
            total += x;
          }
          break;
        }
        case 'avg': {
          const v = rawCounterData![k];
          if (numeric(v)) {
            sizes[bin] += Number(v);
            isNull[bin] = 0;
            counts![bin]++;
          }
          break;
        }
        case 'min':
        case 'max': {
          const v = rawCounterData![k];
          if (numeric(v)) {
            const x = Number(v);
            if (isNull[bin] || !isFinite(sizes[bin])) {
              sizes[bin] = x;
              isNull[bin] = 0;
              total += x;
            } else if (binFunc === 'min' ? sizes[bin] > x : sizes[bin] < x) {
              total += x - sizes[bin];
              sizes[bin] = x;
            }
          }
          break;
        }
      }
      const fp = firstPt[bin];
      if (fp < 0) firstPt[bin] = k;
      else if (uniqueValsPerBin && posi !== pos0[fp]) uniqueValsPerBin = false;
      leftGap = Math.min(leftGap, posi - binEdges[bin]);
      rightGap = Math.min(rightGap, binEdges[bin + 1] - posi);
    } else binOf[k] = -1;
  }
  rfo.leftGap = leftGap;
  rfo.rightGap = rightGap;

  // average and/or normalize
  if (isAvg) {
    total = 0;
    for (let k = 0; k < nMax; k++) {
      if (counts![k]) {
        sizes[k] /= counts![k];
        total += sizes[k];
      } else isNull[k] = 1;
    }
  }
  if (norm === 'percent' || norm === 'probability' || norm === 'density' || norm === 'probability density') {
    const f = norm === 'percent' ? 100 / total : 0;
    for (let k = 0; k < nMax; k++) {
      const s = isNull[k] ? 0 : sizes[k];
      if (norm === 'percent') sizes[k] = s * f;
      else if (norm === 'probability') sizes[k] = s / total;
      else if (norm === 'density') sizes[k] = s * (inc![k] * 1);
      else sizes[k] = s * (inc![k] / total);
    }
    isNull.fill(0);
  }
  // accumulate after normalization
  if (cumulativeSpec.enabled) {
    const direction = cumulativeSpec.direction || 'increasing';
    const currentBin = cumulativeSpec.currentbin || 'include';
    // Plotly's cdf adds null as 0, except to the bin its sums start from, which
    // stays null ('exclude' then shifts that bin one over; 'half' halves it to 0)
    let stillNull = -1;
    if (currentBin !== 'half' && nMax) {
      const first = direction === 'increasing' ? 0 : nMax - 1;
      if (isNull[first]) {
        if (currentBin !== 'exclude') stillNull = first;
        else if (nMax > 1) stillNull = direction === 'increasing' ? 1 : nMax - 2;
      }
    }
    for (let k = 0; k < nMax; k++) if (isNull[k]) sizes[k] = 0;
    isNull.fill(0);
    cdf(sizes, direction, currentBin);
    if (stillNull >= 0) {
      sizes[stillNull] = 0;
      isNull[stillNull] = 1;
    }
  }

  // empty bins at the ends are dropped so autoscale omits them
  const seriesLen = nMax;
  let firstNonzero = 0;
  let lastNonzero = seriesLen - 1;
  for (let k = 0; k < seriesLen; k++) {
    if (!isNull[k] && sizes[k]) {
      firstNonzero = k;
      break;
    }
  }
  for (let k = seriesLen - 1; k >= firstNonzero; k--) {
    if (!isNull[k] && sizes[k]) {
      lastNonzero = k;
      break;
    }
  }
  const items: number[] = [];
  for (let k = firstNonzero; k <= lastNonzero; k++) {
    if (isFinite(pos[k]) && !isNull[k] && isFinite(sizes[k])) items.push(k);
  }

  // plots.doCalcdata gives a trace with no calcdata one blank item ({x: BADNUM, y: BADNUM})
  const nItems = Math.max(1, items.length);
  const cd = newBarCalc(trace, nItems);
  const cdBin = new Int32Array(nItems).fill(-1);
  cdBin.set(items);
  const ph0 = new Float64Array(nItems).fill(NaN);
  const ph1 = new Float64Array(nItems).fill(NaN);
  const computePh = !cumulativeSpec.enabled && !uniqueValsPerBin;
  for (let j = 0; j < items.length; j++) {
    const k = items[j];
    cd.p[j] = pos[k];
    cd.s[j] = sizes[k];
    cd.sRaw[j] = sizes[k];
    if (!cumulativeSpec.enabled && uniqueValsPerBin) {
      ph0[j] = ph1[j] = firstPt[k] >= 0 ? pos0[firstPt[k]] : pos[k];
    }
  }
  if (items.length === 1) {
    // a single bin no longer describes the bin size: carry it
    cd.width1 = tickIncrement(cd.p[0], size, false) - cd.p[0];
  }

  let csr: { offsets: Int32Array; idx: Int32Array } | undefined;
  const extras: HistogramCalcExtras = {
    binEdges,
    pos0,
    binOf,
    cdBin,
    cumulative: !!cumulativeSpec.enabled,
    ph0,
    ph1,
    computePh,
    groupName,
    binSpec,
    pts(j: number): number[] {
      if (!csr) {
        const offsets = new Int32Array(nMax + 1);
        for (let k = 0; k < n; k++) if (binOf[k] >= 0) offsets[binOf[k] + 1]++;
        for (let b = 0; b < nMax; b++) offsets[b + 1] += offsets[b];
        const fill = offsets.slice(0, nMax);
        const idx = new Int32Array(offsets[nMax]);
        for (let k = 0; k < n; k++) {
          const b = binOf[k];
          if (b >= 0) idx[fill[b]++] = k;
        }
        csr = { offsets, idx };
      }
      const b = cdBin[j];
      if (!(b >= 0)) return [];
      return Array.from(csr.idx.subarray(csr.offsets[b], csr.offsets[b + 1]));
    },
  };
  cd.hist = extras;
  return cd;
}

/** cumulative distribution in place (histogram/calc.js cdf) */
function cdf(size: Float64Array, direction: string, currentBin: string): void {
  const n = size.length;
  if (!n) return;
  if (currentBin === 'half') {
    let prevSum: number;
    if (direction === 'increasing') {
      prevSum = size[0];
      size[0] /= 2;
      for (let i = 1; i < n; i++) {
        const vi = size[i];
        size[i] = prevSum + vi / 2;
        prevSum += vi;
      }
    } else {
      prevSum = size[n - 1];
      size[n - 1] /= 2;
      for (let i = n - 2; i >= 0; i--) {
        const vi = size[i];
        size[i] = prevSum + vi / 2;
        prevSum += vi;
      }
    }
  } else if (direction === 'increasing') {
    for (let i = 1; i < n; i++) size[i] += size[i - 1];
    // 'exclude' is 'include' shifted one bin over
    if (currentBin === 'exclude') {
      size.copyWithin(1, 0, n - 1);
      size[0] = 0;
    }
  } else {
    for (let i = n - 2; i >= 0; i--) size[i] += size[i + 1];
    if (currentBin === 'exclude') {
      size.copyWithin(0, 1, n);
      size[n - 1] = 0;
    }
  }
}

// --------------------------------------------------------------------------
// bin span labels (histogram/bin_label_vals.js)
// --------------------------------------------------------------------------

/**
 * getBinSpanLabelRound: rounds bin edges to the largest digit that still
 * tells data on either side apart, for 'start - end' hover labels.
 */
export function getBinSpanLabelRound(leftGap: number, rightGap: number, binEdges: ArrayLike<number>, pa: BarAxis): (v: number, isRightEdge?: boolean) => number {
  const isDate = pa.type === 'date';
  // the rounding digit is the largest digit that changes in *all* of 4 regions
  const dv0 = -1.1 * rightGap;
  const dv1 = -0.1 * rightGap;
  const dv2 = leftGap - dv1;
  const edge0 = binEdges[0];
  const edge1 = binEdges[1];
  const leftDigit = Math.min(biggestDigitChanged(edge0 + dv1, edge0 + dv2, pa), biggestDigitChanged(edge1 + dv1, edge1 + dv2, pa));
  const rightDigit = Math.min(biggestDigitChanged(edge0 + dv0, edge0 + dv1, pa), biggestDigitChanged(edge1 + dv0, edge1 + dv1, pa));

  // make the right edge label differ from the left one unless that takes more
  // than 3 extra digits (dates: more than 2 fields)
  let digit: number;
  let disambiguateEdges: boolean;
  if (leftDigit > rightDigit && rightDigit < Math.abs(edge1 - edge0) / 4000) {
    digit = leftDigit;
    disambiguateEdges = false;
  } else {
    digit = Math.min(leftDigit, rightDigit);
    disambiguateEdges = true;
  }

  if (isDate && digit > ONEDAY) {
    const dashExclude = digit === ONEAVGYEAR ? 1 : 6;
    const incr = digit === ONEAVGYEAR ? 'M12' : 'M1';
    return (v: number, isRightEdge?: boolean) => {
      let dateStr = ms2DateTime(v, ONEAVGYEAR);
      const dashPos = dateStr.indexOf('-', dashExclude);
      if (dashPos > 0) dateStr = dateStr.slice(0, dashPos);
      let roundedV = pa.d2c(dateStr);
      if (roundedV < v) {
        const nextV = tickIncrement(roundedV, incr, false);
        if ((roundedV + nextV) / 2 < v + leftGap) roundedV = nextV;
      }
      if (isRightEdge && disambiguateEdges) return tickIncrement(roundedV, incr, true);
      return roundedV;
    };
  }

  return (v: number, isRightEdge?: boolean) => {
    let roundedV = digit * Math.round(v / digit);
    // if we rounded down and could round up and still be < leftGap, do that
    if (roundedV + digit / 10 < v && roundedV + digit * 0.9 < v + leftGap) roundedV += digit;
    // for the right edge back off one digit, if that doesn't clip data
    if (isRightEdge && disambiguateEdges) roundedV -= digit;
    return roundedV;
  };
}

function biggestDigitChanged(v1: number, v2: number, pa: BarAxis): number {
  // crossing zero: can't say anything
  if (v1 * v2 <= 0) return Infinity;
  const dv = Math.abs(v2 - v1);
  const isDate = pa.type === 'date';
  let digit = biggestGuaranteedDigitChanged(dv, isDate);
  // see if a larger digit also changed
  for (let i = 0; i < 10; i++) {
    const nextDigit = biggestGuaranteedDigitChanged(digit * 80, isDate);
    if (digit === nextDigit) break;
    if (didDigitChange(nextDigit, v1, v2, isDate)) digit = nextDigit;
    else break;
  }
  return digit;
}

function biggestGuaranteedDigitChanged(dv: number, isDate: boolean): number {
  if (isDate && dv > ONESEC) {
    if (dv > ONEDAY) {
      if (dv > ONEAVGYEAR * 1.1) return ONEAVGYEAR;
      if (dv > ONEAVGMONTH * 1.1) return ONEAVGMONTH;
      return ONEDAY;
    }
    if (dv > ONEHOUR) return ONEHOUR;
    if (dv > ONEMIN) return ONEMIN;
    return ONESEC;
  }
  return Math.pow(10, Math.floor(Math.log(dv) / Math.LN10));
}

function didDigitChange(digit: number, v1: number, v2: number, isDate: boolean): boolean {
  if (isDate && digit > ONEDAY) {
    const parti = digit === ONEAVGYEAR ? 0 : 1;
    return dateParts(v1)[parti] !== dateParts(v2)[parti];
  }
  return Math.floor(v2 / digit) - Math.floor(v1 / digit) > 0.1;
}

function dateParts(v: number): string[] {
  const parts = ms2DateTime(v, ONEAVGYEAR).split('-');
  // (sic: unshift() adds nothing)
  if (parts[0] === '') parts[0] = '-' + parts[0];
  return parts;
}

/**
 * The bar crossTraceCalc step for histograms: evaluate the deferred ph0/ph1
 * of traces whose bins hold several distinct values, with their bin group's
 * final gaps. Run after every trace of the subplot is calculated.
 */
export function resolveHistogramPh(calcTraces: readonly BarCalcTrace[], ctx: HistogramCalcContext, xa: BarAxis, ya: BarAxis): void {
  for (const cd of calcTraces) {
    const h = histExtras(cd);
    if (!h || !h.computePh) continue;
    const pa = cd.trace.orientation === 'h' ? ya : xa;
    const rfo = ctx.roundFnOpts[h.groupName];
    const fn = getBinSpanLabelRound(rfo.leftGap, rfo.rightGap, h.binEdges, pa);
    for (let j = 0; j < cd.length; j++) {
      const b = h.cdBin[j];
      if (b < 0) continue;
      h.ph0[j] = fn(h.binEdges[b]);
      h.ph1[j] = fn(h.binEdges[b + 1], true);
    }
    h.computePh = false;
  }
}

// --------------------------------------------------------------------------
// subplot pipeline
// --------------------------------------------------------------------------

export interface BarSubplotCalc {
  /** per fullData index: the bar calcdata of visible: true bars and histograms, else null */
  calcdata: (BarCalcTrace | null)[];
  /** forced tick spacing of the position axes (prepTicks' _minDtick / _forceTick0) */
  minDtick: CrossTraceResult;
  ctx: HistogramCalcContext;
}

/**
 * calc + crossTraceCalc for the bars and histograms of one subplot, in
 * fullData order (so category axes collect categories in Plotly's order).
 * Other trace types are skipped (calculate them in the same order around this
 * when they share a category axis).
 */
export function calcBarSubplot(
  fullData: readonly { type: string; visible: boolean | 'legendonly' }[],
  xa: BarAxis,
  ya: BarAxis,
  layout: FullBarLayout,
  alignmentOpts: AlignmentOpts,
  binOpts: HistogramBinOpts,
  /** minDtick seed (see barCrossTraceCalc): { x: { _minDtick: 0 } } when scatter / heatmap traces share the x axis */
  minDtickSeed: CrossTraceResult = {},
): BarSubplotCalc {
  const ctx = newHistogramCalcContext(fullData, layout, binOpts);
  const calcdata: (BarCalcTrace | null)[] = [];
  const list: BarCalcTrace[] = [];
  for (const t of fullData) {
    let cd: BarCalcTrace | null = null;
    if (t.visible === true) {
      if (t.type === 'bar') cd = barCalcOf(t as FullBarTrace, xa, ya);
      else if (t.type === 'histogram') cd = histogramCalc(ctx, t as FullHistogramTrace, xa, ya);
    }
    calcdata.push(cd);
    if (cd) list.push(cd);
  }
  resolveHistogramPh(list, ctx, xa, ya);
  const minDtick = barCrossTraceCalc(list, xa, ya, layout, alignmentOpts, minDtickSeed);
  return { calcdata, minDtick, ctx };
}

import { barCalc as barCalcOf } from './bar';

// --------------------------------------------------------------------------
// hover and events (histogram/hover.js, event_data.js)
// --------------------------------------------------------------------------

/** axes.hoverLabelText for a [ph0, ph1] span, given the scalar formatter */
export function spanLabelText(text: (ax: BarAxis, v: number, hoverformat: string) => string, ax: BarAxis, v0: number, v1: number, hoverformat: string): string {
  if (!Number.isNaN(v1) && v1 !== v0) return text(ax, v0, hoverformat) + ' - ' + text(ax, v1, hoverformat);
  return text(ax, v0, hoverformat);
}

/**
 * histogram/hover.js: bar hover, then (unless cumulative) the position label
 * becomes the bin's span 'ph0 - ph1'. `ph0`/`ph1` are returned for callers that
 * format labels themselves.
 */
export function hoverOnHistogram(
  cd: BarCalcTrace,
  xa: BarAxis,
  ya: BarAxis,
  xval: number,
  yval: number,
  opts: BarHoverOptions,
  scales?: { scale?: ((v: unknown) => string) | null; lineScale?: ((v: unknown) => string) | null },
): (BarHoverPoint & { ph0?: number; ph1?: number }) | null {
  const pt = hoverOnBars(cd, xa, ya, xval, yval, opts, scales) as (BarHoverPoint & { ph0?: number; ph1?: number }) | null;
  if (!pt) return pt;
  const h = histExtras(cd);
  const trace = cd.trace as FullHistogramTrace;
  if (h && !trace.cumulative.enabled) {
    const isH = trace.orientation === 'h';
    pt.ph0 = h.ph0[pt.index];
    pt.ph1 = h.ph1[pt.index];
    if (opts.hoverText) {
      const pa = isH ? ya : xa;
      const label = spanLabelText(opts.hoverText, pa, pt.ph0, pt.ph1, (isH ? trace.yhoverformat : trace.xhoverformat) || '');
      if (isH) pt.yLabel = label;
      else pt.xLabel = label;
    }
  }
  return pt;
}

export interface BarSubplotHoverOptions extends FxHoverOptions {
  /** layout.spikedistance (-1: no limit); default 20 */
  spikedistance?: number;
  /** Axes.hoverLabelText(ax, value, hoverformat), for the label strings */
  hoverText?: BarHoverOptions['hoverText'];
}

export interface BarSubplotHoverPoint {
  /** fullData index (curveNumber) */
  trace: number;
  cd: BarCalcTrace;
  /** hoverOnBars / hoverOnHistogram result after cleanPoint (x0..y1 inside the plot area) */
  pt: BarHoverPoint & { ph0?: number; ph1?: number };
  xVal: unknown;
  yVal: unknown;
  posref: number;
}

/**
 * fx/hover.js over the bars and histograms of one subplot (see bar.ts fxHover):
 * the points Plotly reports in gd._hoverdata, in its order, for the cursor at
 * plot-area px (xpx, ypx). `calcdata` is calcBarSubplot's (per fullData
 * index). Points carry what barEventData / histogramEventData need.
 */
export function hoverBarSubplot(
  calcdata: readonly (BarCalcTrace | null)[],
  xa: FxHoverAxis,
  ya: FxHoverAxis,
  xpx: number,
  ypx: number,
  opts: BarSubplotHoverOptions,
): BarSubplotHoverPoint[] {
  const hoverdistance = opts.hoverdistance ?? 20;
  const spikedistance = opts.spikedistance ?? 20;
  const maxHoverDistance = hoverdistance === -1 ? Infinity : hoverdistance;
  const maxSpikeDistance = spikedistance === -1 ? Infinity : spikedistance;
  type P = BarHoverPoint & { ph0?: number; ph1?: number };
  const traces: FxHoverTrace<P>[] = [];
  calcdata.forEach((cd, curve) => {
    if (!cd || !cd.length) return;
    let scales: BarColorscales | undefined;
    traces.push({
      curve,
      trace: cd.trace as FxHoverTrace<P>['trace'],
      hoverPoints(xval, yval, hovermode, distance) {
        scales ??= barColorscales(cd.trace);
        const o: BarHoverOptions = { hovermode, maxHoverDistance, maxSpikeDistance, distance, hoverText: opts.hoverText };
        return cd.trace.type === 'histogram' ? hoverOnHistogram(cd, xa, ya, xval, yval, o, scales) : hoverOnBars(cd, xa, ya, xval, yval, o, scales);
      },
    });
  });
  const byCurve = new Map<number, BarCalcTrace>();
  calcdata.forEach((cd, i) => cd && byCurve.set(i, cd));
  return fxHover(traces, xa, ya, xpx, ypx, opts).map((r) => ({ trace: r.curve, cd: byCurve.get(r.curve)!, pt: r.pt, xVal: r.xVal, yVal: r.yVal, posref: r.posref }));
}

/** PlotSchema.findArrayAttributes order for histogram traces */
export const HISTOGRAM_ARRAY_ATTRS = [
  'ids', 'customdata', 'meta', 'hoverinfo',
  'hoverlabel.bgcolor', 'hoverlabel.bordercolor', 'hoverlabel.font.family', 'hoverlabel.font.size', 'hoverlabel.font.color',
  'hoverlabel.font.weight', 'hoverlabel.font.style', 'hoverlabel.font.variant', 'hoverlabel.font.textcase',
  'hoverlabel.font.lineposition', 'hoverlabel.font.shadow', 'hoverlabel.align', 'hoverlabel.namelength',
  'x', 'y', 'text', 'hovertext', 'hovertemplate',
  'marker.line.width', 'marker.line.color', 'marker.color', 'marker.opacity',
  'marker.pattern.shape', 'marker.pattern.path', 'marker.pattern.bgcolor', 'marker.pattern.fgcolor', 'marker.pattern.size', 'marker.pattern.solidity',
] as const;

/** trace._arrayAttrs of a histogram trace */
export function histogramArrayAttrs(trace: FullHistogramTrace): string[] {
  return HISTOGRAM_ARRAY_ATTRS.filter((a) => {
    const v = getNested(trace, a);
    return isArrayOrTypedArray(v) || (v === undefined && isArrayOrTypedArray(getNested(trace._input, a)));
  });
}

/**
 * makeEventData for a histogram bin: x/y are the label values (c2d), and
 * unless cumulative the bin's samples replace pointNumber / pointIndex
 * (pointNumbers, binNumber, pointIndices). Array attributes are read at the
 * bin index, as Plotly does.
 */
export function histogramEventData(e: {
  cd: BarCalcTrace;
  point: Pick<BarHoverPoint, 'index' | 'xLabelVal' | 'yLabelVal'>;
  xa: BarAxis;
  ya: BarAxis;
  data?: unknown;
  withAxes?: boolean;
}): Obj {
  const trace = e.cd.trace as FullHistogramTrace;
  const pointNumber = e.point.index;
  const out: Obj = { data: e.data ?? trace._input, fullData: trace, curveNumber: trace.index, pointNumber, pointIndex: pointNumber };
  out.x = e.xa.c2d(e.point.xLabelVal);
  out.y = e.ya.c2d(e.point.yLabelVal);
  if (e.withAxes) {
    out.xaxis = e.xa;
    out.yaxis = e.ya;
  }
  const h = histExtras(e.cd);
  if (!trace.cumulative.enabled && h) {
    const pts = h.pts(pointNumber);
    out.pointNumbers = pts;
    out.binNumber = pointNumber;
    delete out.pointNumber;
    delete out.pointIndex;
    out.pointIndices = pts;
  }
  appendArrayPointValue(out, trace, histogramArrayAttrs(trace), pointNumber);
  return out;
}

// --------------------------------------------------------------------------
// histogram2d (stretch): heatmap grid
// --------------------------------------------------------------------------

export interface Histogram2dCalc {
  /** z[row][col]: rows along y; null where empty for min/max/avg (as Plotly) */
  z: (number | null)[][];
  /** cell edges in calcdata units (nx + 1, ny + 1) */
  xEdges: Float64Array;
  yEdges: Float64Array;
  /**
   * edges to DRAW (what heatmap's makeBoundArray builds from x0/dx): evenly spaced
   * between the first and last edge (Plotly always sets x0/dx), so month-sized date bins (whose true edges
   * are uneven) are drawn as Plotly draws them. Hover/ranges use xEdges/yEdges.
   */
  xDrawEdges: Float64Array;
  yDrawEdges: Float64Array;
  /** heatmap-style first-centre / step (range values for x0/y0) */
  x0: unknown;
  dx: number;
  y0: unknown;
  dy: number;
  /** hover label spans per column / row ([v, v] when one distinct value) */
  xRanges: [number, number][];
  yRanges: [number, number][];
  /** sample indices per cell, built on first use */
  pts(row: number, col: number): number[];
}

/**
 * histogram2d/calc.js: bin x/y samples into a grid for the heatmap path.
 * Bins come from the bin groups like 1D histograms (calcAllAutoBins with
 * is2d autobin sizing).
 */
export function histogram2dCalc(ctx: HistogramCalcContext, trace: FullHistogram2dTrace, xa: BarAxis, ya: BarAxis): Histogram2dCalc {
  const xr = calcAllAutoBins(ctx, trace, xa, 'x');
  const yr = calcAllAutoBins(ctx, trace, ya, 'y');
  const serieslen = trace._length;
  const xPos0 = xr.pos0.length > serieslen ? xr.pos0.subarray(0, serieslen) : xr.pos0;
  const yPos0 = yr.pos0.length > serieslen ? yr.pos0.subarray(0, serieslen) : yr.pos0;

  const axisBins = (spec: TraceBinSpec, ax: BarAxis) => {
    const edges: number[] = [];
    const start = r2c(ax, spec.start);
    const end = r2c(ax, spec.end) + (start - tickIncrement(start, spec.size, false)) / 1e6;
    let i = start;
    let guard = 0;
    for (; i < end && guard++ < 1e6; i = tickIncrement(i, spec.size, false)) edges.push(i);
    const nBins = edges.length;
    edges.push(i);
    const d = (i - start) / nBins;
    return { edges: Float64Array.from(edges), n: nBins, d, v0: c2r(ax, start + d / 2), start };
  };
  const X = axisBins(xr.spec, xa);
  const Y = axisBins(yr.spec, ya);
  const nx = X.n;
  const ny = Y.n;
  const norm = trace.histnorm;
  const func = trace.histfunc;
  const densitynorm = norm.indexOf('density') !== -1;
  const extremefunc = func === 'max' || func === 'min';
  const rawCounterData: unknown = 'z' in trace && trace.z !== undefined ? trace.z : isArrayOrTypedArray(trace.marker?.color) && Array.isArray(trace.marker?.color) ? trace.marker!.color : '';
  let binfunc: HistFunc = 'count';
  let doavg = false;
  if (rawCounterData && func !== 'count') {
    doavg = func === 'avg';
    binfunc = func as HistFunc;
  }
  const counter = rawCounterData as ArrayLike<unknown>;
  const z = new Float64Array(nx * ny);
  const isNull = new Uint8Array(nx * ny);
  if (extremefunc) isNull.fill(1);
  const counts = doavg ? new Float64Array(nx * ny) : undefined;
  const xNonuniform = typeof xr.spec.size === 'string';
  const yNonuniform = typeof yr.spec.size === 'string';
  const xStart = xNonuniform ? NaN : xa.type === 'date' ? X.start : Number(xr.spec.start);
  const yStart = yNonuniform ? NaN : ya.type === 'date' ? Y.start : Number(yr.spec.start);
  const xSize = Number(xr.spec.size);
  const ySize = Number(yr.spec.size);
  const xVals = new Float64Array(nx).fill(NaN);
  const yVals = new Float64Array(ny).fill(NaN);
  let uniqueX = true;
  let uniqueY = true;
  let xGapLow = Infinity;
  let xGapHigh = Infinity;
  let yGapLow = Infinity;
  let yGapHigh = Infinity;
  let total = 0;
  const cellOf = new Int32Array(serieslen).fill(-1);
  for (let i = 0; i < serieslen; i++) {
    const xi = xPos0[i];
    const yi = yPos0[i];
    const n = xNonuniform ? findBinEdges(xi, X.edges) : isNumeric(xStart) ? findBinUniform(xi, xStart, xSize) : -1;
    const m = yNonuniform ? findBinEdges(yi, Y.edges) : isNumeric(yStart) ? findBinUniform(yi, yStart, ySize) : -1;
    if (!(n >= 0 && n < nx && m >= 0 && m < ny)) continue;
    const c = m * nx + n;
    cellOf[i] = c;
    if (binfunc === 'count') {
      z[c]++;
      isNull[c] = 0;
      total += 1;
    } else {
      const v = counter[i];
      if (isNumeric(v)) {
        const x = Number(v);
        if (binfunc === 'sum') {
          z[c] += x;
          isNull[c] = 0;
          total += x;
        } else if (binfunc === 'avg') {
          z[c] += x;
          isNull[c] = 0;
          counts![c]++;
        } else if (isNull[c] || !isFinite(z[c])) {
          z[c] = x;
          isNull[c] = 0;
          total += x;
        } else if (binfunc === 'min' ? z[c] > x : z[c] < x) {
          total += x - z[c];
          z[c] = x;
        }
      }
    }
    if (uniqueX) {
      if (Number.isNaN(xVals[n])) xVals[n] = xi;
      else if (xVals[n] !== xi) uniqueX = false;
    }
    if (uniqueY) {
      if (Number.isNaN(yVals[m])) yVals[m] = yi;
      else if (yVals[m] !== yi) uniqueY = false;
    }
    xGapLow = Math.min(xGapLow, xi - X.edges[n]);
    xGapHigh = Math.min(xGapHigh, X.edges[n + 1] - xi);
    yGapLow = Math.min(yGapLow, yi - Y.edges[m]);
    yGapHigh = Math.min(yGapHigh, Y.edges[m + 1] - yi);
  }
  if (doavg) {
    for (let m = 0; m < ny; m++) {
      for (let n = 0; n < nx; n++) {
        const c = m * nx + n;
        if (counts![c]) {
          z[c] /= counts![c];
          total += z[c];
        } else isNull[c] = 1;
      }
    }
  }
  if (norm === 'percent' || norm === 'probability' || norm === 'density' || norm === 'probability density') {
    const inc = (edges: Float64Array, nBins: number, d: number, nonuniform: boolean) => {
      const out = new Float64Array(nBins);
      for (let i = 0; i < nBins; i++) out[i] = nonuniform ? 1 / (edges[i + 1] - edges[i]) : 1 / d;
      return out;
    };
    const xinc = densitynorm ? inc(X.edges, nx, X.d, xNonuniform) : undefined;
    const yinc = densitynorm ? inc(Y.edges, ny, Y.d, yNonuniform) : undefined;
    for (let m = 0; m < ny; m++) {
      let rowTotal = total;
      const yi = yinc ? yinc[m] : undefined;
      if (norm === 'probability density' && yi) rowTotal = total / yi;
      for (let n = 0; n < nx; n++) {
        const c = m * nx + n;
        const s = isNull[c] ? 0 : z[c];
        if (norm === 'percent') z[c] = s * (100 / total);
        else if (norm === 'probability') z[c] = s / total;
        else if (norm === 'density') z[c] = s * (xinc![n] * (yi || 1));
        else z[c] = s * (xinc![n] / rowTotal);
      }
    }
    isNull.fill(0);
  }
  const zRows: (number | null)[][] = [];
  for (let m = 0; m < ny; m++) {
    const row: (number | null)[] = new Array(nx);
    for (let n = 0; n < nx; n++) row[n] = isNull[m * nx + n] ? null : z[m * nx + n];
    zRows.push(row);
  }
  const ranges = (edges: Float64Array, nBins: number, vals: Float64Array | null, gapLow: number, gapHigh: number, ax: BarAxis) => {
    const fn = getBinSpanLabelRound(gapLow, gapHigh, edges, ax);
    const out: [number, number][] = [];
    for (let i = 0; i < nBins; i++) {
      const v = vals ? vals[i] : NaN;
      out.push(Number.isNaN(v) ? [fn(edges[i]), fn(edges[i + 1], true)] : [v, v]);
    }
    return out;
  };
  const evenEdges = (edges: Float64Array, nBins: number) => {
    if (nBins < 1) return edges;
    const out = new Float64Array(nBins + 1);
    const a = edges[0];
    const d = (edges[nBins] - a) / nBins;
    for (let i = 0; i <= nBins; i++) out[i] = a + i * d;
    return out;
  };
  let csr: { offsets: Int32Array; idx: Int32Array } | undefined;
  return {
    z: zRows,
    xDrawEdges: evenEdges(X.edges, nx),
    yDrawEdges: evenEdges(Y.edges, ny),
    xEdges: X.edges,
    yEdges: Y.edges,
    x0: X.v0,
    dx: X.d,
    y0: Y.v0,
    dy: Y.d,
    xRanges: ranges(X.edges, nx, uniqueX ? xVals : null, xGapLow, xGapHigh, xa),
    yRanges: ranges(Y.edges, ny, uniqueY ? yVals : null, yGapLow, yGapHigh, ya),
    pts(row: number, col: number): number[] {
      if (!csr) {
        const cells = nx * ny;
        const offsets = new Int32Array(cells + 1);
        for (let i = 0; i < serieslen; i++) if (cellOf[i] >= 0) offsets[cellOf[i] + 1]++;
        for (let c = 0; c < cells; c++) offsets[c + 1] += offsets[c];
        const fill = offsets.slice(0, cells);
        const idx = new Int32Array(offsets[cells]);
        for (let i = 0; i < serieslen; i++) {
          const c = cellOf[i];
          if (c >= 0) idx[fill[c]++] = i;
        }
        csr = { offsets, idx };
      }
      const c = row * nx + col;
      return Array.from(csr.idx.subarray(csr.offsets[c], csr.offsets[c + 1]));
    },
  };
}

export type { Orientation };

/**
 * Linear-axis tick generation and number formatting.
 *
 * Ported from plotly.js v4.3.1 (src/plots/cartesian/axes.js, src/lib/increment.js,
 * src/lib/search.js, src/lib/index.js) so tick values and labels match Plotly exactly.
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 */
import { format as d3Format } from 'd3-format';

export const MINUS_SIGN = '−';

export interface TickAxis {
  range: [number, number];
  /** axis length in px */
  _length: number;
  /** 'x' | 'y' */
  _letter: 'x' | 'y';
  nticks: number;
  tickmode: string;
  dtick: number;
  tick0: number;
  tickformat: string;
  hoverformat: string;
  exponentformat: string;
  showexponent: string;
  minexponent: number;
  separatethousands: boolean;
  _separators: string;
  _tickround?: number;
  _tickexponent?: number;
}

const roundBase10 = [2, 5, 10];
const SIPREFIXES = ['f', 'p', 'n', 'μ', 'm', '', 'k', 'M', 'G', 'T'];
const SIPREFIXES_EXTENDED = ['q', 'r', 'y', 'z', 'a', ...SIPREFIXES, 'P', 'E', 'Z', 'Y', 'R', 'Q'];
/** axes.js expandRange: widen the range by this fraction so edge ticks survive rounding */
const EPSILON = 0.0001;

/**
 * Lib.roundUp: smallest element of arrayIn greater than val (or the last);
 * with `reverse`, the largest element not above val (or the first).
 */
export function roundUp(val: number, arrayIn: number[], reverse = false): number {
  let low = 0;
  let high = arrayIn.length - 1;
  let c = 0;
  const dlow = reverse ? 0 : 1;
  const dhigh = reverse ? 1 : 0;
  const rounded = reverse ? Math.ceil : Math.floor;
  while (low < high && c++ < 100) {
    const mid = rounded((low + high) / 2);
    if (arrayIn[mid] <= val) low = mid + dlow;
    else high = mid - dhigh;
  }
  return arrayIn[low];
}

function roundDTick(roughDTick: number, base: number, roundingSet: number[]) {
  return base * roundUp(roughDTick / base, roundingSet);
}

/** axes.prepTicks + axes.autoTicks for linear axes. */
export function prepTicks(ax: TickAxis) {
  if (ax.tickmode === 'auto' || !ax.dtick) {
    let nt = ax.nticks;
    if (!nt) {
      const minPx = ax._letter === 'y' ? 40 : 80;
      nt = Math.min(Math.max(ax._length / minPx, 4), 9) + 1;
    }
    const roughDTick = Math.abs(ax.range[1] - ax.range[0]) / nt;
    ax.tick0 = 0;
    const base = Math.pow(10, Math.floor(Math.log(roughDTick) / Math.LN10));
    ax.dtick = roundDTick(roughDTick, base, roundBase10);
    if (ax.dtick === 0 || !isFinite(ax.dtick)) ax.dtick = 1;
  }
  autoTickRound(ax);
}

const isSIFormat = (f: string) => f === 'SI' || f === 'SI extended' || f === 'B';
const beyondSI = (e: number) => e > 14 || e < -15;
const beyondSIExtended = (e: number) => e > 32 || e < -30;

/** fast-isnumeric (numbers and numeric strings; never NaN, ±Infinity or blank strings). */
function isNumericValue(n: unknown): boolean {
  if (typeof n === 'string') {
    if (n.trim() === '') return false;
    const v = +n;
    return v - v < 1;
  }
  return typeof n === 'number' && n - n < 1;
}

/** The axis fields autoTickRound reads and writes. `range` is in data units (log axes: 10^range). */
export interface TickRoundAxis {
  /** a number, or a log axis 'L<f>' / 'D1' / 'D2' */
  dtick: number | string;
  range: [number, number];
  exponentformat: string;
  minexponent: number;
  _tickround?: number;
  _tickexponent?: number;
}

/**
 * axes.js autoTickRound for numeric axes: label precision from dtick and the
 * common exponent from the range. Log 'L<f>' dticks round like a linear step of
 * f; 'D1'/'D2' get no tick rounding (Plotly's null, here undefined).
 */
export function autoTickRound(ax: TickRoundAxis) {
  let dtick: number | string = ax.dtick;
  ax._tickexponent = 0;
  if (!isNumericValue(dtick) && typeof dtick !== 'string') dtick = 1;
  if (typeof dtick === 'string' && !isNumericValue(dtick)) {
    if (dtick.charAt(0) !== 'L') {
      // D1 or D2 (log)
      ax._tickround = undefined;
      return;
    }
    dtick = Number(dtick.slice(1));
  }
  ax._tickround = 2 - Math.floor(Math.log(Number(dtick)) / Math.LN10 + 0.01);
  const maxend = Math.max(Math.abs(ax.range[0]), Math.abs(ax.range[1]));
  const rangeexp = Math.floor(Math.log(maxend) / Math.LN10 + 0.01);
  const minexponent = ax.minexponent === undefined ? 3 : ax.minexponent;
  if (Math.abs(rangeexp) > minexponent) {
    const f = ax.exponentformat;
    if (
      (isSIFormat(f) && f !== 'SI extended' && !beyondSI(rangeexp)) ||
      (f === 'SI extended' && !beyondSIExtended(rangeexp))
    ) {
      ax._tickexponent = 3 * Math.round((rangeexp - 1) / 3);
    } else ax._tickexponent = rangeexp;
  }
}

/** Lib.increment: step that avoids accumulating float error (0.1 + 0.2). */
export function increment(x: number, delta: number): number {
  if (!delta) return x;
  const scale = 1 / Math.abs(delta);
  let newX = scale > 1 ? (scale * x + scale * delta) / scale : x + delta;
  const lenX1 = String(newX).length;
  if (lenX1 > 16) {
    const lenDt = String(delta).length;
    const lenX0 = String(x).length;
    if (lenX1 >= lenX0 + lenDt) {
      const s = newX.toPrecision(12);
      if (s.indexOf('e+') === -1) newX = +s;
    }
  }
  return newX;
}

/**
 * axes.js snapToGrid (plotly.js 4.0): undo float roundoff in a tick value when
 * it is within dtick * 1e-6 of its ideal grid position.
 */
export function snapToGrid(l: number, tick0: number, dtick: number): number {
  if (![dtick, l, tick0].every(Number.isFinite) || dtick === 0) return l;
  const ideal = tick0 + Math.round((l - tick0) / dtick) * dtick;
  return l !== ideal && Math.abs(l - ideal) < Math.abs(dtick) * 1e-6 ? ideal : l;
}

/** Tick values inside the range (axes.calcTicks, linear auto ticks). */
export function calcTickValues(ax: TickAxis): number[] {
  const rng = ax.range;
  const axrev = rng[1] < rng[0];
  const delta = (rng[1] - rng[0]) * EPSILON;
  const r0 = rng[0] - delta;
  const endTick = rng[1] + delta;
  const sRound = axrev ? Math.floor : Math.ceil;
  const dtick = ax.dtick;
  let x = sRound((r0 - ax.tick0) / dtick) * dtick + ax.tick0;
  const maxTicks = Math.max(1000, ax._length || 0);
  const vals: number[] = [];
  let prev: number | undefined;
  for (; axrev ? x >= endTick : x <= endTick; x = increment(x, (axrev ? -1 : 1) * dtick)) {
    if (vals.length > maxTicks || x === prev) break;
    prev = x;
    vals.push(snapToGrid(x, ax.tick0, dtick));
  }
  return vals;
}

export function numSeparate(value: string, separators: string, separatethousands: boolean): string {
  const thousandsRe = /(\d+)(\d{3})/;
  const decimalSep = separators.charAt(0);
  const thouSep = separators.charAt(1);
  const x = value.split('.');
  let x1 = x[0];
  const x2 = x.length > 1 ? decimalSep + x[1] : '';
  if (thouSep && (x.length > 1 || x1.length > 4 || separatethousands)) {
    while (thousandsRe.test(x1)) x1 = x1.replace(thousandsRe, '$1' + thouSep + '$2');
  }
  return x1 + x2;
}

const fmtCache = new Map<string, (n: number) => string>();
function d3fmt(spec: string) {
  let f = fmtCache.get(spec);
  if (!f) {
    try {
      f = d3Format(spec);
    } catch {
      f = (n: number) => String(n);
    }
    fmtCache.set(spec, f);
  }
  return f;
}

/**
 * axes.tickText + formatLinear: picks the exponent override per tick
 * (showexponent first/last/all/none; zero never gets a suffix).
 */
export function tickText(ax: TickAxis, v: number, index: number, count: number, hover = false): string {
  const first = index === 0;
  const last = index === count - 1;
  const isHidden = (s: string | undefined) => {
    if (s === undefined) return true;
    if (hover) return s === 'none';
    if (s === 'all') return false;
    if (s === 'first') return !first;
    if (s === 'last') return !last;
    return true;
  };
  let hideexp = hover ? 'never' : ax.exponentformat !== 'none' && isHidden(ax.showexponent) ? 'hide' : '';
  if (hideexp === 'never') hideexp = '';
  else if (ax.showexponent === 'all' && Math.abs(v / ax.dtick) < 1e-6) hideexp = 'hide';
  return numFormat(v, ax, hover, hideexp || undefined);
}

/** The axis fields numFormat reads (a TickAxis, or a log axis with its range in data units). */
export type NumFormatAxis = Pick<
  TickAxis,
  'range' | 'tickformat' | 'hoverformat' | 'exponentformat' | 'showexponent' | 'minexponent' | 'separatethousands' | '_separators' | '_tickround' | '_tickexponent'
> & { dtick: number | string };

/** axes.js numFormat. Returns a label string (may contain <sup> for 'power'). */
export function numFormat(v: number, ax: NumFormatAxis, hover = false, fmtoverride?: string): string {
  let isNeg = v < 0;
  let tickRound = ax._tickround ?? 0;
  let exponentFormat = fmtoverride || ax.exponentformat || 'B';
  let exponent = ax._tickexponent ?? 0;
  let tickformat = ax.tickformat;

  if (hover) {
    const ah = {
      exponentformat: exponentFormat,
      minexponent: ax.minexponent,
      dtick: ax.showexponent === 'none' ? ax.dtick : isFinite(v) ? Math.abs(v) || 1 : 1,
      range: (ax.showexponent === 'none' ? ax.range : [0, v || 1]) as [number, number],
      _tickround: 0,
      _tickexponent: 0,
    };
    autoTickRound(ah);
    tickRound = (Number(ah._tickround) || 0) + 4;
    exponent = ah._tickexponent;
    if (ax.hoverformat) tickformat = ax.hoverformat;
  }

  if (tickformat) return d3fmt(tickformat)(v).replace(/-/g, MINUS_SIGN);

  if (exponentFormat === 'none') exponent = 0;

  let a = Math.abs(v);
  let s: string;
  const e = Math.pow(10, -tickRound) / 2;
  if (a < e) {
    s = '0';
    isNeg = false;
  } else {
    if (exponent) {
      a *= Math.pow(10, -exponent);
      tickRound += exponent;
    }
    if (tickRound === 0) {
      s = String(Math.round(a));
    } else if (tickRound < 0) {
      const mag = Math.pow(10, -tickRound);
      s = String(Math.round(a / mag) * mag);
    } else {
      s = a.toFixed(Math.min(20, tickRound)).replace(/\.?0+$/, '');
    }
    s = numSeparate(s, ax._separators, ax.separatethousands);
  }

  if (exponent && exponentFormat !== 'hide') {
    if (isSIFormat(exponentFormat) && (exponentFormat === 'SI extended' ? beyondSIExtended(exponent) : beyondSI(exponent))) {
      exponentFormat = 'power';
    }
    let signed: string;
    if (exponent < 0) signed = MINUS_SIGN + -exponent;
    else if (exponentFormat !== 'power') signed = '+' + exponent;
    else signed = String(exponent);

    if (exponentFormat === 'e' || exponentFormat === 'E') s += exponentFormat + signed;
    else if (exponentFormat === 'power') s += '×10<sup>' + signed + '</sup>';
    else if (exponentFormat === 'B' && exponent === 9) s += 'B';
    else if (isSIFormat(exponentFormat)) {
      s += exponentFormat === 'SI extended' ? SIPREFIXES_EXTENDED[exponent / 3 + 10] : SIPREFIXES[exponent / 3 + 5];
    }
  }
  return isNeg ? MINUS_SIGN + s : s;
}

// --------------------------------------------------------------------------
// shared helpers for the log and category ports
// --------------------------------------------------------------------------

/** Lib.mod: modulus in [0, d). */
function mod(v: number, d: number): number {
  const out = v % d;
  return out < 0 ? out + d : out;
}

/** Lib.constrain */
function constrain(v: number, v0: number, v1: number): number {
  if (v0 > v1) return Math.max(v1, Math.min(v0, v));
  return Math.max(v0, Math.min(v1, v));
}

/** axes.js expandRange: add a tiny bit so we get ticks which may have rounded out */
function expandRange(range: [number, number]): [number, number] {
  const delta = (range[1] - range[0]) * EPSILON;
  return [range[0] - delta, range[1] + delta];
}

/** axes.tickText isHidden: is showexponent (or showtickprefix/suffix) off for this tick? */
function isHiddenFor(showAttr: string | undefined, hover: boolean, first: boolean, last: boolean): boolean {
  if (showAttr === undefined) return true;
  if (hover) return showAttr === 'none';
  if (showAttr === 'all') return false;
  if (showAttr === 'first') return !first;
  if (showAttr === 'last') return !last;
  return true;
}

/**
 * One tick label with the per-label font size and offsets Plotly applies
 * (tickTextObj fields). The overlay draws it at fontSize px and adds dx/dy
 * to the position axes.makeLabelFns computes, using fontSize in place of the
 * axis font size there (x labels: y = standoff + fontSize; y labels:
 * y = tick + fontSize * MID_SHIFT).
 */
export interface TickLabel {
  /** may contain <sup> (exponentformat 'power') */
  text: string;
  /** px; tickfont.size scaled by 1.25 for powers of ten in 'power' format, 0.75 for small digits */
  fontSize: number;
  /** px offsets (formatLog nudges labels starting with 0/1 on 'D1' axes) */
  dx: number;
  dy: number;
}

// --------------------------------------------------------------------------
// log axes (axes.js autoTicks / tickIncrement / tickFirst / calcTicks / formatLog)
// --------------------------------------------------------------------------

/** set_convert LOG_CLIP: nonpositive values clip this many axis lengths past the low end */
export const LOG_CLIP = 10;

/**
 * set_convert toLog without clipping (c2l / d2l on log axes): log10 of a
 * positive value, NaN (Plotly's BADNUM) otherwise. Uses Math.log(v) / Math.LN10
 * like Plotly (not Math.log10), so results match bit for bit.
 */
export function toLog(v: number): number {
  return v > 0 ? Math.log(v) / Math.LN10 : NaN;
}

/**
 * set_convert toLog with `clip`: nonpositive values map LOG_CLIP axis lengths
 * past the negative end of `range` (log10 units) instead of NaN. Plotly's SVG
 * scatter lines use this so a run to zero drops off the plot rather than
 * breaking (scatter/line_points.js; scattergl leaves a gap instead).
 */
export function toLogClipped(v: number, range: [number, number]): number {
  if (v > 0) return Math.log(v) / Math.LN10;
  if (v <= 0) return 0.5 * (range[0] + range[1] - 2 * LOG_CLIP * Math.abs(range[0] - range[1]));
  return NaN;
}

const roundLog1 = [-0.046, 0, 0.301, 0.477, 0.602, 0.699, 0.778, 0.845, 0.903, 0.954, 1];
const roundLog2 = [-0.301, 0, 0.301, 0.699, 1];

/** d3.round(x, 1) */
function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

export interface LogTickAxis {
  /** [start, end] in log10 units (Plotly's log `range`); start > end reverses the axis */
  range: [number, number];
  /** axis length in px */
  _length: number;
  _letter: 'x' | 'y';
  /** max number of ticks; 0 picks it from the axis length */
  nticks: number;
  /** 'auto' (default when omitted) computes dtick/tick0 */
  tickmode?: string;
  /**
   * tick step: a whole number of decades, 'D1' (every digit), 'D2' (2 and 5)
   * or 'L<f>' (linear steps of f in data units)
   */
  dtick: number | string;
  /** 0 for auto ticks (log10 units for numeric dticks, data units for 'L') */
  tick0: number;
  tickformat: string;
  hoverformat: string;
  exponentformat: string;
  showexponent: string;
  minexponent: number;
  separatethousands: boolean;
  _separators: string;
  /** labels between powers of ten on 'D' axes: 'small digits' (default), 'complete', 'none' */
  minorloglabels?: string;
  tickfont?: { size: number };
  _tickround?: number;
  _tickexponent?: number;
  /** rough tick spacing (log10 units) prepLogTicks derived from the range */
  _roughDTick?: number;
  /** first and last tick values from calcLogTickValues */
  _tmin?: number;
  _tmax?: number;
}

/** The numFormat view of a log axis: Plotly's ax.range.map(ax.r2d), i.e. the range in data units. */
function logFormatAxis(ax: LogTickAxis): NumFormatAxis {
  return {
    range: [Math.pow(10, ax.range[0]), Math.pow(10, ax.range[1])],
    dtick: ax.dtick,
    tickformat: ax.tickformat,
    hoverformat: ax.hoverformat,
    exponentformat: ax.exponentformat,
    showexponent: ax.showexponent,
    minexponent: ax.minexponent,
    separatethousands: ax.separatethousands,
    _separators: ax._separators,
    _tickround: ax._tickround,
    _tickexponent: ax._tickexponent,
  };
}

/** axes.autoTicks, log branch. */
function autoLogTicks(ax: LogTickAxis, roughDTick: number) {
  ax.tick0 = 0;
  const rng = ax.range;
  if (roughDTick > 0.7) {
    // only show powers of 10
    ax.dtick = Math.ceil(roughDTick);
  } else if (Math.abs(rng[1] - rng[0]) < 1) {
    // span is less than one power of 10: ticks on a linear scale, labeled fully
    const nt = 1.5 * Math.abs((rng[1] - rng[0]) / roughDTick);
    roughDTick = Math.abs(Math.pow(10, rng[1]) - Math.pow(10, rng[0])) / nt;
    const base = Math.pow(10, Math.floor(Math.log(roughDTick) / Math.LN10));
    ax.dtick = 'L' + roundDTick(roughDTick, base, roundBase10);
  } else {
    // include intermediates between powers of 10, labeled with small digits
    ax.dtick = roughDTick > 0.3 ? 'D2' : 'D1';
  }
  if (ax.dtick === 0) ax.dtick = 1;
}

/**
 * axes.prepTicks for a log axis: auto dtick (whole decades, 'D2', 'D1' or
 * 'L<f>' below one decade) and label rounding.
 */
export function prepLogTicks(ax: LogTickAxis): void {
  if (ax.tickmode === 'auto' || ax.tickmode === undefined || !ax.dtick) {
    let nt = ax.nticks;
    if (!nt) {
      const minPx = ax._letter === 'y' ? 40 : 80;
      nt = constrain(ax._length / minPx, 4, 9) + 1;
    }
    ax._roughDTick = Math.abs(ax.range[1] - ax.range[0]) / nt;
    autoLogTicks(ax, ax._roughDTick);
  }
  if (!ax.tick0) ax.tick0 = 0;
  // autoTickRound reads the range in data units (ax.r2d)
  const r = logFormatAxis(ax);
  autoTickRound(r);
  ax._tickround = r._tickround;
  ax._tickexponent = r._tickexponent;
}

/** axes.tickIncrement for log axes: decades, 'L' (linear data steps) or 'D' (digits). */
export function logTickIncrement(x: number, dtick: number | string, axrev = false): number {
  const axSign = axrev ? -1 : 1;
  if (isNumericValue(dtick)) return increment(x, axSign * Number(dtick));
  const d = String(dtick);
  const tType = d.charAt(0);
  const dtSigned = axSign * Number(d.slice(1));
  if (tType === 'L') return Math.log(Math.pow(10, x) + dtSigned) / Math.LN10;
  if (tType === 'D') {
    // log10 of 2, 5, 10 or all digits (logs just have to be close enough to round)
    const tickset = d === 'D2' ? roundLog2 : roundLog1;
    const x2 = x + axSign * 0.01;
    const frac = roundUp(mod(x2, 1), tickset, axrev);
    return Math.floor(x2) + Math.log(round1(Math.pow(10, frac))) / Math.LN10;
  }
  throw new Error('unrecognized dtick ' + d);
}

/** axes.tickFirst for log axes: the first tick at or past the (slightly expanded) range start. */
export function logTickFirst(ax: Pick<LogTickAxis, 'range' | 'dtick' | 'tick0'>): number {
  const rng = ax.range;
  const axrev = rng[1] < rng[0];
  const sRound = axrev ? Math.floor : Math.ceil;
  const r0 = expandRange(rng)[0];
  const dtick = ax.dtick;
  const tick0 = Number(ax.tick0);
  if (isNumericValue(dtick)) {
    const dt = Number(dtick);
    return sRound((r0 - tick0) / dt) * dt + tick0;
  }
  const d = String(dtick);
  const tType = d.charAt(0);
  const dtNum = Number(d.slice(1));
  if (tType === 'L') return Math.log(sRound((Math.pow(10, r0) - tick0) / dtNum) * dtNum + tick0) / Math.LN10;
  if (tType === 'D') {
    const tickset = d === 'D2' ? roundLog2 : roundLog1;
    const frac = roundUp(mod(r0, 1), tickset, axrev);
    return Math.floor(r0) + Math.log(round1(Math.pow(10, frac))) / Math.LN10;
  }
  throw new Error('unrecognized dtick ' + d);
}

/**
 * Tick positions (log10 units, i.e. linearized values) inside the range, as
 * axes.calcTicks finds them for a log axis (call prepLogTicks first). Ordered
 * from range[0] to range[1]. Grid lines and tick marks go at ax.l2p(value).
 */
export function calcLogTickValues(ax: LogTickAxis): number[] {
  const rng = ax.range;
  const axrev = rng[1] < rng[0];
  const maxTicks = Math.max(1000, ax._length || 0);
  const [startTick, endTick] = expandRange(rng);
  const x0 = logTickFirst(ax);
  ax._tmin = x0;
  const vals: number[] = [];
  // No visible ticks? Quit.
  if (x0 < startTick !== axrev) {
    ax._tmax = undefined;
    return vals;
  }
  let prevX: number | null = null;
  for (let x = x0; axrev ? x >= endTick : x <= endTick; x = logTickIncrement(x, ax.dtick, axrev)) {
    // no more than one tick per pixel, and each value different from the previous
    if (vals.length > maxTicks || x === prevX) break;
    prevX = x;
    vals.push(x);
  }
  ax._tmax = vals[vals.length - 1];
  return vals;
}

/**
 * axes.tickText + formatLog for one log tick at `x` (log10 units). `first` /
 * `last` drive showexponent 'first'/'last'; `hover` gives the hover precision
 * (as axes.hoverLabelText does; prefer logHoverText for hover labels).
 */
export function logTickText(
  ax: LogTickAxis,
  x: number,
  flags: { first?: boolean; last?: boolean } = {},
  hover = false,
): TickLabel {
  const out: TickLabel = { text: '', fontSize: ax.tickfont?.size ?? 12, dx: 0, dy: 0 };
  const first = !!flags.first;
  const last = !!flags.last;
  let hideexp = hover ? 'never' : ax.exponentformat !== 'none' && isHiddenFor(ax.showexponent, hover, first, last) ? 'hide' : '';
  const extraPrecision = hover;

  let dtick: number | string = ax.dtick;
  let dtChar0: string | false = typeof dtick === 'string' && dtick.charAt(0);
  // hover labels must never hide the exponent; axis formatting takes over
  if (hideexp === 'never') hideexp = '';
  if (extraPrecision && dtChar0 !== 'L') {
    dtick = 'L3';
    dtChar0 = 'L';
  }
  const fax = logFormatAxis(ax);
  const minorDigits = ax.minorloglabels ?? 'small digits';

  if (ax.tickformat || dtChar0 === 'L') {
    out.text = numFormat(Math.pow(10, x), fax, extraPrecision, hideexp || undefined);
  } else if (isNumericValue(dtick) || (dtChar0 === 'D' && (minorDigits === 'complete' || mod(x + 0.01, 1) < 0.1))) {
    if (minorDigits === 'complete' && !(mod(x + 0.01, 1) < 0.1)) out.fontSize *= 0.75;
    const parts = Math.pow(10, x).toExponential(0).split('e');
    const p = +parts[1];
    const absP = Math.abs(p);
    const ef = ax.exponentformat;
    if (ef === 'power' || (isSIFormat(ef) && ef !== 'SI extended' && beyondSI(p)) || (ef === 'SI extended' && beyondSIExtended(p))) {
      out.text = parts[0];
      if (absP > 0) out.text += 'x10';
      if (out.text === '1x10') out.text = '10';
      if (p !== 0 && p !== 1) out.text += '<sup>' + (p > 0 ? '' : MINUS_SIGN) + absP + '</sup>';
      out.fontSize *= 1.25;
    } else if ((ef === 'e' || ef === 'E') && absP > 2) {
      out.text = parts[0] + ef + (p > 0 ? '+' : MINUS_SIGN) + absP;
    } else {
      // Plotly formats these with hover precision ('fakehover'), so hoverformat applies too
      out.text = numFormat(Math.pow(10, x), fax, true, '');
      if (dtick === 'D1' && ax._letter === 'y') out.dy -= out.fontSize / 6;
    }
  } else if (dtChar0 === 'D') {
    out.text = minorDigits === 'none' ? '' : String(Math.round(Math.pow(10, mod(x, 1))));
    out.fontSize *= 0.75;
  } else {
    throw new Error('unrecognized dtick ' + String(dtick));
  }

  // if 9's are printed on log scale, move the 10's away a bit
  if (ax.dtick === 'D1') {
    const firstChar = out.text.charAt(0);
    if (firstChar === '0' || firstChar === '1') {
      if (ax._letter === 'y') {
        out.dx -= out.fontSize / 4;
      } else {
        out.dy += out.fontSize / 2;
        out.dx += (ax.range[1] > ax.range[0] ? 1 : -1) * out.fontSize * (x < 0 ? 0.5 : 0.25);
      }
    }
  }
  return out;
}

/**
 * Tick labels for calcLogTickValues' values (call prepLogTicks first): powers
 * of ten through exponentformat ('B' → 1, 10, 100, 1000, 10k, 100k, 1M...;
 * 'power' → 1, 10, 10<sup>2</sup>...; 'e' → 1, 10, 100, 1e+3...), 2 and 5 (D2)
 * or every digit (D1) as small digits between them, and full numbers on
 * sub-decade ('L') axes.
 */
export function logTickLabels(ax: LogTickAxis, values: ArrayLike<number>): TickLabel[] {
  const out: TickLabel[] = [];
  const n = values.length;
  for (let i = 0; i < n; i++) out.push(logTickText(ax, values[i], { first: i === 0, last: i === n - 1 }));
  return out;
}

/**
 * axes.hoverLabelText for a log axis. `c` is the calcdata value, i.e. the
 * data value itself (not its log): nonpositive values cannot sit on the axis
 * but still get a label ('0', or '−' + the label of -c). `hoverformat`
 * overrides the axis one (trace x/yhoverformat).
 */
export function logHoverText(ax: LogTickAxis, c: number, hoverformat?: string): string {
  const a = hoverformat ? { ...ax, hoverformat } : ax;
  const logOffScale = c <= 0;
  const tx = logTickText(a, toLog(logOffScale ? -c : c), {}, true).text;
  if (logOffScale) return c === 0 ? '0' : MINUS_SIGN + tx;
  return tx;
}

// --------------------------------------------------------------------------
// category axes (axes.js prepTicks / autoTicks / tickFirst / calcTicks / formatCategory)
// --------------------------------------------------------------------------

export interface CategoryTickAxis {
  /** [start, end] in category index units (category i sits at i); start > end reverses */
  range: [number, number];
  /** axis length in px */
  _length: number;
  /** max number of ticks; 0 picks it from the axis length and tick font */
  nticks: number;
  /** 'auto' (default when omitted) computes dtick/tick0 */
  tickmode?: string;
  /** whole number of categories between ticks */
  dtick: number;
  tick0: number;
  tickfont?: { size: number };
  /** the axis' categories in index order (ax._categories) */
  _categories: ArrayLike<unknown>;
  _roughDTick?: number;
  _tmin?: number;
  _tmax?: number;
}

/**
 * axes.prepTicks + autoTicks for a category axis: room for one label per
 * round(1.2 * tickfont.size) px, so dtick = ceil(max(span / (length / minPx), 1)).
 */
export function prepCategoryTicks(ax: CategoryTickAxis): void {
  if (ax.tickmode === 'auto' || ax.tickmode === undefined || !ax.dtick) {
    let nt = ax.nticks;
    if (!nt) {
      // Lib.bigFont
      const minPx = ax.tickfont ? Math.round(1.2 * (ax.tickfont.size || 12)) : 15;
      nt = ax._length / minPx;
    }
    ax._roughDTick = Math.abs(ax.range[1] - ax.range[0]) / nt;
    ax.tick0 = 0;
    ax.dtick = Math.ceil(Math.max(ax._roughDTick, 1));
    if (ax.dtick === 0) ax.dtick = 1;
  }
  if (!ax.tick0) ax.tick0 = 0;
  // autoTickRound's rounding is unused: formatCategory prints the names as they are
}

/** axes.tickFirst for category axes: never before the first or after the last category. */
export function categoryTickFirst(ax: Pick<CategoryTickAxis, 'range' | 'dtick' | 'tick0' | '_categories'>): number {
  const rng = ax.range;
  const axrev = rng[1] < rng[0];
  const sRound = axrev ? Math.floor : Math.ceil;
  const r0 = expandRange(rng)[0];
  const tmin = sRound((r0 - ax.tick0) / ax.dtick) * ax.dtick + ax.tick0;
  return constrain(tmin, 0, ax._categories.length - 1);
}

/**
 * Tick positions (category indices) inside the range, as axes.calcTicks finds
 * them for a category axis (call prepCategoryTicks first): every dtick-th
 * category, none past the ends of the category list.
 */
export function calcCategoryTickValues(ax: CategoryTickAxis): number[] {
  const rng = ax.range;
  const axrev = rng[1] < rng[0];
  const maxTicks = Math.max(1000, ax._length || 0);
  const [startTick, expandedEnd] = expandRange(rng);
  const x0 = categoryTickFirst(ax);
  ax._tmin = x0;
  const vals: number[] = [];
  // No visible ticks? (all categories off the edge)
  if (x0 < startTick !== axrev) {
    ax._tmax = undefined;
    return vals;
  }
  const endTick = axrev ? Math.max(-0.5, expandedEnd) : Math.min(ax._categories.length - 0.5, expandedEnd);
  let prevX: number | null = null;
  for (let x = x0; axrev ? x >= endTick : x <= endTick; x = increment(x, (axrev ? -1 : 1) * ax.dtick)) {
    if (vals.length > maxTicks || x === prevX) break;
    prevX = x;
    vals.push(x);
  }
  ax._tmax = vals[vals.length - 1];
  return vals;
}

/** axes.js formatCategory: the category name at round(x), or '' outside the list. */
export function categoryTickText(ax: Pick<CategoryTickAxis, '_categories'>, x: number): string {
  let tt = ax._categories[Math.round(x)];
  if (tt === undefined) tt = '';
  return String(tt);
}

/** Tick labels for calcCategoryTickValues' values: the category names. */
export function categoryTickLabels(ax: Pick<CategoryTickAxis, '_categories'>, values: ArrayLike<number>): string[] {
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) out.push(categoryTickText(ax, values[i]));
  return out;
}

/**
 * axes.hoverLabelText for a category axis: `c` is the calcdata value (the
 * category index); the label is that category's name ('' when there is none).
 */
export function categoryHoverText(ax: Pick<CategoryTickAxis, '_categories'>, c: number): string {
  // c2l = Lib.ensureNumber
  return categoryTickText(ax, isNumericValue(c) ? Number(c) : NaN);
}

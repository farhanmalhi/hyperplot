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
const EPSILON = 1e-10;

/** Lib.roundUp: smallest element of arrayIn greater than val (or the last). */
export function roundUp(val: number, arrayIn: number[]): number {
  let low = 0;
  let high = arrayIn.length - 1;
  let c = 0;
  while (low < high && c++ < 100) {
    const mid = Math.floor((low + high) / 2);
    if (arrayIn[mid] <= val) low = mid + 1;
    else high = mid;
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

export function autoTickRound(ax: Pick<TickAxis, 'dtick' | 'range' | 'exponentformat' | 'minexponent' | '_tickround' | '_tickexponent'>) {
  let dtick = ax.dtick;
  ax._tickexponent = 0;
  if (!isFinite(dtick)) dtick = 1;
  ax._tickround = 2 - Math.floor(Math.log(dtick) / Math.LN10 + 0.01);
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

/** axes.js numFormat. Returns a label string (may contain <sup> for 'power'). */
export function numFormat(v: number, ax: TickAxis, hover = false, fmtoverride?: string): string {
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

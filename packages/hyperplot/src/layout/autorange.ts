/**
 * Autorange, ported from plotly.js v4.3.1 (src/plots/cartesian/autorange.js
 * getAutoRange / makePadFn / findExtremes, traces/heatmap/make_bound_array.js).
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 *
 * Everything works in linearized units: data for linear axes, ms for dates,
 * log10 for log axes, the category index for category axes. getAutoRange is
 * the same for every type; what differs is how extremes are found (log axes
 * skip nonpositive values) and that rangemode only applies to linear axes.
 */
import type { AxisType } from './defaults';
import { toLog } from './ticks';

const FP_SAFE = Number.MAX_VALUE * 1e-4;

export interface Extreme {
  val: number;
  /** pixel padding beyond the value */
  pad: number;
  /** add 5% of the axis length */
  extrapad: boolean;
  nopad?: boolean;
}

export interface AutorangeOptions {
  /** axis length in px */
  length: number;
  rangemode?: 'normal' | 'tozero' | 'nonnegative';
  reversed?: boolean;
  /** when given, rangemode is ignored unless 'linear' (range_defaults only coerces it there) */
  type?: AxisType;
}

export function getAutoRange(mins: Extreme[], maxs: Extreme[], opts: AutorangeOptions): [number, number] | null {
  if (mins.length === 0 || maxs.length === 0) return null;
  const axLen = opts.length;
  const extrappad = 0.05 * axLen;
  const getPad = (pt: Extreme) => (pt.nopad ? 0 : pt.pad + (pt.extrapad ? extrappad : 0));

  let minmin = mins[0].val;
  let maxmax = maxs[0].val;
  for (let i = 1; i < mins.length; i++) {
    if (minmin !== maxmax) break;
    minmin = Math.min(minmin, mins[i].val);
  }
  for (let i = 1; i < maxs.length; i++) {
    if (minmin !== maxmax) break;
    maxmax = Math.max(maxmax, maxs[i].val);
  }

  const rangemode = opts.type === undefined || opts.type === 'linear' ? opts.rangemode : 'normal';
  const toZero = rangemode === 'tozero';
  const nonNegative = rangemode === 'nonnegative';
  const minSpan = axLen / 10;
  let mbest = 0;
  let minbest: Extreme = mins[0];
  let maxbest: Extreme = maxs[0];

  for (const minpt of mins) {
    for (const maxpt of maxs) {
      const dv = maxpt.val - minpt.val;
      if (dv > 0) {
        const dp = axLen - getPad(minpt) - getPad(maxpt);
        if (dp > minSpan) {
          if (dv / dp > mbest) {
            minbest = minpt;
            maxbest = maxpt;
            mbest = dv / dp;
          }
        } else if (dv / axLen > mbest) {
          minbest = { val: minpt.val, nopad: true, pad: 0, extrapad: false };
          maxbest = { val: maxpt.val, nopad: true, pad: 0, extrapad: false };
          mbest = dv / axLen;
        }
      }
    }
  }

  let range: [number, number];
  if (minmin === maxmax) {
    const lower = minmin - 1;
    const upper = minmin + 1;
    if (toZero) {
      if (minmin === 0) range = [0, 1];
      else {
        const maxPad = (minmin > 0 ? maxs : mins).reduce((p, pt) => Math.max(p, getPad(pt)), 0);
        const rangeEnd = minmin / (1 - Math.min(0.5, maxPad / axLen));
        range = minmin > 0 ? [0, rangeEnd] : [rangeEnd, 0];
      }
    } else if (nonNegative) {
      range = [Math.max(0, lower), Math.max(1, upper)];
    } else {
      range = [lower, upper];
    }
  } else {
    if (toZero) {
      if (minbest.val >= 0) minbest = { val: 0, nopad: true, pad: 0, extrapad: false };
      if (maxbest.val <= 0) maxbest = { val: 0, nopad: true, pad: 0, extrapad: false };
    } else if (nonNegative) {
      if (minbest.val - mbest * getPad(minbest) < 0) minbest = { val: 0, nopad: true, pad: 0, extrapad: false };
      if (maxbest.val <= 0) maxbest = { val: 1, nopad: true, pad: 0, extrapad: false };
    }
    mbest = (maxbest.val - minbest.val) / (axLen - getPad(minbest) - getPad(maxbest));
    range = [minbest.val - mbest * getPad(minbest), maxbest.val + mbest * getPad(maxbest)];
  }
  if (opts.reversed) range.reverse();
  return range;
}

/**
 * scattergl axis expansion (scatter/calc.js calcAxisExpansion +
 * scattergl/calc.js ppad rules) for traces without fill or error bars.
 */
export function scatterExtremes(
  ext: { xmin: number; xmax: number; ymin: number; ymax: number },
  opts: { markers: boolean; markerSize: number; count: number },
): { x: { min: Extreme; max: Extreme }; y: { min: Extreme; max: Extreme } } {
  let ppad = 0;
  if (opts.markers) {
    ppad =
      opts.count < 1e5
        ? Math.max(opts.markerSize / 1.6, 3) // scatter calcMarkerSize
        : Math.max(opts.markerSize, 3); // scattergl big-data path (v4 convert: sizeFactor 1)
  }
  const xPadded = opts.markers; // no markers/text -> tight x
  const xp = xPadded ? ppad : 0;
  return {
    x: {
      min: { val: ext.xmin, pad: xp, extrapad: xPadded },
      max: { val: ext.xmax, pad: xp, extrapad: xPadded },
    },
    y: {
      min: { val: ext.ymin, pad: ppad, extrapad: true },
      max: { val: ext.ymax, pad: ppad, extrapad: true },
    },
  };
}

/**
 * findExtremes' value scan on a log axis, over calcdata (the data values
 * themselves): the smallest positive value and the largest value, both in
 * log10 units. Zeros and negatives never set the minimum; an end with no
 * positive value is NaN (no extreme on that axis). Scan big columns in chunks
 * with `start`/`end` and merge with Math.min/Math.max.
 *
 * Equivalent shortcut: the min/max of the finite toLog(v) values, which is
 * what extents over a log10-transformed column (nonpositive → NaN) give.
 */
export function logDataExtent(values: ArrayLike<number>, start = 0, end = values.length): { min: number; max: number } {
  let vmin = Infinity;
  let vmax = -Infinity;
  const e = Math.min(end, values.length);
  for (let i = start; i < e; i++) {
    const v = values[i];
    // data is not linearized yet so we still have to filter out negative logs
    if (v < vmin && v > 0) vmin = v;
    if (v > vmax && v < FP_SAFE) vmax = v;
  }
  const lmin = toLog(vmin);
  const lmax = toLog(vmax);
  return {
    min: Math.abs(lmin) < FP_SAFE ? lmin : NaN,
    max: Math.abs(lmax) < FP_SAFE ? lmax : NaN,
  };
}

/**
 * heatmap/make_bound_array.js for heatmaps (not contours or histograms): the
 * numbricks + 1 cell edges in calcdata units (data for linear and log, ms for
 * dates, indices for categories). `values` are the trace's x (or y) calcdata,
 * `v0` its x0 (y0) as calcdata (log: d2c, others: r2c; undefined → 0) and `dv`
 * dx (dy). Heatmaps autorange tightly to these edges (findExtremes, no
 * padding), in linearized units: toLog(edge) on log axes, which drops
 * nonpositive edges.
 *
 * Category axes always use x0/dx (cells at -0.5, 0.5, ... from the first
 * category); log axes put edges at geometric midpoints between centres.
 */
export function heatmapBoundArray(
  type: AxisType,
  values: ArrayLike<number> | null | undefined,
  v0In: number | undefined,
  dvIn: number | undefined,
  numbricks: number,
): number[] {
  let arrayOut: number[] = [];
  const arrayIn = values;
  const isLog = type === 'log';
  if (arrayIn && arrayIn.length > 1 && type !== 'category') {
    const len = arrayIn.length;
    if (len <= numbricks) {
      // given vals are brick centers
      if (numbricks === 1) {
        arrayOut = isLog ? [0.5 * arrayIn[0], 2 * arrayIn[0]] : [arrayIn[0] - 0.5, arrayIn[0] + 0.5];
      } else if (isLog) {
        arrayOut = [Math.pow(arrayIn[0], 1.5) / Math.pow(arrayIn[1], 0.5)];
        for (let i = 1; i < len; i++) arrayOut.push(Math.sqrt(arrayIn[i - 1] * arrayIn[i]));
        arrayOut.push(Math.pow(arrayIn[len - 1], 1.5) / Math.pow(arrayIn[len - 2], 0.5));
      } else {
        arrayOut = [1.5 * arrayIn[0] - 0.5 * arrayIn[1]];
        for (let i = 1; i < len; i++) arrayOut.push((arrayIn[i - 1] + arrayIn[i]) * 0.5);
        arrayOut.push(1.5 * arrayIn[len - 1] - 0.5 * arrayIn[len - 2]);
      }
      if (len < numbricks) {
        // extend with the last step: multiplicative on log axes
        let lastPt = arrayOut[arrayOut.length - 1];
        const prev = arrayOut[arrayOut.length - 2];
        const delta = isLog ? lastPt / prev : lastPt - prev;
        for (let i = len; i < numbricks; i++) {
          lastPt = isLog ? lastPt * delta : lastPt + delta;
          arrayOut.push(lastPt);
        }
      }
      return arrayOut;
    }
    // given vals are brick boundaries
    return Array.from(arrayIn).slice(0, numbricks + 1);
  }
  let v0: number;
  if (arrayIn && arrayIn.length === 1) v0 = arrayIn[0];
  else if (v0In === undefined) v0 = 0;
  else v0 = v0In;
  const dv = dvIn || 1;
  for (let i = -0.5; i < numbricks; i++) arrayOut.push(v0 + dv * i);
  return arrayOut;
}

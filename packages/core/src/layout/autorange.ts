/**
 * Autorange for linear axes, ported from plotly.js v4.3.1
 * (src/plots/cartesian/autorange.js getAutoRange / makePadFn).
 * plotly.js is Copyright (c) Plotly, Inc. and released under the MIT license.
 */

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

  const toZero = opts.rangemode === 'tozero';
  const nonNegative = opts.rangemode === 'nonnegative';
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
